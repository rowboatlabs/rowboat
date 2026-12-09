import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { sameTask, type HuddleLine, type HuddleLiveTask, type HuddleToolEvent, type HuddleTurnRequest } from '@x/shared/dist/huddle.js'
import type { HuddleNote } from '@/components/spaces/huddle-stage'
import type { HuddleAnswered, HuddleCheckView } from '@/components/spaces/huddle-panel'
import { isEcho } from '@/lib/huddle-voice'
import { postHuddleQuestion, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent, type HuddleQuestionThread } from '@/lib/huddle-ask'
import { applyTaskEvent } from '@/lib/huddle-live-tasks'
import { toast } from '@/lib/toast'

// What a huddle's call keeps besides its words (2026-12-02, moved out of
// huddle-call.tsx for the GPT-Live experiment, so both voices share it): the
// task list, the questions out with the agent, and what the talker did. The
// voice is the call's own; this is the same whichever voice talks.

type Check = { id: string; question: string; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } }
/** A task taken off the list, and how many times the person had spoken by then. */
export type HuddleDropped = HuddleLiveTask & { said: number }
export type HuddleCheck = Check
/** What came back from a question to the agent. */
export type HuddleAnswer = { id: string; question: string; state: 'answered' | 'failed'; text: string }
// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10

/** An answer as the transcript keeps it. */
export const answerLine = (a: Pick<HuddleAnswer, 'question' | 'state' | 'text'>): HuddleLine =>
    ({ who: 'answer', text: `${a.question} — ${a.state === 'failed' ? `couldn’t check: ${a.text}` : a.text}` })

/** A title being retyped by hand can be empty for a moment; nobody is told of that one. */
export const named = (tasks: readonly HuddleLiveTask[]) => tasks.filter((t) => t.title.trim())

export function useHuddleWork({ orgId, agentId, agentName, linesRef, endedRef, onAnswer, onDoing }: {
    orgId: string
    agentId: string
    agentName: string
    linesRef: MutableRefObject<HuddleLine[]>
    endedRef: MutableRefObject<boolean>
    /** An answer back from the agent, for the call to tell. */
    onAnswer: (answer: HuddleAnswer) => void
    /** What the agent is doing on a question, as it changes. */
    onDoing?: (check: HuddleCheck) => void
}) {
    const onAnswerRef = useRef(onAnswer)
    const onDoingRef = useRef(onDoing)
    useEffect(() => {
        onAnswerRef.current = onAnswer
        onDoingRef.current = onDoing
    })
    const [checks, setChecks] = useState<HuddleCheckView[]>([])
    const [answered, setAnswered] = useState<HuddleAnswered[]>([])
    const stoppedRef = useRef<string[]>([])
    const checksRef = useRef<Check[]>([])
    const checkIdRef = useRef(0)
    const [tasks, setTasks] = useState<HuddleLiveTask[]>([])
    const tasksRef = useRef<HuddleLiveTask[]>([])
    const [dropped, setDropped] = useState<HuddleDropped[]>([])
    const droppedRef = useRef<HuddleDropped[]>([])
    const byHandRef = useRef(0)
    const [notes, setNotes] = useState<HuddleNote[]>([])
    const seenEventsRef = useRef(new Set<string>())
    // This huddle's thread in the DM with the agent, once its first question is posted.
    const threadRef = useRef<Promise<HuddleQuestionThread> | null>(null)
    // Settles once the warm-up turn is over; questions are posted after it (lib/huddle-ask.ts warmHuddleAgent).
    const readyRef = useRef<Promise<void> | null>(null)
    const warmStopRef = useRef(new AbortController())

    // The agent is woken when the call starts (2026-12-07), so its machine and harness start
    // during the hellos, not on the first question. Once per call: StrictMode runs effects twice.
    useEffect(() => {
        if (threadRef.current || endedRef.current) return
        const warmed = warmHuddleAgent({ orgId, agent: { id: agentId, name: agentName }, signal: warmStopRef.current.signal })
        const started = warmed.then((w) => w.thread)
        threadRef.current = started
        readyRef.current = warmed.then((w) => w.ready, () => {})
        // A warm-up that never got posted leaves no thread: the first question starts it, as before.
        started.catch(() => { if (threadRef.current === started) threadRef.current = null })
    }, [orgId, agentId, agentName, endedRef])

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
            onAnswerRef.current({ id: check.id, question, state, text })
            setAnswered((all) => [...all, { id: check.id, question, state, text, ...(check.posted ? { thread: check.posted.thread } : {}) }])
        }
        const agent = { id: agentId, name: agentName }
        const signal = check.stop.signal
        // One thread for the whole huddle, so one agent session: the first question starts it, and
        // the rest wait for it to exist before replying in it (2026-11-25).
        const prior = threadRef.current
        const ready = readyRef.current
        const lines = linesRef.current
        const posted = (async () => {
            const thread = (await prior?.catch(() => undefined)) ?? undefined
            await ready
            // Stopped, or the call ended, while the warm-up ran: never posted.
            if (signal.aborted) throw new Error('Stopped')
            return postHuddleQuestion({ orgId, agent, question, lines, thread })
        })()
        // Each question passes the thread on, so one whose warm-up or first question failed starts it
        // for the rest (2026-12-07). One that never got posted passes on the thread before it, if any.
        const mine = posted.then((p) => p.thread, (err) => prior ?? Promise.reject(err))
        threadRef.current = mine
        mine.catch(() => { if (threadRef.current === mine) threadRef.current = null })
        void posted
            .then((p) => {
                check.posted = { thread: p.thread, messageId: p.messageId }
                showChecks(checksRef.current)
                if (signal.aborted) void stopHuddleQuestion({ orgId, agent, ...check.posted }).catch(() => {})
                return waitForHuddleAnswer({
                    orgId, agent, thread: p.thread, after: p.offset, messageId: p.messageId, signal,
                    onDoing: (doing) => { check.doing = doing; showChecks(checksRef.current); onDoingRef.current?.(check) },
                })
            })
            .then((answer) => done('answered', answer))
            .catch((err) => done('failed', err instanceof Error ? err.message : 'no answer'))
    }, [orgId, agentId, agentName, showChecks, linesRef, endedRef])

    const cancelCheck = useCallback((id: string): string | null => {
        const check = checksRef.current.find((c) => c.id === id)
        if (!check) return null
        showChecks(checksRef.current.filter((c) => c !== check))
        check.stop.abort()
        stoppedRef.current.push(check.question)
        setAnswered((all) => [...all, { id, question: check.question, state: 'stopped', text: 'Stopped before it answered.', ...(check.posted ? { thread: check.posted.thread } : {}) }])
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
    }, [writeTasks, linesRef])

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
        const note = (kind: HuddleNote['kind'], text: string) => setNotes((n) => [...n, { id: event.id, at: linesRef.current.length, kind, text }])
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
    }, [ask, cancelCheck, dropTask, writeTasks, endedRef, linesRef])
    const onEventRef = useRef(onEvent)
    useEffect(() => { onEventRef.current = onEvent }, [onEvent])
    useEffect(() => window.ipc.on('huddle:tool', ({ event }) => onEventRef.current(event)), [])

    /** The list, what came off it, and the questions out, as a talker turn is told them. */
    const turnState = useCallback((now: number): Pick<HuddleTurnRequest, 'tasks' | 'dropped' | 'stopped' | 'checks'> => ({
        ...(named(tasksRef.current).length > 0 ? { tasks: named(tasksRef.current) } : {}),
        ...(droppedRef.current.length > 0 ? { dropped: droppedRef.current.slice(-TOLD_BACK).map(({ title, said }) => ({ title, said })) } : {}),
        ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
        ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}) })) } : {}),
    }), [])

    /** Stops every question out: the call is over. */
    const stopAll = useCallback(() => {
        warmStopRef.current.abort()
        for (const c of checksRef.current) c.stop.abort()
    }, [])

    return {
        tasks, dropped, checks, answered, notes, setNotes,
        tasksRef, droppedRef, checksRef,
        onEvent, turnState, stopAll, stopCheck, openThread,
        taskActions: { onEdit: editTask, onRemove: dropTask, onPutBack: putBack, onAdd: addTask },
    }
}
