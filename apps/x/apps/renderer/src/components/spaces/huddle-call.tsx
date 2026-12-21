import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import type { HuddleLine, HuddleTeamMember } from '@x/shared/dist/huddle.js'
import { type HuddleSelf, HuddleStage, type HuddleStartedItem, type HuddleStatusName } from '@/components/spaces/huddle-stage'
import { useHuddleListener } from '@/hooks/use-huddle-listener'
import { useHuddleClips } from '@/hooks/use-huddle-clips'
import { answerLine, useHuddleWork } from '@/hooks/use-huddle-work'
import { useVoiceTTS } from '@/hooks/useVoiceTTS'
import { ACK_MS, NUDGE_QUIET_MS, QUICK_LINES, SLOW_MS, dueNudge, wantsReply, type QuickKind } from '@x/spaces-client/dist/huddle-quick.js'
import { cutLine, roomParts, roomVoices, sayLine } from '@x/spaces-client/dist/huddle-room.js'
import { HUDDLE_MAX_MS, hearsEcho, isBackchannel, isBargeIn, sentences, spokenUpTo } from '@x/spaces-client/dist/huddle-voice.js'
import { WAITING_FOR_OK, spokenDoing } from '@/lib/huddle-ask'
import { LatencyMeter, latencyText, type LatencyReport } from '@/lib/huddle-latency'
import { toast } from '@/components/kit/toast'
import { waitUntil } from '@/lib/wait-until'
import { humanizeModelError } from '@/lib/billing-error'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the call. One turn: the
// person speaks, a second of quiet ends it, the talker (a fast model speaking
// as the agent) replies or stays quiet, and its reply is spoken sentence by
// sentence. Talking over it stops it, and the transcript keeps only what it
// got out. Hanging up hands the transcript over for the recap. Only the
// person ends the call; it ends itself at 30 minutes.
//
// Phase 3 (2026-11-24): when the talker needs the code to answer, it says so
// and hands back a question; the agent checks it in the background (in the
// owner's DM, read-only) while the call goes on, and the answer joins the
// transcript at the next pause — never over the person — for the talker to tell.
//
// Faster (2026-11-30): the reply is streamed and spoken from its first
// sentence, and a question that takes longer than a moment gets a quick line
// first ("Okay, let me see", lib/huddle-quick.ts), then "still looking" while
// a check runs. Quick lines are never in the transcript.
//
// A group huddle has no fillers (2026-12-21, Arjun: "do this only for group
// chats"): one agent's voice saying "still with you" while another answers
// misleads. It only says that an agent waits for their OK, and that a question
// failed, which report something real.
//
// Tools (2026-11-30): the talker looks things up, asks the agent, and since
// 2026-12-19 does what the person asks in the Space (spaces-client's
// huddle-tools.ts). What it does arrives as events, as it does it, and the
// call shows each one in the captions.
//
// By hand (2026-11-30): the person can stop a question; the talker is told
// what was stopped, so it doesn't bring it back. What it all looks like is
// huddle-stage.tsx.
//
// The questions are hooks/use-huddle-work.ts since 2026-12-02, shared with
// the GPT-Live call (huddle-live-call.tsx).
//
// A group huddle (`group`, 2026-12-20) is always this call, whatever voice the others use: a reply is
// a script of who says what (spaces-client's huddle-room.ts), each part in that agent's own voice.
// Its lines go into the transcript as they sound rather than as they are written, so a long
// back-and-forth is neither shown nor kept before it is heard.

// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1500
// Ending by voice (2026-12-10): the goodbye's turn and its speech each get this long at most.
const GOODBYE_MAX_MS = 12000
// The mic can hear the tail of the agent's voice this long after it stops; short, because a
// person's answer often repeats its words. A turn already taken for echo gets longer to finish.
const ECHO_TAIL_MS = 700
const ECHO_TURN_MS = 1500
// Half-heard words older than this are a turn that never finished (a lost socket), not talking.
const HALF_HEARD_MS = 4000

// A turn left without a reply is picked up once it has been quiet this long.
const OWED_MS = 4000
// A turn taken back by words that never became one needs no such patience.
const TAKEN_BACK_MS = 1500

/** The reply being spoken: its line in the transcript, its sentences, and which have begun. */
/** `by`: who says each of `queued`, in a group huddle. */
type Reply = { turn: number; line: number; queued: string[]; by: string[]; started: string[]; since: number; done?: boolean }
/** One turn's delays in ms from the end of the person's words: first sentence, first sound, quick line. */
type TurnTiming = { heardAt: number; sentence?: number; sound?: number; quick?: number }

export function HuddleCall({ orgId, spaceId, agentId, agentName, briefing, keyterms, team, group = false, self, warm, onHangUp, endRef }: {
    orgId: string
    /** Where lookups look; absent, the talker has none. */
    spaceId?: string
    agentId: string
    agentName: string
    briefing: string
    /** A call with the manager (exp/huddle-manager): the agents it asks and hands work to. */
    team?: readonly HuddleTeamMember[]
    /** A group huddle (2026-12-20): `team` is the agents the person picked, all of them on the call, and no manager. */
    group?: boolean
    /** The person, for their tile in a group. */
    self?: HuddleSelf
    /** False for someone else's agent: it isn't woken when the call starts. */
    warm?: boolean
    /** Names for speech-to-text to spell. */
    keyterms?: readonly string[]
    /** The words, and what the call started in the Space, for the wrap-up (2026-12-21). */
    onHangUp: (lines: HuddleLine[], items?: HuddleStartedItem[]) => void
    /** Set to this call's hang-up, for the window to end the call when it closes. */
    endRef?: MutableRefObject<(() => void) | null>
}) {
    const itemStartRef = useRef<(text: string) => void>(() => {})
    const tts = useVoiceTTS({ live: true, ...(group ? { ahead: 2 } : {}), onItemStart: (text) => itemStartRef.current(text) })
    const [lines, setLines] = useState<HuddleLine[]>([])
    const linesRef = useRef<HuddleLine[]>([])
    const [interim, setInterim] = useState('')
    const interimRef = useRef('')
    const [thinking, setThinking] = useState(false)
    const [muted, setMuted] = useState(false)
    const [started, setStarted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    // What is sounding now: a reply's sentence or a quick line.
    const [saying, setSaying] = useState('')
    // The ready-made lines are in the one voice, which is nobody's in a group.
    const clip = useHuddleClips(started && !group)
    const voices = useMemo(() => (group && team ? roomVoices(team) : null), [group, team])
    // Who they were last talking to: whoever spoke last, or the one they tapped.
    const [focus, setFocus] = useState(group ? team?.[0]?.id : undefined)
    const focusRef = useRef(focus)
    const moveFocus = useCallback((id: string) => {
        focusRef.current = id
        setFocus(id)
    }, [])
    // Whose voice is sounding, for its tile.
    const [talking, setTalking] = useState<string | null>(null)
    const quickCountRef = useRef(0)
    const turnRef = useRef(0)
    // The turn being written by the talker, to stop it.
    const turnIdRef = useRef<string | null>(null)
    const replyRef = useRef<Reply | null>(null)
    const quickRef = useRef('')
    const ackedRef = useRef(-1)
    const timingRef = useRef<TurnTiming | null>(null)
    const timingsRef = useRef<TurnTiming[]>([])
    const endedRef = useRef(false)
    const talkerFailedRef = useRef(false)
    const thinkingRef = useRef(false)
    const lastHeardRef = useRef(0)
    const lastSaidRef = useRef(0)
    // A turn of theirs still without a reply: the talker stayed quiet, or a sound took it back (2026-11-30).
    const owedRef = useRef<'silent' | 'taken-back' | null>(null)
    const mutedRef = useRef(false)
    const lastEchoRef = useRef(0)
    // Answers back from the agent, waiting for a pause.
    const answersRef = useRef<HuddleLine[]>([])
    // A yes to ending the call (2026-12-10): the turn's goodbye is said, then it hangs up.
    const endingRef = useRef(false)
    const onEndCall = useCallback(() => {
        if (endingRef.current || endedRef.current) return
        endingRef.current = true
        void (async () => {
            await waitUntil(() => turnIdRef.current === null, GOODBYE_MAX_MS)
            await waitUntil(() => ttsRef.current.state === 'idle', GOODBYE_MAX_MS)
            hangUpRef.current()
        })()
    }, [])
    const work = useHuddleWork({ orgId, ...(spaceId ? { spaceId } : {}), agentId, agentName, ...(team ? { team } : {}), ...(focus ? { focus } : {}), ...(warm === false ? { warm } : {}), linesRef, endedRef, onAnswer: (a) => { answersRef.current.push(answerLine(a)) }, onEndCall })
    const { setNotes, checksRef, turnState, stopAll } = work
    // Silence to first sound, measured the same way for both voices (lib/huddle-latency.ts).
    const meterRef = useRef(new LatencyMeter())

    const setHeard = useCallback((text: string) => {
        interimRef.current = text
        setInterim(text)
    }, [])
    const talkingRef = useRef(() => interimRef.current !== '' && Date.now() - lastHeardRef.current < HALF_HEARD_MS)
    const writeLines = useCallback((next: HuddleLine[]) => {
        linesRef.current = next
        setLines(next)
    }, [])
    const push = useCallback((line: HuddleLine) => writeLines([...linesRef.current, line]), [writeLines])

    const speaking = tts.state !== 'idle'
    const audible = tts.state === 'speaking'
    const speakingNowRef = useRef(false)
    const audibleRef = useRef(false)
    useEffect(() => {
        audibleRef.current = audible
        if (speakingNowRef.current && !speaking) {
            lastSaidRef.current = Date.now()
            setSaying('')
            setTalking(null)
            // Said to the end; a later cut-in is not into this one.
            if (replyRef.current && !thinkingRef.current) replyRef.current.done = true
        }
        speakingNowRef.current = speaking
    }, [speaking, audible])

    useEffect(() => {
        itemStartRef.current = (text) => {
            const reply = replyRef.current
            setSaying(text)
            if (reply && reply.queued[reply.started.length] === text) {
                quickRef.current = ''
                const speaker = group ? team?.find((m) => m.id === reply.by[reply.started.length]) : undefined
                if (speaker) {
                    moveFocus(speaker.id)
                    setTalking(speaker.id)
                    writeLines(sayLine(linesRef.current, speaker, text))
                }
                reply.started.push(text)
                reply.since = Date.now()
                const timing = timingRef.current
                if (timing && timing.sound === undefined) timing.sound = Date.now() - timing.heardAt
            }
        }
    })

    /** What the mic may be hearing back: what is being said, or was a moment ago. */
    const echoText = () => {
        const now = Date.now()
        if (!speakingNowRef.current && now - lastSaidRef.current > ECHO_TAIL_MS && now - lastEchoRef.current > ECHO_TURN_MS) return ''
        const reply = replyRef.current
        // A whole back-and-forth has most words in it, so in a group only what is sounding about now counts.
        const heard = reply && group ? reply.queued.slice(Math.max(0, reply.started.length - 2), reply.started.length + 1) : reply?.queued
        return [quickRef.current, ...(heard ?? [])].join(' ').trim()
    }

    /** Stops the turn being written: its reply is no longer wanted. */
    const stopTurn = useCallback(() => {
        turnRef.current++
        const id = turnIdRef.current
        turnIdRef.current = null
        if (id) void window.ipc.invoke('huddle:cancelTurn', { turnId: id }).catch(() => { /* Best effort: a turn not cancelled ends on its own */ })
        setThinking(false)
        thinkingRef.current = false
    }, [])

    const cutIn = useCallback(() => {
        tts.cancel()
        stopTurn()
        const reply = replyRef.current
        replyRef.current = null
        const quick = quickRef.current
        quickRef.current = ''
        if (!reply || reply.done) return
        if (group) {
            // Only what sounded is in the transcript: the sentence they cut off keeps the part it got out.
            const last = reply.started[reply.started.length - 1]
            if (last && !quick) writeLines(cutLine(linesRef.current, last, Date.now() - reply.since))
            return
        }
        // The transcript keeps only the part it actually said. During a quick line the sentences before it were whole.
        const said = quick || reply.started.length === 0 ? reply.started.join(' ') : spokenUpTo(reply.started, reply.since, Date.now())
        const all = linesRef.current
        if (all[reply.line]?.who !== 'agent') return
        if (!said) setNotes((n) => n.map((x) => (x.at > reply.line ? { ...x, at: x.at - 1 } : x)))
        writeLines(said ? all.map((l, i) => (i === reply.line ? { ...l, text: said } : l)) : all.filter((_, i) => i !== reply.line))
    }, [tts, stopTurn, writeLines, setNotes, group])

    /** Says a quick line now, if one is ready and nothing else is being said. */
    const sayQuick = useCallback((kind: QuickKind): boolean => {
        if (endedRef.current || speakingNowRef.current) return false
        if (group) {
            // Said by whoever is being talked to, or is doing the checking.
            const who = (kind === 'looking' || kind === 'long' ? checksRef.current[0]?.agent.id : undefined) ?? focusRef.current
            const text = QUICK_LINES[kind][quickCountRef.current++ % QUICK_LINES[kind].length]!
            quickRef.current = text
            setTalking(who ?? null)
            tts.speak(text, who ? voices?.get(who) : undefined)
            return true
        }
        const line = clip(kind)
        if (!line) return false
        quickRef.current = line.text
        tts.speakUrl(line.url, line.text)
        return true
    }, [clip, tts, group, voices, checksRef])
    const ttsRef = useRef(tts)
    useEffect(() => { ttsRef.current = tts })
    const sayQuickRef = useRef(sayQuick)
    useEffect(() => { sayQuickRef.current = sayQuick }, [sayQuick])

    const sayReply = useCallback((turn: number, sentence: string) => {
        if (turn !== turnRef.current || endedRef.current) return
        const timing = timingRef.current
        if (timing && timing.sentence === undefined) timing.sentence = Date.now() - timing.heardAt
        const reply = replyRef.current
        if (group && team) {
            const current = reply?.turn === turn ? reply : { turn, line: -1, queued: [], by: [], started: [], since: Date.now() }
            const before = team.find((m) => m.id === (current.by[current.by.length - 1] ?? focusRef.current)) ?? team[0]!
            for (const part of roomParts(team, sentence, before)) {
                replyRef.current = current
                current.queued.push(part.text)
                current.by.push(part.speaker.id)
                current.done = false
                tts.speak(part.text, voices?.get(part.speaker.id))
            }
            return
        }
        if (reply && reply.turn === turn) {
            reply.queued.push(sentence)
            reply.done = false
            writeLines(linesRef.current.map((l, i) => (i === reply.line ? { ...l, text: `${l.text} ${sentence}` } : l)))
        } else {
            replyRef.current = { turn, line: linesRef.current.length, queued: [sentence], by: [], started: [], since: Date.now() }
            push({ who: 'agent', text: sentence })
        }
        tts.speak(sentence)
    }, [push, tts, writeLines, group, team, voices])
    const sayReplyRef = useRef(sayReply)
    useEffect(() => { sayReplyRef.current = sayReply }, [sayReply])

    // The talker's sentences, as they are written.
    useEffect(() => window.ipc.on('huddle:sentence', ({ turnId, text }) => {
        if (turnId === turnIdRef.current) sayReplyRef.current(turnRef.current, text)
    }), [])

    const onEvent = work.onEvent

    /** One turn of the talker. `wants`: the person asked for something, so silence would feel like a dropped call. `expect`: what the talker is told about that. */
    const takeTurn = useCallback(async (wants: boolean, expect?: 'reply' | 'waiting') => {
        stopTurn()
        owedRef.current = null
        const turn = turnRef.current
        const turnId = `${Date.now()}-${turn}`
        turnIdRef.current = turnId
        const timing: TurnTiming = { heardAt: Date.now() }
        timingRef.current = timing
        setThinking(true)
        thinkingRef.current = true
        const waiting = () => turn === turnRef.current && !endedRef.current && replyRef.current?.turn !== turn
        // Only in a real gap: not once the reply has begun, nor if they have started talking again.
        const quick = (kind: QuickKind) => {
            if (!waiting() || talkingRef.current() || !sayQuickRef.current(kind)) return
            ackedRef.current = turn
            timing.quick ??= Date.now() - timing.heardAt
        }
        const timers = wants && !group ? [setTimeout(() => quick('ack'), ACK_MS), setTimeout(() => quick('slow'), SLOW_MS)] : []
        try {
            const { reply, events } = await window.ipc.invoke('spaces:huddleTurn', {
                agentName, briefing, lines: linesRef.current, turnId,
                ...(expect ? { expect } : {}),
                ...(spaceId ? { where: { orgId, spaceId, agentId } } : {}),
                ...turnState(Date.now()),
            })
            for (const event of events ?? []) onEvent(event)
            // The person spoke again while it thought: that newer turn answers instead.
            if (turn !== turnRef.current || endedRef.current) return
            const acked = ackedRef.current === turn
            const did = (events ?? []).length > 0
            // Its sentences were spoken as they came; this is for a reply that came whole.
            if (reply && waiting()) for (const s of group ? [reply] : sentences(reply)) sayReplyRef.current(turn, s)
            // It did something without a word: at least say it heard.
            if (!reply && did && !acked && !group) quick('ack')
            if (!reply && !did) {
                console.info('[huddle] stayed quiet')
                if (!group && (acked || expect === 'reply')) sayQuickRef.current('goOn')
                // Once: a second silence is the talker's, not a lost turn.
                else if (expect !== 'waiting') owedRef.current = 'silent'
            }
        } catch (err) {
            if (turn !== turnRef.current || endedRef.current) return
            if (!talkerFailedRef.current) toast.error(err instanceof Error ? humanizeModelError(err.message) : `${agentName} couldn’t answer`)
            talkerFailedRef.current = true
            if (wants && waiting()) sayQuickRef.current('failed')
        } finally {
            timers.forEach(clearTimeout)
            if (timing.sentence !== undefined || timing.quick !== undefined) timingsRef.current.push(timing)
            if (turn === turnRef.current) {
                turnIdRef.current = null
                setThinking(false)
                thinkingRef.current = false
            }
        }
    }, [agentName, briefing, onEvent, orgId, spaceId, agentId, stopTurn, turnState, group])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        // Words still being said when they hung up were said all the same.
        const last = interimRef.current.trim()
        endedRef.current = true
        stopTurn()
        tts.cancel()
        listener.stop()
        stopAll()
        logTimings(timingsRef.current, listener.timing?.(), meterRef.current.report())
        // Answers that came back but weren't told yet still belong in the transcript.
        onHangUp([...linesRef.current, ...(last ? [{ who: 'you' as const, text: last }] : []), ...answersRef.current], work.itemsRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onHangUp, stopTurn, tts, stopAll])

    const listener = useHuddleListener({
        onInterim: (text) => {
            const echo = echoText()
            if (echo && hearsEcho(text, echo)) { lastEchoRef.current = Date.now(); return }
            lastHeardRef.current = Date.now()
            if (speakingNowRef.current) {
                // Before its first sound there is nothing to talk over: any words of theirs come first.
                if (!(audibleRef.current ? isBargeIn(text, echo) : !isBackchannel(text))) return
                cutIn()
                owedRef.current = 'taken-back'
            } else if (thinkingRef.current && !isBackchannel(text)) {
                // Not finished after all: their next full turn is answered instead.
                stopTurn()
                owedRef.current = 'taken-back'
            }
            setHeard(text)
        },
        onUtterance: (text) => {
            setHeard('')
            const echo = echoText()
            if (echo && hearsEcho(text, echo)) return
            lastHeardRef.current = Date.now()
            const followingAlong = isBackchannel(text) && (speakingNowRef.current || thinkingRef.current)
            const answering = answersAgent(linesRef.current)
            push({ who: 'you', text })
            if (followingAlong) {
                // "Yeah" to the question it is just finishing is an answer; otherwise it carries on.
                const asked = replyRef.current?.queued[replyRef.current.queued.length - 1]?.endsWith('?')
                if (thinkingRef.current || !asked) return
            } else if (speakingNowRef.current) {
                cutIn()
            }
            const wants = !followingAlong && (group ? (team ?? []).some((m) => wantsReply(text, m.name)) : wantsReply(text, agentName))
            void takeTurn(wants, wants || answering ? 'reply' : undefined)
        },
        onStolen: () => {
            toast.error('The huddle ended: something else took the microphone')
            hangUp()
        },
    }, keyterms)

    useEffect(() => {
        let cancelled = false
        void listener.start().then((result) => {
            if (cancelled || result === 'stopped') return
            if (result === 'ok') { setStarted(true); return }
            toast.error(result === 'mic-denied' ? 'Allow the microphone to start a huddle' : 'Voice needs a Rowboat sign-in or a Deepgram key')
            endedRef.current = true
            onHangUp([])
        })
        return () => { cancelled = true }
        // Start once, when the call opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // hangUp changes identity on renders (useVoiceTTS returns a fresh object),
    // so the timer reads it through a ref: depending on it restarted the timer
    // every second and the clock never moved (2026-11-25, user report).
    const hangUpRef = useRef(hangUp)
    useEffect(() => {
        hangUpRef.current = hangUp
        if (endRef) endRef.current = hangUp
    }, [hangUp, endRef])

    // Tell a waiting answer at the next pause: nobody speaking, nothing being thought.
    // takeTurn changes identity with tts too, so it is read through a ref; a
    // dependency would restart this check on every caption update (2026-11-25).
    const takeTurnRef = useRef(takeTurn)
    useEffect(() => { takeTurnRef.current = takeTurn }, [takeTurn])
    const setHeardRef = useRef(setHeard)
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            if (endedRef.current || speakingNowRef.current || thinkingRef.current || talkingRef.current()) return
            const now = Date.now()
            if (answersRef.current.length > 0) {
                if (now - lastHeardRef.current < PAUSE_MS) return
                for (const line of answersRef.current.splice(0)) push(line)
                void takeTurnRef.current(false)
                return
            }
            // Their last turn got no reply, and nothing has been said since.
            const owed = owedRef.current
            if (owed && checksRef.current.length === 0) {
                if (mutedRef.current || linesRef.current.length === 0) return
                if (now - Math.max(lastHeardRef.current, lastSaidRef.current) < (owed === 'silent' ? OWED_MS : TAKEN_BACK_MS)) return
                setHeardRef.current('')
                void takeTurnRef.current(false, 'waiting')
                return
            }
            if (now - Math.max(lastHeardRef.current, lastSaidRef.current) < NUDGE_QUIET_MS) return
            if (group) {
                // No "still looking" in a group (2026-12-21): only an agent waiting for their OK, said once.
                const waits = checksRef.current.find((c) => c.doing === WAITING_FOR_OK && c.nudges === 0)
                if (!waits) return
                waits.nudges++
                quickRef.current = spokenDoing(WAITING_FOR_OK)
                setTalking(waits.agent.id)
                ttsRef.current.speak(quickRef.current, voices?.get(waits.agent.id))
                return
            }
            // Still looking, and the room has gone quiet waiting for it (2026-11-30).
            const check = checksRef.current[0]
            if (!check) return
            const nudge = dueNudge(check.askedAt, check.nudges, now)
            if (!nudge) return
            // What it is really doing, when that can be said; else a ready line.
            const doing = nudge === 'long' && check.doing ? spokenDoing(check.doing) : ''
            if (doing && doing !== quickRef.current) {
                quickRef.current = doing
                if (group) setTalking(check.agent.id)
                ttsRef.current.speak(doing, voices?.get(check.agent.id))
                check.nudges++
            } else if (sayQuickRef.current(nudge)) check.nudges++
        }, 500)
        return () => clearInterval(timer)
    }, [started, push, checksRef, group, voices])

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
        const next = !muted
        setMuted(next)
        mutedRef.current = next
        listener.setMuted(next)
        if (next) setHeard('')
    }

    // Once heard, a lost socket is a reconnect; its words are kept meanwhile.
    const [wasConnected, setWasConnected] = useState(false)
    if (listener.connected && !wasConnected) setWasConnected(true)
    const status: HuddleStatusName = !started || !listener.connected ? 'starting' : speaking ? 'speaking' : thinking ? 'thinking' : 'listening'
    // Counts down to the 30-minute cap, so the limit is in view.
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`

    // The orb moves with whoever is talking: the agent's voice, else the mic.
    const ttsLevel = tts.getLevel
    const micLevel = listener.getLevel
    const level = useCallback(() => (audibleRef.current ? ttsLevel() : micLevel()), [ttsLevel, micLevel])

    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => meterRef.current.tick(Date.now(), micLevel(), ttsLevel()), 50)
        return () => clearInterval(timer)
    }, [started, micLevel, ttsLevel])

    return (
        <HuddleStage
            agentId={agentId}
            agentName={agentName}
            {...(group && team ? { group: { members: team, focus, talking, onFocus: moveFocus, orgId, ...(self ? { self } : {}) } } : {})}
            status={status}
            reconnecting={wasConnected}
            started={started}
            muted={muted}
            clock={clock}
            lines={lines}
            notes={work.notes}
            interim={interim}
            saying={saying}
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

/** True when the agent's last line was a question, so what they say next is its answer. */
function answersAgent(lines: readonly HuddleLine[]): boolean {
    const back = [...lines].reverse().findIndex((l) => l.who === 'agent')
    return back >= 0 && back <= 2 && lines[lines.length - 1 - back]!.text.trimEnd().endsWith('?')
}

/** The call's delays, for measuring (2026-11-30): numbers only, never what was said. */
function logTimings(turns: readonly TurnTiming[], stt: { engine: string; wordLagMs: number | null } | undefined, waits: LatencyReport) {
    const median = (key: 'sentence' | 'sound' | 'quick') => {
        const xs = turns.map((t) => t[key]).filter((x): x is number => x !== undefined).sort((a, b) => a - b)
        return xs.length > 0 ? `${xs[Math.floor(xs.length / 2)]}ms` : '–'
    }
    console.info(`[huddle] ${turns.length} turns · speech-to-text ${stt?.engine ?? '–'}, words ${stt?.wordLagMs ?? '–'}ms behind · after you stop: first sentence ${median('sentence')}, first sound ${median('sound')}, quick line ${median('quick')} · ${latencyText(waits)}`)
}
