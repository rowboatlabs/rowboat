import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { HuddleLine, HuddleTeamMember } from '@x/shared/dist/huddle.js'
import { liveOpener, withNames } from '@x/spaces-client/dist/huddle-live.js'
import { LiveTranscript } from '@x/spaces-client/dist/huddle-live-lines.js'
import { asksSomething, quickResult } from '@x/spaces-client/dist/huddle-live-results.js'
import { speakerDecision, speakerFrom } from '@x/spaces-client/dist/huddle-live-decide.js'
import { RoomFloor, WRAP_UP_CUE, floorGiven, floorTaken, keptNote, liveRoomHistory, liveRoomInstructions, liveRoomVoices, namedCue, passedCue } from '@x/spaces-client/dist/huddle-live-room.js'
import { callState } from '@x/spaces-client/dist/huddle-tools.js'
import { HUDDLE_MAX_MS } from '@x/spaces-client/dist/huddle-voice.js'
import { type HuddleSelf, HuddleStage, type HuddleStartedItem, type HuddleStatusName } from '@/components/spaces/huddle-stage'
import { answerLine, useHuddleWork, type HuddleAnswer } from '@/hooks/use-huddle-work'
import { cardRoot, type HuddleThread } from '@/lib/huddle-thread'
import type { LiveServerEvent } from '@/lib/huddle-live-connection'
import { LiveRoom, ROOM_LOUD } from '@/lib/huddle-live-room'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/components/kit/toast'
import { waitUntil } from '@/lib/wait-until'

// A group huddle on GPT-Live (2026-12-23, feat/group-huddles-gpt-live): a prototype behind a flag, for
// two to five agents, on the desktop (docs/huddles.md, "A group on GPT-Live"). Each agent has a GPT-Live call of
// its own (lib/huddle-live-room.ts) and one at a time has the floor (spaces-client's huddle-live-room.ts).
// The rest is the one-agent call's (huddle-live-call.tsx): handovers run the backend turn, and the
// questions are hooks/use-huddle-work.ts. Anywhere it can't start, the group runs on the speech loop.

const MAX_SEND_CHARS = 1800
const WORDS_WAIT_MS = 700
const PAUSE_MS = 1200
const VOICE_GAP_MS = 500
const GOODBYE_START_MS = 5000
const GOODBYE_QUIET_MS = 900
const GOODBYE_MAX_MS = 12000
const MAX_TRIES = 3
const RETRY_MS = 1000
// The call before still hears, and writes down, the last of the person's words after the floor moves.
const LATE_WORDS_MS = 1000
// Asked who the person's words are for once they have paused this long; more words, and it is asked again.
const DECIDE_PAUSE_MS = 150
// A handover waits this long at most for that to be settled.
const DECIDE_WAIT_MS = 1500

const clip = (text: string) => (text.length > MAX_SEND_CHARS ? `${text.slice(0, MAX_SEND_CHARS - 1)}…` : text)
const median = (xs: readonly number[]) => (xs.length > 0 ? `${[...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]}ms` : '–')

type Agent = { id: string; name: string; briefing: string }
/** Something one agent is to say at the next pause: an answer that came back, or a result it lost the floor waiting for. */
type ToSay = { id: string; content: string }

export function HuddleLiveGroup({ orgId, spaceId, agentId, agentName, briefing, agents, team, keyterms, picks, self, warm, card, onHangUp, onUnavailable, endRef }: {
    orgId: string
    spaceId?: string
    /** The group as one: its id, its name and the briefing the backend works from. */
    agentId: string
    agentName: string
    briefing: string
    /** The agents on the call, each with its own briefing. The first says hi. */
    agents: readonly Agent[]
    team: readonly HuddleTeamMember[]
    keyterms?: readonly string[]
    /** The voices picked for agents on the start screen. */
    picks?: Readonly<Record<string, string>>
    self?: HuddleSelf
    warm?: boolean
    /** The huddle's card in its Space (2026-12-23): what the call posts there goes under it. */
    card?: HuddleThread
    onHangUp: (lines: HuddleLine[], items?: HuddleStartedItem[]) => void
    /** It couldn't start: the group goes to the speech loop. */
    onUnavailable: (why: string) => void
    endRef?: MutableRefObject<(() => void) | null>
}) {
    const [members] = useState(() => {
        const voices = liveRoomVoices(agents, picks)
        return agents.map((a) => ({
            id: a.id, name: a.name, voice: voices.get(a.id)!,
            instructions: liveRoomInstructions(a, team.filter((t) => t.id !== a.id), keyterms),
        }))
    })
    const nameOf = useCallback((id: string) => members.find((m) => m.id === id)?.name ?? 'An agent', [members])
    const [floor] = useState(() => new RoomFloor(members, members[0]!.id))
    const roomRef = useRef<LiveRoom | null>(null)
    const [holder, setHolder] = useState(floor.holder)
    const prevRef = useRef<{ id: string; until: number } | null>(null)
    const [transcript] = useState(() => new LiveTranscript())
    const [lines, setLines] = useState<HuddleLine[]>([])
    const linesRef = useRef<HuddleLine[]>([])
    // Posted as they start talking, so a handover doesn't wait for it (2026-12-23).
    const talked = lines.some((l) => l.who === 'you')
    useEffect(() => { if (talked) void card?.root().catch(() => {}) }, [talked, card])
    // How much of the transcript each agent has been there for.
    const seenRef = useRef(new Map<string, number>())
    const endedRef = useRef(false)
    const startedRef = useRef(false)
    const [started, setStarted] = useState(false)
    const [down, setDown] = useState(false)
    const triesRef = useRef(new Map<string, number>())
    const [muted, setMuted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    const [speaking, setSpeaking] = useState(false)
    const speakingRef = useRef(false)
    const [working, setWorking] = useState(0)
    const turnsRef = useRef(new Map<string, { id: string; delegation: string; told: boolean }>())
    const queueRef = useRef<Promise<void>>(Promise.resolve())
    const heardToMsRef = useRef(new Map<string, number>())
    const lastHeardRef = useRef(0)
    const lastSaidRef = useRef(0)
    const toSayRef = useRef<ToSay[]>([])
    const failedRef = useRef(false)
    // For the log: numbers only, never what was said.
    const waitRef = useRef<{ why: string; since: number } | null>(null)
    const waitsRef = useRef<Record<string, number[]>>({ named: [], chosen: [], passed: [] })
    const decideMsRef = useRef<number[]>([])
    // The latest question of whose turn it is: while it is out, the one with the floor is kept unheard.
    const askRef = useRef({ n: 0, open: false, timer: undefined as ReturnType<typeof setTimeout> | undefined })
    const heldWordsRef = useRef('')
    const unheardRef = useRef(new Map<string, { times: number; last: number }>())
    const billedRef = useRef(new Map<string, number>())
    const billedBeforeRef = useRef(0)

    const syncLines = useCallback(() => {
        linesRef.current = transcript.lines
        setLines(linesRef.current)
    }, [transcript])

    /** Something for one agent to know (thinking) or to say (commentary). */
    const tell = useCallback((id: string, kind: 'thinking' | 'commentary', content: string, delegation: string | null = null): boolean => {
        if (endedRef.current) return false
        return roomRef.current?.send(id, { type: `session.${kind}.append`, delegation_id: delegation, content: clip(content) }) ?? false
    }, [])

    const hangUpRef = useRef<() => void>(() => {})
    const endingRef = useRef(false)
    const onEndCall = useCallback(() => {
        if (endingRef.current || endedRef.current) return
        endingRef.current = true
        const at = Date.now()
        void (async () => {
            await waitUntil(() => lastSaidRef.current > at, GOODBYE_START_MS)
            await waitUntil(() => Date.now() - lastSaidRef.current >= GOODBYE_QUIET_MS, GOODBYE_MAX_MS - (Date.now() - at))
            hangUpRef.current()
        })()
    }, [])
    const onAnswer = useCallback((a: HuddleAnswer) => {
        if (endedRef.current) return
        transcript.addAnswer(answerLine(a).text, Date.now())
        syncLines()
        // Told by the agent it was asked of, in its own voice, at the next pause.
        const own = members.find((m) => m.name === a.from)?.id
        const id = own ?? floor.holder
        const whose = own ? 'What you looked into' : `${a.from ?? 'The agent'}'s answer to`
        const mine = own ? ' as what you found yourself, in the first person' : ''
        toSayRef.current.push({ id, content: a.state === 'failed'
            ? `${own ? 'You' : a.from ?? 'The agent'} couldn't find out "${a.question}": ${a.text}. Tell them in a sentence.`
            : `${whose} "${a.question}" is in: ${a.text}\nTell them the gist${mine}, in a sentence or two.` })
        tell(floor.holder, 'thinking', `${own === floor.holder ? 'You have your own' : `${a.from ?? 'The agent'} has an`} answer to "${a.question}": ${a.text}\nIt is told at the next pause; if they ask before then, tell them this.`)
    }, [transcript, syncLines, members, floor, tell])
    const work = useHuddleWork({ orgId, ...(spaceId ? { spaceId } : {}), ...(card ? { card } : {}), agentId, agentName, team, focus: holder, ...(warm === false ? { warm } : {}), linesRef, endedRef, onAnswer, onEndCall })
    const { turnState, onEvent: onToolEvent, stopAll } = work

    /** Gives an agent the floor: the microphone, the speakers, and what it missed. `RoomFloor` has already moved. */
    const giveFloor = useCallback((from: string, to: string) => {
        const now = Date.now()
        prevRef.current = { id: from, until: now + LATE_WORDS_MS }
        setHolder(to)
        const seen = seenRef.current.get(to) ?? 0
        seenRef.current.set(from, linesRef.current.length)
        // Muted and cut off first, then told: the words can't be what makes it speak.
        roomRef.current?.setFloor(to, now)
        tell(from, 'thinking', floorTaken(nameOf(to)))
        tell(to, 'thinking', floorGiven(linesRef.current.slice(seen), callState(turnState(now))))
    }, [tell, nameOf, turnState])

    const giveFloorRef = useRef(giveFloor)
    useEffect(() => { giveFloorRef.current = giveFloor }, [giveFloor])

    /** An agent's words, once they are heard. */
    const addSaid = useCallback((id: string, delta: string) => {
        const now = Date.now()
        if (delta && transcript.add('agent', delta, now, now, { id, name: nameOf(id) })) syncLines()
    }, [transcript, nameOf, syncLines])
    /** It is settled that the one with the floor answers, or it took too long: it is heard, with what it said meanwhile. */
    const letHear = useCallback(() => {
        roomRef.current?.setHold(false)
        const words = heldWordsRef.current
        heldWordsRef.current = ''
        addSaid(floor.holder, words)
    }, [addSaid, floor])
    /** Drops the question of whose turn it is: a name answered it, or the call moved on. */
    const settle = useCallback(() => {
        clearTimeout(askRef.current.timer)
        askRef.current = { n: askRef.current.n + 1, open: false, timer: undefined }
    }, [])
    /** An agent takes the floor for its own reasons: a tapped tile, or something it is to say. */
    const takeFloor = useCallback((id: string) => {
        const from = floor.holder
        if (id === from || !startedRef.current || !roomRef.current?.isUp(id)) return
        settle()
        letHear()
        floor.take(id)
        waitRef.current = null
        giveFloor(from, id)
    }, [floor, giveFloor, settle, letHear])

    /** They named nobody: once they pause, the decision model says whose turn it is. */
    const askWhose = useCallback(() => {
        settle()
        const n = askRef.current.n
        askRef.current.open = true
        roomRef.current?.setHold(true)
        askRef.current.timer = setTimeout(() => {
            const at = Date.now()
            const from = floor.holder
            const sessionId = roomRef.current?.sessionId(from) ?? ''
            void window.ipc.invoke('huddle:decide', { sessionId, ...speakerDecision(team, linesRef.current, from) })
                .catch(() => ({ scores: null, via: 'none' as const }))
                .then(({ scores, via }) => {
                    // More was said meanwhile, or the floor moved: asked again, or no longer the question.
                    if (n !== askRef.current.n || endedRef.current) return
                    askRef.current.open = false
                    const ms = Date.now() - at
                    decideMsRef.current.push(ms)
                    const to = scores ? speakerFrom(team, scores, from) : from
                    const move = floor.chosen(to, Date.now())
                    console.info(`[huddle] group · whose turn, in ${ms}ms by ${via}: ${scores ? team.map((m, i) => `${m.name} ${scores[i]?.toFixed(2) ?? '–'}`).join(', ') : 'no answer'} → ${move ? nameOf(to) : `stays with ${nameOf(from)}`}${to !== from && !move ? ' (too late)' : ''}`)
                    if (!move) return letHear()
                    heldWordsRef.current = ''
                    waitRef.current = { why: 'chosen', since: move.since }
                    giveFloorRef.current(from, to)
                })
        }, DECIDE_PAUSE_MS)
    }, [settle, floor, team, nameOf, letHear])

    /** A handover: the backend turn does what was asked, and its words go back to the agent that asked. */
    const handOver = useCallback(async (id: string, delegation: string, offsetMs: number) => {
        const turnId = `live-${delegation}`
        const turn = { id, delegation, told: false }
        turnsRef.current.set(turnId, turn)
        setWorking((n) => n + 1)
        const before = queueRef.current
        let release = () => {}
        queueRef.current = new Promise((resolve) => { release = resolve })
        // It may have lost the floor meanwhile: then it says it at the next pause.
        const say = (content: string) => {
            if (floor.holder !== id || !tell(id, 'commentary', content, delegation)) toSayRef.current.push({ id, content: `What came of the last request handed to you: ${content}` })
        }
        try {
            await Promise.all([before, waitUntil(() => (heardToMsRef.current.get(id) ?? 0) >= offsetMs - 200 || endedRef.current, WORDS_WAIT_MS)])
            if (endedRef.current) return
            const { reply, events } = await window.ipc.invoke('spaces:huddleTurn', {
                agentName: nameOf(id),
                briefing: withNames(`The voice that handed this over is ${nameOf(id)}, one of the agents on this group call and nobody's manager: "you" in what they ask means ${nameOf(id)}, and a question about its own work goes to ask_agent with its name. That is ${nameOf(id)} looking into it: return it as "you're looking into it", never that ${nameOf(id)} was asked.\n\n${briefing}`, keyterms),
                turnId, backend: true, lines: transcript.final(),
                ...(spaceId ? { where: { orgId, spaceId, agentId, ...(await cardRoot(card)) } } : {}),
                ...turnState(Date.now()), focus: id,
            })
            for (const event of events ?? []) onToolEvent(event)
            if (endedRef.current) return
            const words = reply.trim()
            if (!turn.told) say(words || 'Done.')
            else if (words && asksSomething(words)) say(words)
            else if (words) tell(id, 'thinking', words, delegation)
        } catch (err) {
            if (endedRef.current) return
            const why = err instanceof Error ? humanizeModelError(err.message) : 'it failed'
            say(`That didn't work: ${why}. Say so in a few words; don't guess.`)
            if (!failedRef.current) toast.error(why)
            failedRef.current = true
        } finally {
            release()
            turnsRef.current.delete(turnId)
            setWorking((n) => n - 1)
        }
    }, [floor, tell, nameOf, briefing, keyterms, transcript, spaceId, orgId, agentId, card, turnState, onToolEvent])
    useEffect(() => window.ipc.on('huddle:tool', ({ turnId, event }) => {
        const turn = turnsRef.current.get(turnId)
        const line = turn ? quickResult(event, nameOf, turn.id) : null
        if (turn && line && !turn.told && floor.holder === turn.id) turn.told = tell(turn.id, 'commentary', line, turn.delegation)
    }), [floor, tell, nameOf])

    /** One agent's call dropped: it is started again with the conversation so far; after a few tries, the huddle ends. */
    const reconnect = useCallback((id: string, why: string) => {
        const room = roomRef.current
        if (endedRef.current || !room) return
        const tries = (triesRef.current.get(id) ?? 0) + 1
        triesRef.current.set(id, tries)
        if (tries > MAX_TRIES) {
            toast.error(`The huddle ended: ${why}`)
            hangUpRef.current()
            return
        }
        billedBeforeRef.current += billedRef.current.get(id) ?? 0
        billedRef.current.delete(id)
        setDown(true)
        console.info(`[huddle] group · ${nameOf(id)} reconnecting (try ${tries}): ${why}`)
        setTimeout(() => {
            if (endedRef.current) return
            const history = liveRoomHistory(transcript.final(), id)
            seenRef.current.set(id, linesRef.current.length)
            room.connect(id, history).catch((err: unknown) => reconnectRef.current(id, err instanceof Error ? err.message : String(err)))
        }, RETRY_MS * tries)
    }, [nameOf, transcript])
    const reconnectRef = useRef(reconnect)
    useEffect(() => { reconnectRef.current = reconnect }, [reconnect])

    const onEvent = useCallback((id: string, event: LiveServerEvent) => {
        const usage = event.usage as { seconds?: number } | undefined
        if (typeof usage?.seconds === 'number') billedRef.current.set(id, usage.seconds)
        if (endedRef.current) return
        const now = Date.now()
        switch (event.type) {
            case 'session.started': {
                triesRef.current.delete(id)
                const allUp = members.every((m) => roomRef.current?.isUp(m.id))
                if (!startedRef.current) {
                    if (!allUp) return
                    startedRef.current = true
                    setStarted(true)
                    for (const m of members) if (m.id !== floor.holder) tell(m.id, 'thinking', floorTaken(nameOf(floor.holder)))
                    tell(floor.holder, 'thinking', floorGiven([]))
                    tell(floor.holder, 'commentary', `${liveOpener()} Say hi for all of you.`)
                    return
                }
                if (allUp) setDown(false)
                tell(id, 'thinking', id === floor.holder ? floorGiven([], callState(turnState(now))) : floorTaken(nameOf(floor.holder)))
                return
            }
            case 'session.input_transcript.delta': {
                heardToMsRef.current.set(id, Number(event.end_ms ?? 0))
                const late = prevRef.current
                if (id !== floor.holder && !(late?.id === id && now < late.until)) return
                lastHeardRef.current = now
                const delta = String(event.delta ?? '')
                // By when they arrive: each call counts its own time, so theirs can't be put side by side.
                if (transcript.add('you', delta, now, now)) syncLines()
                const from = floor.holder
                const move = floor.heard(delta, now)
                // Their words can go on after the name: the wait is from the last of them.
                if (waitRef.current && waitRef.current.why !== 'passed') waitRef.current.since = now
                if (!move) {
                    // Not for the last of what the one before heard: that was settled when the floor moved.
                    if (id !== floor.holder) return
                    if (floor.undecided) askWhose()
                    // Named after all, and it is the one who has it.
                    else if (askRef.current.open) {
                        settle()
                        letHear()
                    }
                    return
                }
                settle()
                heldWordsRef.current = ''
                waitRef.current = { why: 'named', since: now }
                giveFloor(from, move.to)
                return
            }
            case 'session.output_transcript.delta': {
                const delta = String(event.delta ?? '')
                // Said without the floor: nobody heard it, so it was not said.
                if (!floor.said(id, delta)) return
                if (roomRef.current?.held) heldWordsRef.current += delta
                else addSaid(id, delta)
                return
            }
            case 'session.delegation.created': {
                const delegation = (event.delegation as { id?: string } | undefined)?.id
                if (!delegation) return
                if (id === floor.holder) {
                    // Not before it is settled whose it is, or two agents could do the same thing.
                    void waitUntil(() => !askRef.current.open || endedRef.current, DECIDE_WAIT_MS).then(() => {
                        if (id === floor.holder) void handOver(id, delegation, Number(event.offset_ms ?? 0))
                        else tell(id, 'thinking', `${nameOf(floor.holder)} is taking care of that. Stay silent.`, delegation)
                    })
                } else tell(id, 'thinking', `${nameOf(floor.holder)} is taking care of that. Stay silent.`, delegation)
                return
            }
            case 'session.closed': {
                const reason = String(event.reason ?? '')
                roomRef.current?.drop(id)
                if (reason !== 'expired' && reason !== 'content') return reconnectRef.current(id, `${nameOf(id)}’s call ended`)
                toast(reason === 'expired' ? 'The huddle reached its time limit' : 'The huddle ended: a safety filter stopped it')
                hangUpRef.current()
                return
            }
            case 'error': {
                const error = event.error as { code?: string; message?: string } | undefined
                console.warn(`[huddle] group · ${nameOf(id)} error ${error?.code ?? ''}: ${error?.message ?? ''}`)
            }
        }
    }, [members, floor, tell, nameOf, turnState, transcript, syncLines, giveFloor, handOver, addSaid, askWhose, settle, letHear])
    const onEventRef = useRef(onEvent)
    useEffect(() => { onEventRef.current = onEvent }, [onEvent])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        endedRef.current = true
        settle()
        for (const turnId of turnsRef.current.keys()) void window.ipc.invoke('huddle:cancelTurn', { turnId }).catch(() => { /* Best effort: a turn not cancelled ends on its own */ })
        stopAll()
        roomRef.current?.close()
        const waits = waitsRef.current
        const billed = billedBeforeRef.current + [...billedRef.current.values()].reduce((a, b) => a + b, 0)
        const unheard = [...unheardRef.current].map(([id, u]) => `${nameOf(id)} ${u.times}×`).join(', ') || 'never'
        console.info(`[huddle] group on GPT-Live · named ${waits.named!.length}×, first sound after ${median(waits.named!)} · chosen ${waits.chosen!.length}× of ${decideMsRef.current.length} asked, decided in ${median(decideMsRef.current)}, first sound after ${median(waits.chosen!)} · passed ${waits.passed!.length}×, first sound after ${median(waits.passed!)} · talked without the floor: ${unheard} · ${billed}s of calls`)
        onHangUp(transcript.final(), work.itemsRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onHangUp, stopAll, nameOf, transcript, settle])
    useEffect(() => {
        hangUpRef.current = hangUp
        if (endRef) endRef.current = hangUp
    }, [hangUp, endRef])

    // The calls, once, when the huddle opens. Each mount makes its own room: React mounts twice in dev.
    useEffect(() => {
        void window.ipc.invoke('huddle:warm', null).catch(() => {})
        const room = new LiveRoom(members, floor.holder, {
            event: (id, event) => onEventRef.current(id, event),
            down: (id, why) => reconnectRef.current(id, why),
            stolen: () => {
                toast.error('The huddle ended: something else took the microphone')
                hangUpRef.current()
            },
            gatewayEnd: (id, reason, final) => {
                if (endedRef.current) return
                if (reason === 'credits' || reason === 'time_limit') {
                    if (reason === 'credits') toast.error('You’re out of Rowboat credits, so the huddle ended. Add credits to keep going.')
                    else toast('Huddles end at 30 minutes')
                    hangUpRef.current()
                } else if (reason === 'restart' || final) {
                    room.drop(id)
                    reconnectRef.current(id, 'Rowboat’s voice service lost the call')
                }
            },
        })
        roomRef.current = room
        void room.start().then((r) => {
            if (r.result === 'ok' || r.result === 'stopped' || endedRef.current) return
            endedRef.current = true
            if (r.result === 'failed') return onUnavailable(r.error)
            toast.error('Allow the microphone to start a huddle')
            onHangUp([])
        })
        return () => room.close()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // The sound itself, every 50 ms: who is talking, whose turn is over, and what to say at a pause.
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            const room = roomRef.current
            if (!room || endedRef.current) return
            const now = Date.now()
            const wasHeld = room.held
            const { level, unheard } = room.tick(now)
            // Held as long as it can be: it is heard from here, whatever comes of the question.
            if (wasHeld && !room.held) letHear()
            for (const id of unheard) {
                const u = unheardRef.current.get(id) ?? { times: 0, last: 0 }
                if (now - u.last > VOICE_GAP_MS) u.times++
                u.last = now
                unheardRef.current.set(id, u)
            }
            const loud = level >= ROOM_LOUD
            if (loud) {
                lastSaidRef.current = now
                const wait = waitRef.current
                if (wait) {
                    waitsRef.current[wait.why]!.push(now - wait.since)
                    console.info(`[huddle] group · ${wait.why}, first sound after ${now - wait.since}ms`)
                    waitRef.current = null
                }
            }
            const on = now - lastSaidRef.current < VOICE_GAP_MS
            if (on !== speakingRef.current) {
                speakingRef.current = on
                setSpeaking(on)
            }
            const from = floor.holder
            const next = floor.tick(now, loud)
            if (next && 'move' in next) {
                waitRef.current = { why: 'passed', since: next.move.since }
                giveFloor(from, next.move.to)
                tell(next.move.to, 'commentary', passedCue(nameOf(from), next.move.words, next.move.left?.map(nameOf)))
                return
            }
            if (next && 'cue' in next) {
                tell(next.cue.to, 'commentary', namedCue(next.cue.words))
                return
            }
            if (next && 'kept' in next) {
                console.info(`[huddle] group · ${nameOf(next.kept)} turned to another one unasked, kept`)
                tell(next.kept, 'thinking', keptNote(nameOf(next.kept)))
                return
            }
            if (next) {
                tell(next.wrapUp, 'commentary', WRAP_UP_CUE)
                return
            }
            const item = toSayRef.current[0]
            if (!item || on || floor.talking || waitRef.current || now - Math.max(lastHeardRef.current, lastSaidRef.current) < PAUSE_MS || !room.isUp(item.id)) return
            toSayRef.current.shift()
            takeFloor(item.id)
            tell(item.id, 'commentary', item.content)
            // Counted as said, so the next one waits for this one to be spoken.
            lastSaidRef.current = now
        }, 50)
        return () => clearInterval(timer)
    }, [started, floor, giveFloor, takeFloor, tell, nameOf, letHear])

    useEffect(() => {
        if (!started) return
        const at = Date.now()
        const timer = setInterval(() => {
            const ms = Date.now() - at
            setElapsed(ms)
            if (ms >= HUDDLE_MAX_MS) {
                toast('Huddles end at 30 minutes')
                hangUpRef.current()
            }
        }, 1000)
        return () => clearInterval(timer)
    }, [started])

    const toggleMute = () => {
        setMuted(!muted)
        roomRef.current?.setMuted(!muted)
    }

    const status: HuddleStatusName = !started || down ? 'starting' : speaking ? 'speaking' : working > 0 ? 'thinking' : 'listening'
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
    const level = useCallback(() => (speakingRef.current ? roomRef.current?.getVoiceLevel() : roomRef.current?.getMicLevel()) ?? 0, [])
    const group = useMemo(() => ({ members, focus: holder, talking: speaking ? holder : null, onFocus: takeFloor, orgId, ...(self ? { self } : {}) }), [members, holder, speaking, takeFloor, orgId, self])

    return (
        <HuddleStage
            agentId={agentId}
            agentName={agentName}
            group={group}
            status={status}
            reconnecting={down}
            started={started}
            muted={muted}
            clock={clock}
            lines={lines}
            notes={work.notes}
            interim=""
            saying=""
            checks={work.checks}
            items={work.items}
            answered={work.answered}
            level={level}
            onStop={work.stopCheck}
            onOpenThread={work.openThread}
            onMute={toggleMute}
            onHangUp={hangUp}
        />
    )
}
