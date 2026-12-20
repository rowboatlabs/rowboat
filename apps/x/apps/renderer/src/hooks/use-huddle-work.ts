import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { sameTask, type HuddleLine, type HuddleLiveTask, type HuddleTeamMember, type HuddleToolEvent, type HuddleTurnRequest } from '@x/shared/dist/huddle.js'
import type { HuddleNote } from '@/components/spaces/huddle-stage'
import type { HuddleAnswered, HuddleCheckView } from '@/components/spaces/huddle-panel'
import { isEcho } from '@x/spaces-client/dist/huddle-voice.js'
import { postHuddleQuestion, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent, type HuddleQuestionThread } from '@/lib/huddle-ask'
import { answerLine, applyTaskEvent, named, type HuddleAnswer } from '@x/spaces-client/dist/huddle-live-tasks.js'
import { toast } from '@/components/kit/toast'

// What a huddle's call keeps besides its words (2026-12-02, moved out of
// huddle-call.tsx for the GPT-Live experiment, so both voices share it): the
// task list, the questions out with the agent, and what the talker did. The
// voice is the call's own; this is the same whichever voice talks.

type Agent = { id: string; name: string }
type Check = { id: string; question: string; agent: Agent; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } }
/** A task taken off the list, and how many times the person had spoken by then. */
export type HuddleDropped = HuddleLiveTask & { said: number }
export type HuddleCheck = Check
export type { HuddleAnswer }
// The manager warms up this many of the person's own agents at most: each warm-up is a run.
const MAX_WARM = 3
// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10

// Shared with the phone since 2026-12-12 (spaces-client's huddle-live-tasks.ts).
export { answerLine, named }

export function useHuddleWork({ orgId, agentId, agentName, team, focus, warm = true, linesRef, endedRef, onAnswer, onDoing, onEndCall }: {
    orgId: string
    agentId: string
    agentName: string
    /** A call with the manager (exp/huddle-manager): questions go to the agent each one names. */
    team?: readonly HuddleTeamMember[]
    /** A group huddle (2026-12-17): the agent on the team they last talked to, who gets what names no one. */
    focus?: string
    /** False for someone else's agent: not woken at the start, since a warm-up is a run on its owner's setup. */
    warm?: boolean
    linesRef: MutableRefObject<HuddleLine[]>
    endedRef: MutableRefObject<boolean>
    /** An answer back from the agent, for the call to tell. */
    onAnswer: (answer: HuddleAnswer) => void
    /** What the agent is doing on a question, as it changes. */
    onDoing?: (check: HuddleCheck) => void
    /** The person said yes to ending the call: say goodbye, then hang up. */
    onEndCall?: () => void
}) {
    const onAnswerRef = useRef(onAnswer)
    const onDoingRef = useRef(onDoing)
    const onEndCallRef = useRef(onEndCall)
    useEffect(() => {
        onAnswerRef.current = onAnswer
        onDoingRef.current = onDoing
        onEndCallRef.current = onEndCall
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
    // This huddle's thread in the DM with each agent asked, once its first question is posted.
    const threadsRef = useRef(new Map<string, Promise<HuddleQuestionThread> | null>())
    const teamRef = useRef(team)
    const focusRef = useRef(focus)
    useEffect(() => { focusRef.current = focus }, [focus])
    const managed = !!team && team.length > 0
    /** Who a question goes to: the agent it names, in a call with the manager; else the call's agent. */
    const agentFor = useCallback((id?: string): Agent => {
        const member = teamRef.current?.find((m) => m.id === id) ?? teamRef.current?.find((m) => m.id === focusRef.current) ?? teamRef.current?.[0]
        return member ? { id: member.id, name: member.name } : { id: agentId, name: agentName }
    }, [agentId, agentName])

    // The agent is woken when the call starts (2026-12-07), so its machine and harness start
    // during the hellos, not on the first question. Once per call: StrictMode runs effects twice.
    // With the manager, the person's own agents on the team, a few at most.
    useEffect(() => {
        if (threadsRef.current.size > 0 || endedRef.current || !warm) return
        const woken = managed ? (teamRef.current ?? []).filter((m) => m.mine).slice(0, MAX_WARM) : [{ id: agentId, name: agentName }]
        for (const agent of woken) {
            const started = warmHuddleAgent({ orgId, agent: { id: agent.id, name: agent.name } }).then((w) => w.thread)
            threadsRef.current.set(agent.id, started)
            // A warm-up that never got posted leaves no thread: the first question starts it, as before.
            started.catch(() => { if (threadsRef.current.get(agent.id) === started) threadsRef.current.set(agent.id, null) })
        }
    }, [orgId, agentId, agentName, endedRef, managed, warm])

    const showChecks = useCallback((next: Check[]) => {
        checksRef.current = next
        setChecks(next.map((c) => ({ id: c.id, question: c.question, askedAt: c.askedAt, ...(managed ? { agentName: c.agent.name } : {}), ...(c.doing ? { doing: c.doing } : {}), ...(c.posted ? { thread: c.posted.thread } : {}) })))
    }, [managed])

    const ask = useCallback((question: string, askId?: string) => {
        if (endedRef.current) return
        const agent = agentFor(askId)
        // The talker can ask the same thing twice in a row; one check answers both (2026-11-25).
        if (checksRef.current.some((c) => c.agent.id === agent.id && isEcho(question, c.question))) return
        const check: Check = { id: `q${++checkIdRef.current}`, question, agent, askedAt: Date.now(), nudges: 0, stop: new AbortController() }
        showChecks([...checksRef.current, check])
        const done = (state: 'answered' | 'failed', text: string) => {
            // Cancelled meanwhile: nobody wants it any more.
            if (!checksRef.current.includes(check)) return
            showChecks(checksRef.current.filter((c) => c !== check))
            if (endedRef.current) return
            onAnswerRef.current({ id: check.id, question, state, text, ...(managed ? { from: agent.name } : {}) })
            setAnswered((all) => [...all, { id: check.id, question, state, text, ...(managed ? { agentName: agent.name } : {}), ...(check.posted ? { thread: check.posted.thread } : {}) }])
        }
        const signal = check.stop.signal
        // One thread for the whole huddle, so one agent session: the warm-up or the first question
        // starts it, and the rest wait for it to exist before replying in it (2026-11-25). Not for the
        // warm-up's reply (2026-12-10): the agent takes a question up as soon as it can.
        const prior = threadsRef.current.get(agent.id) ?? null
        const lines = linesRef.current
        const posted = (async () => {
            const thread = (await prior?.catch(() => undefined)) ?? undefined
            // Stopped, or the call ended, while the thread was being started: never posted.
            if (signal.aborted) throw new Error('Stopped')
            return postHuddleQuestion({ orgId, agent, question, lines, thread })
        })()
        // Each question passes the thread on, so one whose warm-up or first question failed starts it
        // for the rest (2026-12-07). One that never got posted passes on the thread before it, if any.
        const mine = posted.then((p) => p.thread, (err) => prior ?? Promise.reject(err))
        threadsRef.current.set(agent.id, mine)
        mine.catch(() => { if (threadsRef.current.get(agent.id) === mine) threadsRef.current.set(agent.id, null) })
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
    }, [orgId, agentFor, managed, showChecks, linesRef, endedRef])

    const cancelCheck = useCallback((id: string): string | null => {
        const check = checksRef.current.find((c) => c.id === id)
        if (!check) return null
        showChecks(checksRef.current.filter((c) => c !== check))
        check.stop.abort()
        stoppedRef.current.push(check.question)
        setAnswered((all) => [...all, { id, question: check.question, state: 'stopped', text: 'Stopped before it answered.', ...(managed ? { agentName: check.agent.name } : {}), ...(check.posted ? { thread: check.posted.thread } : {}) }])
        // Posted already: the agent is told to stop. Otherwise it is told once it is.
        if (check.posted) void stopHuddleQuestion({ orgId, agent: check.agent, ...check.posted }).catch(() => {})
        return check.question
    }, [orgId, managed, showChecks])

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
    // In a group huddle, one added by hand is for the agent they last talked to.
    const forFocus = () => (focusRef.current ? { agentId: focusRef.current } : {})
    const addTask = (title: string) => writeTasks([...tasksRef.current, { id: `m${++byHandRef.current}`, kind: 'pr', title, detail: '', quote: '', asked: true, ...forFocus() }])
    const putBack = (id: string) => {
        const back = droppedRef.current.find((d) => d.id === id)
        if (!back) return
        const { kind, title, detail, quote, asked, agentId: doer } = back
        writeTasks([...tasksRef.current, { id: `m${++byHandRef.current}`, kind, title, detail, quote, asked, ...(doer ? { agentId: doer } : forFocus()) }])
    }
    const stopCheck = (id: string) => {
        const question = cancelCheck(id)
        if (question) setNotes((n) => [...n, { id: `stop-${id}`, at: linesRef.current.length, kind: 'stopped', text: `You stopped: ${question}` }])
    }
    const openThread = (thread: HuddleQuestionThread) => {
        void window.ipc.invoke('huddle:openThread', { orgId, ...thread }).catch(() => toast.error('Couldn’t open the thread'))
    }

    /** Something the talker did: once, however often it arrives, and even if its turn was then taken back. */
    const onEvent = useCallback((event: HuddleToolEvent) => {
        if (endedRef.current || seenEventsRef.current.has(event.id)) return
        seenEventsRef.current.add(event.id)
        const note = (kind: HuddleNote['kind'], text: string) => setNotes((n) => [...n, { id: event.id, at: linesRef.current.length, kind, text }])
        if (event.type === 'asked') return ask(event.question, event.agentId)
        if (event.type === 'lookup') return note('lookup', event.label)
        if (event.type === 'end_call') return onEndCallRef.current?.()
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
    const turnState = useCallback((now: number): Pick<HuddleTurnRequest, 'tasks' | 'dropped' | 'stopped' | 'checks' | 'team' | 'focus'> => ({
        ...(teamRef.current && teamRef.current.length > 0 ? { team: [...teamRef.current] } : {}),
        ...(focusRef.current && teamRef.current?.some((m) => m.id === focusRef.current) ? { focus: focusRef.current } : {}),
        ...(named(tasksRef.current).length > 0 ? { tasks: named(tasksRef.current) } : {}),
        ...(droppedRef.current.length > 0 ? { dropped: droppedRef.current.slice(-TOLD_BACK).map(({ title, said }) => ({ title, said })) } : {}),
        ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
        ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}), ...(teamRef.current?.length ? { agent: c.agent.name } : {}) })) } : {}),
    }), [])

    /** Stops every question out: the call is over. */
    const stopAll = useCallback(() => {
        for (const c of checksRef.current) c.stop.abort()
    }, [])

    return {
        tasks, dropped, checks, answered, notes, setNotes,
        tasksRef, droppedRef, checksRef,
        onEvent, turnState, stopAll, stopCheck, openThread,
        taskActions: { onEdit: editTask, onRemove: dropTask, onPutBack: putBack, onAdd: addTask },
    }
}
