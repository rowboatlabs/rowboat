import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { HuddleLine, HuddleTeamMember } from '@x/shared/dist/huddle.js'
import { liveHistory, liveInstructions, liveOpener, withNames } from '@x/spaces-client/dist/huddle-live.js'
import { callState } from '@x/spaces-client/dist/huddle-tools.js'
import { HuddleStage, type HuddleStartedItem, type HuddleStatusName } from '@/components/spaces/huddle-stage'
import { useHuddleLive, type LiveServerEvent } from '@/hooks/use-huddle-live'
import { cardRoot, type HuddleThread } from '@/lib/huddle-thread'
import { answerLine, useHuddleWork, type HuddleAnswer, type HuddleCheck } from '@/hooks/use-huddle-work'
import { dueNudge, NUDGE_QUIET_MS } from '@x/spaces-client/dist/huddle-quick.js'
import { HUDDLE_MAX_MS } from '@x/spaces-client/dist/huddle-voice.js'
import { LatencyMeter, latencyText } from '@/lib/huddle-latency'
import { LiveTranscript } from '@x/spaces-client/dist/huddle-live-lines.js'
import { asksSomething, quickResult } from '@x/spaces-client/dist/huddle-live-results.js'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/components/kit/toast'
import { waitUntil } from '@/lib/wait-until'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { LoadingState } from '@/components/kit/page'
import type { HuddleBoardHandle } from '@/components/spaces/huddle-board'

// The whiteboard (2026-12-24) is the Excalidraw editor: its own chunk, loaded the first time it opens.
const HuddleBoard = lazy(() => import('@/components/spaces/huddle-board'))

// A huddle on GPT-Live (2026-12-02, exp/huddles-gpt-live, docs/huddles.md):
// the same call as huddle-call.tsx, with OpenAI's GPT-Live as the voice. It
// listens and speaks at once and does the turn-taking, so there is no
// speech-to-text, no voice of our own, no echo rules and no quick lines here.
// When it needs something done it hands it over with no words attached; the
// backend turn (core's huddleTurn with `backend`) reads the transcript, does
// it with the same tools, and its result goes back for GPT-Live to say. The
// questions to the agent are the classic call's own
// (hooks/use-huddle-work.ts). Answers from the agent are told at a pause, as
// in the classic call.

// GPT-Live takes at most 500 tokens per message; this many characters stays under that.
const MAX_SEND_CHARS = 1800
// The person's words can arrive a moment after the handover: wait this long at most for them.
const WORDS_WAIT_MS = 700
// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1200
// A voice quiet this long has stopped speaking; shorter is a gap between words.
const VOICE_GAP_MS = 500
const VOICE_LOUD = 0.06
// The list and the questions out are told to it this long after they settle.
const STATE_SETTLE_MS = 1500
// What the agent is doing on a question is told at most this often.
const DOING_EVERY_MS = 8000
// Ending by voice (2026-12-10): the goodbye starts within this long, and is over after this much quiet.
const GOODBYE_START_MS = 5000
const GOODBYE_QUIET_MS = 900
const GOODBYE_MAX_MS = 12000
// GPT-Live-1.1's active rate, for the log's cost line.
const DOLLARS_PER_MINUTE = 0.05
// A dropped call is started again this many times in a row, waiting a little longer each time.
const MAX_TRIES = 3
const RETRY_MS = 1000
// A dropped call's new timeline starts after the old one, so lines keep their order.
const NEW_CALL_GAP_MS = 2000

const clip = (text: string) => (text.length > MAX_SEND_CHARS ? `${text.slice(0, MAX_SEND_CHARS - 1)}…` : text)
const median = (xs: readonly number[]) => {
    const s = [...xs].sort((a, b) => a - b)
    return s.length > 0 ? `${s[Math.floor(s.length / 2)]}ms` : '–'
}

export function HuddleLiveCall({ orgId, spaceId, agentId, agentName, briefing, keyterms, voice, team, warm, card, onHangUp, endRef }: {
    orgId: string
    /** Where lookups look; absent, the backend has none. */
    spaceId?: string
    agentId: string
    agentName: string
    briefing: string
    /** Names in the Space, for the voice and the backend to say and spell right. */
    keyterms?: readonly string[]
    /** The voice picked on the start screen; absent, the agent's default. Fixed for the call. */
    voice?: string
    /** A call with the manager (exp/huddle-manager): the agents it asks and hands work to. */
    team?: readonly HuddleTeamMember[]
    /** False for someone else's agent: it isn't woken when the call starts. */
    warm?: boolean
    /** The huddle's card in its Space (2026-12-23): what the call posts there goes under it. */
    card?: HuddleThread
    /** The words, and what the call started in the Space, for the wrap-up (2026-12-21). */
    onHangUp: (lines: HuddleLine[], items?: HuddleStartedItem[]) => void
    /** Set to this call's hang-up, for the window to end the call when it closes. */
    endRef?: MutableRefObject<(() => void) | null>
}) {
    const transcriptRef = useRef(new LiveTranscript())
    const [lines, setLines] = useState<HuddleLine[]>([])
    // The huddle's card is posted as they start talking, so a handover doesn't wait for it (2026-12-23).
    const talked = lines.some((l) => l.who === 'you')
    useEffect(() => { if (talked) void card?.root().catch(() => {}) }, [talked, card])
    const linesRef = useRef<HuddleLine[]>([])
    const endedRef = useRef(false)
    const [started, setStarted] = useState(false)
    const [muted, setMuted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    const [speaking, setSpeaking] = useState(false)
    const speakingRef = useRef(false)
    // Handovers being worked on.
    const [working, setWorking] = useState(0)
    const turnsRef = useRef(new Set<string>())
    const lastHeardRef = useRef(0)
    const lastSaidRef = useRef(0)
    // Where the person's words have reached on the call's timeline, and the newest words from either side.
    const heardToMsRef = useRef(0)
    const timelineMsRef = useRef(0)
    // Answers back from the agent, waiting for a pause.
    const answersRef = useRef<Array<HuddleAnswer & { at: number }>>([])
    const doingSentRef = useRef(new Map<string, number>())
    const failedRef = useRef(false)
    // For the hang-up log: numbers only, never what was said.
    const meterRef = useRef(new LatencyMeter())
    const resultMsRef = useRef<number[]>([])
    const toldMsRef = useRef<number[]>([])
    const handoversRef = useRef(0)
    const billedRef = useRef(0)
    // Each GPT-Live call counts its own seconds; a dropped one's are added here.
    const billedBeforeRef = useRef(0)
    // Handovers run one at a time: GPT-Live can hand the same request over twice (seen 2026-12-02),
    // and the second is then told what the first did (`done` in the turn), so nothing is posted twice.
    const queueRef = useRef<Promise<void>>(Promise.resolve())
    // A dropped connection is a new GPT-Live call with the conversation so far (2026-12-02):
    // which call this is, where its timeline starts on ours, and what waits to be told once it is up.
    const [reconnecting, setReconnecting] = useState(false)
    const genRef = useRef(0)
    const baseMsRef = useRef(0)
    const triesRef = useRef(0)
    const reconnectsRef = useRef(0)
    const heldRef = useRef<Array<{ kind: 'thinking' | 'commentary'; content: string }>>([])
    const openedRef = useRef(false)
    // Handovers being worked on, by turn: which handover, when it came, and whether a quick result was told (phase 2).
    const activeRef = useRef(new Map<string, { handover: { id: string; gen: number }; at: number; told: boolean }>())
    // Told once, at the start: GPT-Live's instructions can't change during a call.
    const instructions = useMemo(() => liveInstructions(agentName, briefing, keyterms, !!team?.length), [agentName, briefing, keyterms, team])
    const backendBriefing = useMemo(() => withNames(briefing, keyterms), [briefing, keyterms])

    const syncLines = useCallback(() => {
        const next = transcriptRef.current.lines
        linesRef.current = next
        setLines(next)
    }, [])

    const liveRef = useRef<ReturnType<typeof useHuddleLive> | null>(null)
    /**
     * Something for GPT-Live to know (thinking) or to say (commentary). `handover`: the handover it
     * answers, and the call it came in on; one from before a dropped connection is told as such,
     * since the new call doesn't know it. Told while the call is down, it waits until it is back.
     */
    const tell = useCallback((kind: 'thinking' | 'commentary', content: string, handover?: { id: string; gen: number }) => {
        if (endedRef.current) return
        const current = handover !== undefined && handover.gen === genRef.current
        const earlier = clip(`Before the connection dropped they asked for something; here is what came of it: ${content}`)
        const sent = liveRef.current?.send({ type: `session.${kind}.append`, delegation_id: current ? handover.id : null, content: handover && !current ? earlier : clip(content) })
        // Held for the next call, where no handover of this one is known.
        if (!sent) heldRef.current.push({ kind, content: handover ? earlier : clip(content) })
    }, [])

    const onDoing = useCallback((check: HuddleCheck) => {
        const now = Date.now()
        if (!check.doing || now - (doingSentRef.current.get(check.id) ?? 0) < DOING_EVERY_MS) return
        doingSentRef.current.set(check.id, now)
        tell('thinking', `${team ? check.agent.name : 'The full agent'} is still checking "${check.question}" (${Math.round((now - check.askedAt) / 1000)}s so far); right now: ${check.doing}.`)
    }, [tell, team])
    // An answer is known to the voice the moment it comes back, and kept in the transcript then, so a
    // "has it got back yet?" before the pause gets the answer rather than "still working" (2026-12-03,
    // the user: "the coding agent came back with an answer, but the voice agent couldn't pick it up").
    // It is still said out loud at the next pause.
    const answerArrivedRef = useRef<(a: HuddleAnswer) => void>(() => {})
    const hangUpRef = useRef<() => void>(() => {})
    // A yes to ending the call: the goodbye is said, then it hangs up (2026-12-10).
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
    // The whiteboard (2026-12-24, Arjun: "whiteboard something while I'm on the call, and the agent can see
    // it … and the agent can draw back as well"): open beside the call in full view. Each handover takes a
    // snapshot of it for the backend, and what the backend draws is added to it here.
    const [boardOpen, setBoardOpen] = useState(false)
    const [boardId, setBoardId] = useState<string | null>(null)
    const boardOpenRef = useRef(false)
    const boardRef = useRef<HuddleBoardHandle | null>(null)
    const onDraw = useCallback((event: { label: string; shapes: Parameters<HuddleBoardHandle['draw']>[0] }) => {
        const board = boardOpenRef.current ? boardRef.current : null
        if (!board) return
        const { skipped } = board.draw(event.shapes)
        if (skipped > 0) console.info(`[huddle] whiteboard: ${skipped} arrows left out, an end was no shape`)
    }, [])
    const work = useHuddleWork({ orgId, ...(spaceId ? { spaceId } : {}), ...(card ? { card } : {}), agentId, agentName, ...(team ? { team } : {}), ...(warm === false ? { warm } : {}), linesRef, endedRef, onAnswer: (a) => answerArrivedRef.current(a), onDoing, onEndCall, onDraw })
    const { turnState, onEvent: onToolEvent, stopAll, checksRef } = work

    /** A handover: work out what was asked, do it, and send back what to say. */
    const handOver = useCallback(async (id: string, offsetMs: number) => {
        if (endedRef.current) return
        const at = Date.now()
        const handover = { id, gen: genRef.current }
        handoversRef.current++
        setWorking((n) => n + 1)
        const turnId = `live-${id}`
        turnsRef.current.add(turnId)
        const active = { handover, at, told: false }
        activeRef.current.set(turnId, active)
        const before = queueRef.current
        let release = () => {}
        queueRef.current = new Promise((resolve) => { release = resolve })
        try {
            // The words it was handed over for may still be arriving.
            await Promise.all([before, waitUntil(() => heardToMsRef.current >= offsetMs - 200 || endedRef.current, WORDS_WAIT_MS)])
            if (endedRef.current) return
            // The board as it is now, after the words they said about it.
            const board = boardOpenRef.current && boardRef.current ? await boardRef.current.snapshot().catch(() => null) : null
            const { reply, events } = await window.ipc.invoke('spaces:huddleTurn', {
                agentName, briefing: backendBriefing, turnId, backend: true,
                lines: transcriptRef.current.final(),
                ...(spaceId ? { where: { orgId, spaceId, agentId, ...(await cardRoot(card)) } } : {}),
                ...turnState(Date.now()),
                ...(board ? { board } : {}),
            })
            for (const event of events ?? []) onToolEvent(event)
            if (endedRef.current) return
            const words = reply.trim()
            if (!active.told) {
                tell('commentary', words || 'Done.', handover)
                resultMsRef.current.push(Date.now() - at)
            } else if (words) {
                // Its quick result was told already: these words are context, unless they ask them something.
                tell(asksSomething(words) ? 'commentary' : 'thinking', words, handover)
            }
        } catch (err) {
            if (endedRef.current) return
            const why = err instanceof Error ? humanizeModelError(err.message) : 'it failed'
            tell('commentary', `That didn't work: ${why}. Say so in a few words; don't guess.`, handover)
            if (!failedRef.current) toast.error(why)
            failedRef.current = true
        } finally {
            release()
            activeRef.current.delete(turnId)
            turnsRef.current.delete(turnId)
            setWorking((n) => n - 1)
        }
    }, [agentName, backendBriefing, spaceId, orgId, agentId, card, turnState, onToolEvent, tell])
    const handOverRef = useRef(handOver)
    useEffect(() => { handOverRef.current = handOver }, [handOver])

    // What a handover's tool did, the moment it is done, rather than after the turn has put it into words.
    useEffect(() => window.ipc.on('huddle:tool', ({ turnId, event }) => {
        const active = activeRef.current.get(turnId)
        const line = active ? quickResult(event, (id) => team?.find((m) => m.id === id)?.name) : null
        if (!active || !line || endedRef.current) return
        if (!active.told) resultMsRef.current.push(Date.now() - active.at)
        active.told = true
        tell('commentary', line, active.handover)
    }), [tell, team])

    const reconnectRef = useRef<(why: string) => void>(() => {})
    const onEvent = useCallback((event: LiveServerEvent) => {
        // Usage counts even after hanging up: the final figure comes with the close.
        const usage = event.usage as { seconds?: number } | undefined
        if (typeof usage?.seconds === 'number') billedRef.current = usage.seconds
        if (endedRef.current) return
        // On our own timeline, which goes on across a dropped connection.
        const at = (key: string) => (typeof event[key] === 'number' ? event[key] : 0) + baseMsRef.current
        switch (event.type) {
            case 'session.started': {
                // The first call opens the standup (2026-12-03); one after a dropped connection goes on where it was.
                if (!openedRef.current) {
                    openedRef.current = true
                    liveRef.current?.send({ type: 'session.commentary.append', delegation_id: null, content: liveOpener() })
                }
                setStarted(true)
                setReconnecting(false)
                triesRef.current = 0
                for (const held of heldRef.current.splice(0)) liveRef.current?.send({ type: `session.${held.kind}.append`, delegation_id: null, content: held.content })
                return
            }
            case 'session.input_transcript.delta':
            case 'session.output_transcript.delta': {
                const who = event.type === 'session.input_transcript.delta' ? 'you' : 'agent'
                const end = at('end_ms')
                timelineMsRef.current = Math.max(timelineMsRef.current, end)
                if (who === 'you') {
                    heardToMsRef.current = Math.max(heardToMsRef.current, end)
                    lastHeardRef.current = Date.now()
                }
                if (transcriptRef.current.add(who, String(event.delta ?? ''), at('start_ms'), end)) syncLines()
                return
            }
            case 'session.delegation.created': {
                const delegation = event.delegation as { id?: string } | undefined
                if (delegation?.id) void handOverRef.current(delegation.id, at('offset_ms'))
                return
            }
            case 'session.closed': {
                // Not asked for by us (we were not hanging up): GPT-Live ended it.
                const reason = String(event.reason ?? '')
                if (reason === 'connection_lost') return reconnectRef.current('the voice connection was lost')
                toast(reason === 'expired' ? 'The huddle reached its time limit' : reason === 'content' ? 'The huddle ended: a safety filter stopped it' : 'The huddle ended')
                hangUpRef.current()
                return
            }
            case 'error': {
                const error = event.error as { code?: string; message?: string } | undefined
                console.warn(`[huddle] GPT-Live error ${error?.code ?? ''}: ${error?.message ?? ''}`)
                return
            }
        }
    }, [syncLines])

    // Read once: the voice is the one picked before the call, whatever changes after.
    const [voiceForCall] = useState(voice)
    const live = useHuddleLive({ id: agentId, name: agentName, ...(voiceForCall ? { voice: voiceForCall } : {}) }, {
        onEvent,
        onLost: (why, retry) => {
            if (endedRef.current) return
            if (retry) return reconnectRef.current(why)
            toast.error(`The huddle ended: ${why}`)
            hangUpRef.current()
        },
        // Rowboat's gateway ends a call when credits run out or at its time limit, and says why first.
        // When it shuts down for a deploy (`restart`), or its socket goes, the call is let go and started
        // again, on the instance that replaces it (2026-12-02).
        onGatewayEnd: (reason, final) => {
            if (endedRef.current) return
            if (reason === 'credits' || reason === 'time_limit') {
                if (reason === 'credits') toast.error('You’re out of Rowboat credits, so the huddle ended. Add credits to keep going.')
                else toast('Huddles end at 30 minutes')
                hangUpRef.current()
            } else if (reason === 'restart' || (reason === 'connection_lost' && final)) {
                liveRef.current?.drop()
                reconnectRef.current(reason === 'restart' ? 'Rowboat’s voice service is restarting' : 'Rowboat’s voice service lost the call')
            }
        },
    })
    useEffect(() => { liveRef.current = live })
    const stopLive = live.stop
    const startLive = live.start

    /** Starts the call again with the conversation so far; after a few tries in a row, it ends. */
    const reconnect = useCallback((why: string) => {
        if (endedRef.current) return
        if (triesRef.current >= MAX_TRIES) {
            toast.error(`The huddle ended: ${why}`)
            hangUpRef.current()
            return
        }
        const tries = ++triesRef.current
        reconnectsRef.current++
        billedBeforeRef.current += billedRef.current
        billedRef.current = 0
        genRef.current++
        baseMsRef.current = timelineMsRef.current + NEW_CALL_GAP_MS
        heardToMsRef.current = baseMsRef.current
        setReconnecting(true)
        console.info(`[huddle] GPT-Live reconnecting (try ${tries}): ${why}`)
        setTimeout(() => {
            if (endedRef.current) return
            const history = liveHistory(transcriptRef.current.final(), callState(turnState(Date.now())))
            void startLive(instructions, history).then((r) => {
                if (endedRef.current || r.result === 'ok' || r.result === 'stopped') return
                if (r.result === 'failed') return reconnectRef.current(r.error)
                toast.error('The huddle ended: the microphone was turned off')
                hangUpRef.current()
            })
        }, RETRY_MS * tries)
    }, [instructions, startLive, turnState])
    useEffect(() => { reconnectRef.current = reconnect }, [reconnect])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        endedRef.current = true
        for (const turnId of turnsRef.current) void window.ipc.invoke('huddle:cancelTurn', { turnId }).catch(() => { /* Best effort: a turn not cancelled ends on its own */ })
        stopAll()
        // Its final usage comes with the close, so the log waits for it.
        void stopLive().then(() => logLive({
            waits: latencyText(meterRef.current.report()),
            handovers: handoversRef.current,
            result: median(resultMsRef.current),
            told: median(toldMsRef.current),
            billed: billedBeforeRef.current + billedRef.current,
            reconnects: reconnectsRef.current,
        }))
        // Answers are in the transcript from the moment they came back, told or not.
        onHangUp(transcriptRef.current.final(), work.itemsRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stopLive, onHangUp, stopAll])
    useEffect(() => {
        hangUpRef.current = hangUp
        if (endRef) endRef.current = hangUp
    }, [hangUp, endRef])

    useEffect(() => {
        let cancelled = false
        // The backend's model is made ready while the call connects, so the first handover doesn't wait for it.
        void window.ipc.invoke('huddle:warm', null).catch(() => {})
        void live.start(instructions).then((r) => {
            if (cancelled || r.result === 'stopped' || r.result === 'ok') return
            toast.error(r.result === 'failed' ? r.error : 'Allow the microphone to start a huddle')
            endedRef.current = true
            onHangUp([])
        })
        return () => { cancelled = true }
        // Start once, when the call opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Who is talking, from the sound itself, every 50 ms; and the wait for each reply.
    const getMicLevel = live.getMicLevel
    const getVoiceLevel = live.getVoiceLevel
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            const now = Date.now()
            const voice = getVoiceLevel()
            meterRef.current.tick(now, getMicLevel(), voice)
            if (voice >= VOICE_LOUD) lastSaidRef.current = now
            const on = now - lastSaidRef.current < VOICE_GAP_MS
            if (on !== speakingRef.current) {
                speakingRef.current = on
                setSpeaking(on)
            }
        }, 50)
        return () => clearInterval(timer)
    }, [started, getMicLevel, getVoiceLevel])

    useEffect(() => {
        answerArrivedRef.current = (a) => {
            if (endedRef.current) return
            transcriptRef.current.addAnswer(answerLine(a).text, timelineMsRef.current)
            syncLines()
            tell('thinking', a.state === 'failed'
                ? `${a.from ?? 'The full agent'} couldn't check "${a.question}": ${a.text}. It is no longer working on it. You'll be asked to tell them at a pause; if they ask before then, tell them.`
                : `${a.from ?? 'The full agent'} has answered "${a.question}": ${a.text}\nIt is no longer working on it. You'll be asked to tell them at a pause; if they ask before then, tell them this.`)
            answersRef.current.push({ ...a, at: Date.now() })
        }
    }, [syncLines, tell])

    // At a pause, say an answer that came back; when a check runs long and the room is quiet, say it's still on it.
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            // While the call is down, answers wait for it.
            if (endedRef.current || !liveRef.current?.connected) return
            const now = Date.now()
            const quiet = now - Math.max(lastHeardRef.current, lastSaidRef.current)
            if (answersRef.current.length > 0) {
                if (speakingRef.current || quiet < PAUSE_MS) return
                for (const a of answersRef.current.splice(0)) {
                    tell('commentary', a.state === 'failed'
                        ? `${a.from ?? 'The full agent'} couldn't check "${a.question}": ${a.text}. Tell them in a sentence, unless you just did.`
                        : `Answer from ${a.from ?? 'the full agent'} to "${a.question}": ${a.text}\nTell them the gist in a sentence or two, unless you just did.`)
                    toldMsRef.current.push(now - a.at)
                }
                return
            }
            const check = checksRef.current[0]
            if (!check || speakingRef.current || quiet < NUDGE_QUIET_MS) return
            if (!dueNudge(check.askedAt, check.nudges, now)) return
            check.nudges++
            tell('commentary', `${team ? check.agent.name : 'The full agent'} is still checking "${check.question}" (${Math.round((now - check.askedAt) / 1000)}s so far)${check.doing ? `; right now: ${check.doing}` : ''}. Tell them in a few words that it's still on it.`)
        }, 250)
        return () => clearInterval(timer)
    }, [started, tell, checksRef, team])

    // What was done and what is out, as they stand, so it can answer about them without a handover.
    const stateTold = useRef('')
    useEffect(() => {
        if (!started) return
        const timer = setTimeout(() => {
            const state = callState(turnState(Date.now())) || 'No questions are out.'
            if (state === stateTold.current) return
            stateTold.current = state
            tell('thinking', `Call state now: ${state}`)
        }, STATE_SETTLE_MS)
        return () => clearTimeout(timer)
    }, [started, work.checks, work.notes, turnState, tell])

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

    const fullView = useHuddleWide()
    const toggleBoard = () => {
        const next = !boardOpen
        boardOpenRef.current = next
        setBoardOpen(next)
        // The board needs the room: it opens the window to full view, where it sits beside the call.
        if (next && !fullView) void window.ipc.invoke('huddle:setExpanded', { expanded: true }).catch(() => { /* Best effort: it shows once the window is wide */ })
        tell('thinking', next
            ? 'They opened a whiteboard in the call; it is on their screen. You can\'t see it: hand over when they ask about it or want something drawn on it.'
            : 'They closed the whiteboard.')
    }

    const toggleMute = () => {
        const next = !muted
        setMuted(next)
        live.setMuted(next)
    }

    const status: HuddleStatusName = !started || !live.connected ? 'starting' : speaking ? 'speaking' : working > 0 ? 'thinking' : 'listening'
    // Counts down to the 30-minute cap, so the limit is in view.
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
    // The orb moves with whoever is talking: the agent's voice, else the mic.
    const level = useCallback(() => (speakingRef.current ? getVoiceLevel() : getMicLevel()), [getVoiceLevel, getMicLevel])

    return (
        <HuddleStage
            agentId={agentId}
            agentName={agentName}
            status={status}
            reconnecting={reconnecting}
            step={live.step}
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
            {...(spaceId ? {
                board: {
                    open: boardOpen,
                    onToggle: toggleBoard,
                    pane: boardOpen ? (
                        <Suspense fallback={<LoadingState align="center" label="Opening board…" className="flex-1 justify-center" />}>
                            <HuddleBoard orgId={orgId} spaceId={spaceId} agentName={agentName} boardId={boardId} onBoardId={setBoardId} onHandle={(h) => { boardRef.current = h }} onClose={toggleBoard} />
                        </Suspense>
                    ) : null,
                },
            } : {})}
        />
    )
}

/** The call's delays and cost, for measuring against the classic voice: numbers only, never what was said. */
function logLive(m: { waits: string; handovers: number; result: string; told: string; billed: number; reconnects: number }) {
    const cost = ((m.billed / 60) * DOLLARS_PER_MINUTE).toFixed(2)
    console.info(`[huddle] GPT-Live · ${m.waits} · ${m.handovers} handovers, result back in ${m.result} · answers told ${m.told} after arriving · ${m.reconnects} reconnects · ${m.billed}s billed (about $${cost} of voice)`)
}
