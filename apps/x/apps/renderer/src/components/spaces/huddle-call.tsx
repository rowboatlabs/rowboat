import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ListPlus, ListX, Loader2, Lock, PencilLine, Search, Maximize2, Mic, MicOff, Minimize2, PhoneOff } from 'lucide-react'
import { sameTask, type HuddleLine, type HuddleLiveTask, type HuddleToolEvent } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleFace, HuddleStatus, HuddleTitleBar, type FaceState } from '@/components/spaces/huddle-parts'
import { HuddlePanel, type HuddleAnswered, type HuddleCheckView } from '@/components/spaces/huddle-panel'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useHuddleListener } from '@/hooks/use-huddle-listener'
import { useHuddleClips } from '@/hooks/use-huddle-clips'
import { useVoiceTTS } from '@/hooks/useVoiceTTS'
import { ACK_MS, NUDGE_QUIET_MS, SLOW_MS, dueNudge, wantsReply, type QuickKind } from '@/lib/huddle-quick'
import { HUDDLE_MAX_MS, hearsEcho, isBackchannel, isBargeIn, isEcho, sentences, spokenUpTo } from '@/lib/huddle-voice'
import { postHuddleQuestion, spokenDoing, stopHuddleQuestion, waitForHuddleAnswer, type HuddleQuestionThread } from '@/lib/huddle-ask'
import { applyTaskEvent } from '@/lib/huddle-live-tasks'
import { toast } from '@/lib/toast'
import { humanizeModelError } from '@/lib/billing-error'
import { cn } from '@/lib/utils'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the call. One turn: the
// person speaks, a second of quiet ends it, the talker (a fast model speaking
// as the agent) replies or stays quiet, and its reply is spoken sentence by
// sentence. Talking over it stops it, and the transcript keeps only what it
// got out. Hanging up hands the transcript to phase 1's review step. Only
// the person ends the call; it ends itself at 30 minutes.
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
// Tools (2026-11-30): the talker looks things up, keeps the task list, and
// asks the agent (core's huddle-tools.ts). What it does arrives as events,
// as it does it; the call keeps the list and shows each one in the captions.
//
// Panel (2026-11-30, huddle-panel.tsx): what it is doing now, the task list
// and its answers, beside the transcript. The person can stop a question and
// change the list by hand; the talker is told what was dropped or stopped,
// so it doesn't bring it back.

type Status = 'starting' | 'listening' | 'thinking' | 'speaking'

// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1500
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
type Reply = { turn: number; line: number; queued: string[]; started: string[]; since: number; done?: boolean }
type Check = { id: string; question: string; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } }
/** A task taken off the list, and how many times the person had spoken by then. */
type Dropped = HuddleLiveTask & { said: number }
// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10
/** Something the talker did, shown in the captions where it did it. */
type Note = { id: string; at: number; kind: 'added' | 'edited' | 'removed' | 'lookup' | 'stopped'; text: string }
/** One turn's delays in ms from the end of the person's words: first sentence, first sound, quick line. */
type TurnTiming = { heardAt: number; sentence?: number; sound?: number; quick?: number }

export function HuddleCall({ orgId, spaceId, agentId, agentName, spaceName, briefing, keyterms, onHangUp, endRef }: {
    orgId: string
    /** Where lookups look; absent, the talker has none. */
    spaceId?: string
    agentId: string
    agentName: string
    /** Shown in the title bar. */
    spaceName?: string
    briefing: string
    /** Names for speech-to-text to spell. */
    keyterms?: readonly string[]
    /** `dropped`: titles taken off the list, so they aren't suggested again. */
    onHangUp: (lines: HuddleLine[], tasks: HuddleLiveTask[], dropped: string[]) => void
    /** Set to this call's hang-up, for the window to end the call when it closes. */
    endRef?: MutableRefObject<(() => void) | null>
}) {
    const itemStartRef = useRef<(text: string) => void>(() => {})
    const tts = useVoiceTTS({ live: true, onItemStart: (text) => itemStartRef.current(text) })
    const [lines, setLines] = useState<HuddleLine[]>([])
    const linesRef = useRef<HuddleLine[]>([])
    const [interim, setInterim] = useState('')
    const interimRef = useRef('')
    const [thinking, setThinking] = useState(false)
    const [muted, setMuted] = useState(false)
    const [started, setStarted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    // What is sounding now, for full view: a reply's sentence or a quick line.
    const [saying, setSaying] = useState('')
    const clip = useHuddleClips(started)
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
    // Answers back from the agent, waiting for a pause; and the questions still out.
    const answersRef = useRef<Array<{ id: string; line: HuddleLine }>>([])
    const [checks, setChecks] = useState<HuddleCheckView[]>([])
    const [answered, setAnswered] = useState<HuddleAnswered[]>([])
    const stoppedRef = useRef<string[]>([])
    const checksRef = useRef<Check[]>([])
    const checkIdRef = useRef(0)
    const [tasks, setTasks] = useState<HuddleLiveTask[]>([])
    const tasksRef = useRef<HuddleLiveTask[]>([])
    const [dropped, setDropped] = useState<Dropped[]>([])
    const droppedRef = useRef<Dropped[]>([])
    const byHandRef = useRef(0)
    const [notes, setNotes] = useState<Note[]>([])
    const seenEventsRef = useRef(new Set<string>())
    // This huddle's thread in the DM with the agent, once its first question is posted.
    const threadRef = useRef<Promise<HuddleQuestionThread> | null>(null)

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
        return [quickRef.current, ...(replyRef.current?.queued ?? [])].join(' ').trim()
    }

    /** Stops the turn being written: its reply is no longer wanted. */
    const stopTurn = useCallback(() => {
        turnRef.current++
        const id = turnIdRef.current
        turnIdRef.current = null
        if (id) void window.ipc.invoke('huddle:cancelTurn', { turnId: id }).catch(() => {})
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
        // The transcript keeps only the part it actually said. During a quick line the sentences before it were whole.
        const said = quick || reply.started.length === 0 ? reply.started.join(' ') : spokenUpTo(reply.started, reply.since, Date.now())
        const all = linesRef.current
        if (all[reply.line]?.who !== 'agent') return
        if (!said) setNotes((n) => n.map((x) => (x.at > reply.line ? { ...x, at: x.at - 1 } : x)))
        writeLines(said ? all.map((l, i) => (i === reply.line ? { ...l, text: said } : l)) : all.filter((_, i) => i !== reply.line))
    }, [tts, stopTurn, writeLines])

    /** Says a quick line now, if one is ready and nothing else is being said. */
    const sayQuick = useCallback((kind: QuickKind): boolean => {
        if (endedRef.current || speakingNowRef.current) return false
        const line = clip(kind)
        if (!line) return false
        quickRef.current = line.text
        tts.speakUrl(line.url, line.text)
        return true
    }, [clip, tts])
    const ttsRef = useRef(tts)
    useEffect(() => { ttsRef.current = tts })
    const sayQuickRef = useRef(sayQuick)
    useEffect(() => { sayQuickRef.current = sayQuick }, [sayQuick])

    const sayReply = useCallback((turn: number, sentence: string) => {
        if (turn !== turnRef.current || endedRef.current) return
        const timing = timingRef.current
        if (timing && timing.sentence === undefined) timing.sentence = Date.now() - timing.heardAt
        const reply = replyRef.current
        if (reply && reply.turn === turn) {
            reply.queued.push(sentence)
            reply.done = false
            writeLines(linesRef.current.map((l, i) => (i === reply.line ? { ...l, text: `${l.text} ${sentence}` } : l)))
        } else {
            replyRef.current = { turn, line: linesRef.current.length, queued: [sentence], started: [], since: Date.now() }
            push({ who: 'agent', text: sentence })
        }
        tts.speak(sentence)
    }, [push, tts, writeLines])
    const sayReplyRef = useRef(sayReply)
    useEffect(() => { sayReplyRef.current = sayReply }, [sayReply])

    // The talker's sentences, as they are written.
    useEffect(() => window.ipc.on('huddle:sentence', ({ turnId, text }) => {
        if (turnId === turnIdRef.current) sayReplyRef.current(turnRef.current, text)
    }), [])

    const showChecks = useCallback((next: Check[]) => {
        checksRef.current = next
        setChecks(next.map((c) => ({ id: c.id, question: c.question, askedAt: c.askedAt, ...(c.doing ? { doing: c.doing } : {}), ...(c.posted ? { thread: c.posted.thread } : {}) })))
    }, [])

    const ask = useCallback((question: string) => {
        if (endedRef.current) return
        // The talker can ask the same thing twice in a row; one check answers both (2026-11-25).
        if (checksRef.current.some((c) => isEcho(question, c.question))) return
        const check: Check = { id: `q${++checkIdRef.current}`, question, askedAt: Date.now(), nudges: 0, stop: new AbortController() }
        showChecks([...checksRef.current, check])
        const done = (state: 'answered' | 'failed', text: string) => {
            // Cancelled meanwhile: nobody wants it any more.
            if (!checksRef.current.includes(check)) return
            showChecks(checksRef.current.filter((c) => c !== check))
            if (endedRef.current) return
            answersRef.current.push({ id: check.id, line: { who: 'answer', text: `${question} — ${state === 'failed' ? `couldn’t check: ${text}` : text}` } })
            setAnswered((all) => [...all, { id: check.id, question, state, text, told: false, ...(check.posted ? { thread: check.posted.thread } : {}) }])
        }
        const agent = { id: agentId, name: agentName }
        const signal = check.stop.signal
        // One thread for the whole huddle, so one agent session: the first question starts it, and
        // the rest wait for it to exist before replying in it (2026-11-25).
        const prior = threadRef.current
        const lines = linesRef.current
        const posted = (async () => postHuddleQuestion({ orgId, agent, question, lines, thread: (await prior?.catch(() => undefined)) ?? undefined }))()
        if (!prior) {
            const started = posted.then((p) => p.thread)
            threadRef.current = started
            // A first question that never got posted leaves no thread: the next one starts it.
            started.catch(() => { if (threadRef.current === started) threadRef.current = null })
        }
        void posted
            .then((p) => {
                check.posted = { thread: p.thread, messageId: p.messageId }
                showChecks(checksRef.current)
                if (signal.aborted) void stopHuddleQuestion({ orgId, agent, ...check.posted }).catch(() => {})
                return waitForHuddleAnswer({ orgId, agent, thread: p.thread, after: p.offset, messageId: p.messageId, signal, onDoing: (doing) => { check.doing = doing; showChecks(checksRef.current) } })
            })
            .then((answer) => done('answered', answer))
            .catch((err) => done('failed', err instanceof Error ? err.message : 'no answer'))
    }, [orgId, agentId, agentName, showChecks])

    const cancelCheck = useCallback((id: string): string | null => {
        const check = checksRef.current.find((c) => c.id === id)
        if (!check) return null
        showChecks(checksRef.current.filter((c) => c !== check))
        check.stop.abort()
        stoppedRef.current.push(check.question)
        setAnswered((all) => [...all, { id, question: check.question, state: 'stopped', text: 'Stopped before it answered.', told: true, ...(check.posted ? { thread: check.posted.thread } : {}) }])
        // Posted already: the agent is told to stop. Otherwise it is told once it is.
        if (check.posted) void stopHuddleQuestion({ orgId, agent: { id: agentId, name: agentName }, ...check.posted }).catch(() => {})
        return check.question
    }, [orgId, agentId, agentName, showChecks])

    const writeTasks = useCallback((next: HuddleLiveTask[]) => {
        tasksRef.current = next
        setTasks(next)
        // One asked for again is no longer dropped.
        const off = droppedRef.current.filter((d) => !next.some((t) => sameTask(t.title, d.title)))
        if (off.length === droppedRef.current.length) return
        droppedRef.current = off
        setDropped(off)
    }, [])

    const dropTask = useCallback((id: string) => {
        const task = tasksRef.current.find((t) => t.id === id)
        if (!task) return
        writeTasks(tasksRef.current.filter((t) => t !== task))
        // Dropped with no name is an empty row cleared away.
        if (!task.title.trim()) return
        // An id of its own: the talker uses a dropped one again.
        droppedRef.current = [...droppedRef.current, { ...task, id: `d${++byHandRef.current}`, said: linesRef.current.filter((l) => l.who === 'you').length }]
        setDropped(droppedRef.current)
    }, [writeTasks])

    const editTask = (id: string, patch: Partial<HuddleLiveTask>) => writeTasks(tasksRef.current.map((t) => (t.id === id ? { ...t, ...patch } : t)))
    const addTask = (title: string) => writeTasks([...tasksRef.current, { id: `m${++byHandRef.current}`, kind: 'pr', title, detail: '', quote: '', asked: true }])
    const putBack = (id: string) => {
        const back = droppedRef.current.find((d) => d.id === id)
        if (!back) return
        const { kind, title, detail, quote, asked } = back
        writeTasks([...tasksRef.current, { id: `m${++byHandRef.current}`, kind, title, detail, quote, asked }])
    }
    const stopCheck = (id: string) => {
        const question = cancelCheck(id)
        if (question) setNotes((n) => [...n, { id: `stop-${id}`, at: linesRef.current.length, kind: 'stopped', text: `You stopped: ${question}` }])
    }
    const openThread = (thread: HuddleQuestionThread) => {
        void window.ipc.invoke('huddle:openThread', { orgId, ...thread }).catch(() => toast('Couldn’t open the thread', 'error'))
    }

    /** Something the talker did: once, however often it arrives, and even if its turn was then taken back. */
    const onEvent = useCallback((event: HuddleToolEvent) => {
        if (endedRef.current || seenEventsRef.current.has(event.id)) return
        seenEventsRef.current.add(event.id)
        const note = (kind: Note['kind'], text: string) => setNotes((n) => [...n, { id: event.id, at: linesRef.current.length, kind, text }])
        if (event.type === 'asked') return ask(event.question)
        if (event.type === 'lookup') return note('lookup', event.label)
        if (event.type === 'cancelled') {
            const question = cancelCheck(event.questionId)
            if (question) note('stopped', `Stopped checking: ${question}`)
            return
        }
        const before = tasksRef.current
        const next = applyTaskEvent(before, event)
        if (event.type === 'task_removed') dropTask(event.taskId)
        else writeTasks(next)
        if (event.type === 'task_added') {
            if (next.length > before.length) note('added', `Added: ${event.task.title}`)
        } else {
            const task = before.find((t) => t.id === event.taskId)
            if (!task) return
            if (event.type === 'task_removed') note('removed', `Removed: ${task.title}`)
            else note('edited', `Changed: ${next.find((t) => t.id === event.taskId)?.title ?? task.title}`)
        }
    }, [ask, cancelCheck, dropTask, writeTasks])
    const onEventRef = useRef(onEvent)
    useEffect(() => { onEventRef.current = onEvent }, [onEvent])
    useEffect(() => window.ipc.on('huddle:tool', ({ event }) => onEventRef.current(event)), [])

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
        const timers = wants ? [setTimeout(() => quick('ack'), ACK_MS), setTimeout(() => quick('slow'), SLOW_MS)] : []
        try {
            const now = Date.now()
            const { reply, events } = await window.ipc.invoke('spaces:huddleTurn', {
                agentName, briefing, lines: linesRef.current, turnId,
                ...(expect ? { expect } : {}),
                ...(spaceId ? { where: { orgId, spaceId, agentId } } : {}),
                ...(named(tasksRef.current).length > 0 ? { tasks: named(tasksRef.current) } : {}),
                ...(droppedRef.current.length > 0 ? { dropped: droppedRef.current.slice(-TOLD_BACK).map(({ title, said }) => ({ title, said })) } : {}),
                ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
                ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}) })) } : {}),
            })
            for (const event of events ?? []) onEvent(event)
            // The person spoke again while it thought: that newer turn answers instead.
            if (turn !== turnRef.current || endedRef.current) return
            const acked = ackedRef.current === turn
            const did = (events ?? []).length > 0
            // Its sentences were spoken as they came; this is for a reply that came whole.
            if (reply && waiting()) for (const s of sentences(reply)) sayReplyRef.current(turn, s)
            // It did something without a word: at least say it heard.
            if (!reply && did && !acked) quick('ack')
            if (!reply && !did) {
                console.info('[huddle] stayed quiet')
                if (acked || expect === 'reply') sayQuickRef.current('goOn')
                // Once: a second silence is the talker's, not a lost turn.
                else if (expect !== 'waiting') owedRef.current = 'silent'
            }
        } catch (err) {
            if (turn !== turnRef.current || endedRef.current) return
            if (!talkerFailedRef.current) toast(err instanceof Error ? humanizeModelError(err.message) : `${agentName} couldn’t answer`, 'error')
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
    }, [agentName, briefing, onEvent, orgId, spaceId, agentId, stopTurn])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        // Words still being said when they hung up were said all the same.
        const last = interimRef.current.trim()
        endedRef.current = true
        stopTurn()
        tts.cancel()
        listener.stop()
        for (const c of checksRef.current) c.stop.abort()
        logTimings(timingsRef.current, listener.timing?.())
        // Answers that came back but weren't told yet still belong in the transcript.
        onHangUp([...linesRef.current, ...(last ? [{ who: 'you' as const, text: last }] : []), ...answersRef.current.map((a) => a.line)], named(tasksRef.current), droppedRef.current.map((d) => d.title))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onHangUp, stopTurn, tts])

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
            const wants = !followingAlong && wantsReply(text, agentName)
            void takeTurn(wants, wants || answering ? 'reply' : undefined)
        },
        onStolen: () => {
            toast('The huddle ended: something else took the microphone', 'error')
            hangUp()
        },
    }, keyterms)

    useEffect(() => {
        let cancelled = false
        void listener.start().then((result) => {
            if (cancelled || result === 'stopped') return
            if (result === 'ok') { setStarted(true); return }
            toast(result === 'mic-denied' ? 'Allow the microphone to start a huddle' : 'Voice needs a Rowboat sign-in or a Deepgram key', 'error')
            endedRef.current = true
            onHangUp([], [], [])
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
                const telling = answersRef.current.splice(0)
                for (const { line } of telling) push(line)
                setAnswered((all) => all.map((a) => (telling.some((t) => t.id === a.id) ? { ...a, told: true } : a)))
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
            // Still looking, and the room has gone quiet waiting for it (2026-11-30).
            const check = checksRef.current[0]
            if (!check || now - Math.max(lastHeardRef.current, lastSaidRef.current) < NUDGE_QUIET_MS) return
            const nudge = dueNudge(check.askedAt, check.nudges, now)
            if (!nudge) return
            // What it is really doing, when that can be said; else a ready line.
            const doing = nudge === 'long' && check.doing ? spokenDoing(check.doing) : ''
            if (doing && doing !== quickRef.current) {
                quickRef.current = doing
                ttsRef.current.speak(doing)
                check.nudges++
            } else if (sayQuickRef.current(nudge)) check.nudges++
        }, 500)
        return () => clearInterval(timer)
    }, [started, push])

    useEffect(() => {
        if (!started) return
        const at = Date.now()
        const timer = setInterval(() => {
            const ms = Date.now() - at
            setElapsed(ms)
            if (ms >= HUDDLE_MAX_MS) {
                toast('Huddles end at 30 minutes', 'info')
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
    const status: Status = !started || !listener.connected ? 'starting' : speaking ? 'speaking' : thinking ? 'thinking' : 'listening'
    // Counts down to the 30-minute cap, so the limit is in view.
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
    const face: FaceState = status === 'starting' ? 'idle' : status
    const statusText = status === 'starting' ? (wasConnected ? 'Reconnecting…' : 'Connecting…')
        : status === 'thinking' ? <Shimmer duration={1.6}>Thinking…</Shimmer>
        : status === 'speaking' ? 'Speaking'
        : muted ? 'You’re muted' : 'Listening'
    const statusKey = muted && status === 'listening' ? 'muted' : status

    // Full view (2026-11-25): the window decides by its width; the button asks main to maximize or restore.
    const wide = useHuddleWide()
    const roomy = useHuddleWide(ROOMY_PX)
    const [tab, setTab] = useState<'transcript' | 'panel'>('transcript')
    const titleBar = (
        <HuddleTitleBar
            title={`Huddle with ${agentName}`}
            detail={spaceName}
            divided={wide}
            right={<>
                <span title="Only you can see this until you hang up" className="text-muted-foreground"><Lock className="size-3.5" aria-label="Private until you hang up" /></span>
                <span className="min-w-[38px] text-right text-xs tabular-nums text-muted-foreground" title="Huddles end at 30 minutes" aria-label={`${clock} left`}>{clock}</span>
                <button
                    type="button"
                    onClick={() => void window.ipc.invoke('huddle:setExpanded', { expanded: !wide }).catch(() => {})}
                    aria-label={wide ? 'Exit full view' : 'Full view'}
                    title={wide ? 'Exit full view' : 'Full view'}
                    className="-mr-1 grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    {wide ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                </button>
            </>}
        />
    )
    const controls = (
        <CallControls wide={wide} started={started} muted={muted} onMute={toggleMute} onHangUp={hangUp} />
    )

    const panel = (
        <HuddlePanel
            agentName={agentName}
            checks={checks}
            tasks={tasks}
            dropped={dropped}
            answered={answered}
            onStop={stopCheck}
            onEdit={editTask}
            onRemove={dropTask}
            onPutBack={putBack}
            onAdd={addTask}
            onOpenThread={openThread}
        />
    )
    const tabs = <CallTabs tab={tab} onTab={setTab} tasks={tasks.length} checks={checks.length} />
    const questions = checks.map((c) => c.question)

    if (!wide) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                {titleBar}
                <div className="flex shrink-0 flex-col items-center gap-2 pb-4 pt-2">
                    <HuddleFace id={agentId} name={agentName} state={face} />
                    <div className="text-[15px] font-semibold tracking-tight">{agentName}</div>
                    <HuddleStatus id={statusKey}>{statusText}</HuddleStatus>
                </div>
                {tabs}
                {tab === 'panel' ? panel : <Captions agentName={agentName} lines={lines} notes={notes} interim={interim} checking={questions} />}
                <div className="shrink-0 border-t border-border/60 px-6 py-4">{controls}</div>
            </div>
        )
    }

    // What is being said right now, large under the face: your words as they
    // come in, or the agent's line while it speaks.
    const now = interim ? { who: 'you' as const, text: interim } : status === 'speaking' && saying ? { who: 'agent' as const, text: saying } : null

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {titleBar}
            <motion.div
                className={cn('grid min-h-0 flex-1', roomy ? 'grid-cols-[minmax(0,1fr)_minmax(320px,380px)_minmax(320px,380px)]' : 'grid-cols-[minmax(0,1fr)_minmax(340px,420px)]')}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.2 }}
            >
                <div className="relative flex min-h-0 flex-col bg-[radial-gradient(ellipse_at_50%_38%,var(--muted)_0%,transparent_62%)]">
                    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10">
                        <HuddleFace id={agentId} name={agentName} state={face} size="xl" />
                        <div className="text-2xl font-semibold tracking-tight">{agentName}</div>
                        <HuddleStatus id={statusKey}>{statusText}</HuddleStatus>
                        <div className="mt-4 flex h-24 w-full max-w-2xl items-start justify-center text-center">
                            <AnimatePresence mode="wait" initial={false}>
                                {now ? (
                                    <motion.p
                                        key={now.who}
                                        initial={{ opacity: 0, y: 4 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0 }}
                                        transition={{ duration: 0.18 }}
                                        className={cn('line-clamp-3 text-lg leading-relaxed', now.who === 'you' ? 'text-muted-foreground' : 'text-foreground/90')}
                                    >
                                        {now.text}
                                    </motion.p>
                                ) : (
                                    <motion.p key="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="text-[13px] text-muted-foreground">
                                        Open mic · {agentName} speaks up when something is unclear
                                    </motion.p>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                    <div className="flex w-full shrink-0 flex-col items-center gap-4 px-10 pb-8">
                        {controls}
                    </div>
                </div>
                {roomy ? <>
                    <aside aria-label="Transcript" className="flex min-h-0 min-w-0 flex-col border-l border-border/60">
                        <div className="flex h-11 shrink-0 items-center gap-2 px-6">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Transcript</span>
                            {started && <span className="size-1.5 animate-pulse rounded-full bg-red-500" aria-label="Live" title="Live" />}
                        </div>
                        <Captions agentName={agentName} lines={lines} notes={notes} interim={interim} checking={[]} />
                    </aside>
                    <aside aria-label="Tasks and checks" className="flex min-h-0 min-w-0 flex-col border-l border-border/60">{panel}</aside>
                </> : (
                    <aside aria-label="Call details" className="flex min-h-0 min-w-0 flex-col border-l border-border/60 pt-2">
                        {tabs}
                        {tab === 'panel' ? panel : <Captions agentName={agentName} lines={lines} notes={notes} interim={interim} checking={questions} />}
                    </aside>
                )}
            </motion.div>
        </div>
    )
}

// Full view past this width shows the transcript and the panel side by side; below it, one at a time.
const ROOMY_PX = 1240

/** A title being retyped by hand can be empty for a moment; nobody is told of that one. */
const named = (tasks: readonly HuddleLiveTask[]) => tasks.filter((t) => t.title.trim())

/** Transcript, or what the agent is doing and has on its list. */
function CallTabs({ tab, onTab, tasks, checks }: { tab: 'transcript' | 'panel'; onTab: (tab: 'transcript' | 'panel') => void; tasks: number; checks: number }) {
    const item = (value: 'transcript' | 'panel', label: string, extra?: ReactNode) => (
        <button
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => onTab(value)}
            className={cn('flex h-9 flex-1 items-center justify-center gap-1.5 border-b-2 text-xs font-medium transition-colors', tab === value ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
        >
            {label}{extra}
        </button>
    )
    return (
        <div role="tablist" aria-label="Call details" className="flex shrink-0 border-b border-border/60 px-4">
            {item('transcript', 'Transcript')}
            {item('panel', 'Tasks & checks', <>
                {tasks > 0 && <span className="rounded-full bg-muted px-1.5 py-px text-[11px] tabular-nums text-foreground" aria-label={`${tasks} ${tasks === 1 ? 'task' : 'tasks'}`}>{tasks}</span>}
                {checks > 0 && <Loader2 className="size-3 animate-spin" aria-label={`${checks} being checked`} />}
            </>)}
        </div>
    )
}

/** True when the agent's last line was a question, so what they say next is its answer. */
function answersAgent(lines: readonly HuddleLine[]): boolean {
    const back = [...lines].reverse().findIndex((l) => l.who === 'agent')
    return back >= 0 && back <= 2 && lines[lines.length - 1 - back]!.text.trimEnd().endsWith('?')
}

/** The call's delays, for measuring (2026-11-30): numbers only, never what was said. */
function logTimings(turns: readonly TurnTiming[], stt?: { engine: string; wordLagMs: number | null }) {
    const median = (key: 'sentence' | 'sound' | 'quick') => {
        const xs = turns.map((t) => t[key]).filter((x): x is number => x !== undefined).sort((a, b) => a - b)
        return xs.length > 0 ? `${xs[Math.floor(xs.length / 2)]}ms` : '–'
    }
    console.info(`[huddle] ${turns.length} turns · speech-to-text ${stt?.engine ?? '–'}, words ${stt?.wordLagMs ?? '–'}ms behind · after you stop: first sentence ${median('sentence')}, first sound ${median('sound')}, quick line ${median('quick')}`)
}

/** Mute and hang up. In full view they're larger and labelled. */
function CallControls({ wide, started, muted, onMute, onHangUp }: { wide: boolean; started: boolean; muted: boolean; onMute: () => void; onHangUp: () => void }) {
    const round = wide ? 'size-14' : 'size-11'
    const icon = wide ? 'size-5' : 'size-[18px]'
    const label = (text: string) => wide && <span className="text-[11px] text-muted-foreground">{text}</span>
    return (
        <div className={cn('flex items-start justify-center', wide ? 'gap-8' : 'gap-4')}>
            <div className="flex flex-col items-center gap-1.5">
                <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={onMute}
                    disabled={!started}
                    aria-label={muted ? 'Unmute' : 'Mute'}
                    aria-pressed={muted}
                    title={muted ? 'Unmute' : 'Mute'}
                    className={cn(
                        'grid place-items-center rounded-full transition-colors disabled:opacity-40', round,
                        muted ? 'bg-foreground text-background' : 'bg-muted text-foreground hover:bg-muted/70',
                    )}
                >
                    {muted ? <MicOff className={icon} /> : <Mic className={icon} />}
                </motion.button>
                {label(muted ? 'Unmute' : 'Mute')}
            </div>
            <div className="flex flex-col items-center gap-1.5">
                <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={onHangUp}
                    disabled={!started}
                    aria-label="Hang up"
                    title="Hang up"
                    className={cn('grid place-items-center rounded-full bg-red-500 text-white transition-colors hover:bg-red-600 disabled:opacity-40', wide ? 'h-14 w-20' : 'h-11 w-16')}
                >
                    <PhoneOff className={icon} />
                </motion.button>
                {label('Hang up')}
            </div>
        </div>
    )
}

type Group = { who: 'you' | 'agent'; text: string } | { who: 'answer'; question: string } | { who: 'note'; note: Note }

/** Lines in a row from the same speaker read as one turn; what the talker did sits where it did it. */
function groupLines(lines: readonly HuddleLine[], notes: readonly Note[]): Group[] {
    const out: Group[] = []
    const notesAt = (i: number) => { for (const note of notes) if (note.at === i) out.push({ who: 'note', note }) }
    lines.forEach((l, i) => {
        notesAt(i)
        if (l.who === 'answer') {
            out.push({ who: 'answer', question: l.text.split(' — ')[0] ?? l.text })
            return
        }
        const last = out[out.length - 1]
        if (last && last.who === l.who) last.text = `${last.text} ${l.text}`
        else out.push({ who: l.who, text: l.text })
    })
    for (const note of notes) if (note.at >= lines.length) out.push({ who: 'note', note })
    return out
}

const NOTE_ICONS = { added: ListPlus, edited: PencilLine, removed: ListX, lookup: Search, stopped: ListX } as const

function NoteRow({ note }: { note: Note }) {
    const Icon = NOTE_ICONS[note.kind]
    return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mb-4 flex items-center gap-2 text-xs text-muted-foreground">
            <Icon className={cn('size-3.5 shrink-0', note.kind === 'added' && 'text-foreground')} />
            <span className={cn('truncate', note.kind === 'added' && 'text-foreground/90')} title={note.text}>{note.text}</span>
        </motion.div>
    )
}

/** The live transcript: speaker, then what they said; it follows the newest line unless you scroll up. */
function Captions({ agentName, lines, notes, interim, checking }: { agentName: string; lines: readonly HuddleLine[]; notes: readonly Note[]; interim: string; checking: readonly string[] }) {
    const groups = useMemo(() => groupLines(lines, notes), [lines, notes])
    const scrollRef = useRef<HTMLDivElement>(null)
    const pinnedRef = useRef(true)
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && pinnedRef.current) el.scrollTop = el.scrollHeight
    }, [groups, interim, checking])
    const lastIsYou = groups[groups.length - 1]?.who === 'you'
    const empty = groups.length === 0 && !interim

    return (
        <section aria-label="Captions" className="relative min-h-0 flex-1">
            <div
                ref={scrollRef}
                onScroll={(e) => {
                    const el = e.currentTarget
                    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
                }}
                className="h-full overflow-y-auto px-6 pb-4 pt-2 [mask-image:linear-gradient(to_bottom,transparent,black_28px)]"
            >
                {empty && (
                    <p className="pt-6 text-center text-[13px] leading-relaxed text-muted-foreground">
                        Start talking: what got done,<br />what’s broken, and what’s next.
                    </p>
                )}
                {groups.map((g, i) => g.who === 'note' ? <NoteRow key={i} note={g.note} /> : g.who === 'answer' ? (
                    <motion.div key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mb-4 flex items-center gap-2 text-xs text-muted-foreground">
                        <Check className="size-3.5 shrink-0" />
                        <span className="truncate">Checked the code: {g.question}</span>
                    </motion.div>
                ) : (
                    <motion.div key={i} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="mb-4">
                        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{g.who === 'you' ? 'You' : agentName}</div>
                        <p className="text-[14px] leading-relaxed text-foreground/90">
                            {g.text}
                            {interim && i === groups.length - 1 && lastIsYou && <span className="text-muted-foreground"> {interim}</span>}
                        </p>
                    </motion.div>
                ))}
                {interim && !lastIsYou && (
                    <div className="mb-4">
                        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">You</div>
                        <p className="text-[14px] leading-relaxed text-muted-foreground">{interim}</p>
                    </div>
                )}
                {checking.map((q) => (
                    <motion.div key={q} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} role="status" className="mb-3 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 shrink-0 animate-spin" />
                        <span className="truncate"><span className="font-medium text-foreground/80">Checking the code</span> · {q}</span>
                    </motion.div>
                ))}
            </div>
        </section>
    )
}
