import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { HuddleItem, HuddleLine, HuddleTeamMember, HuddleToolEvent, HuddleTurnRequest } from '@x/shared/dist/huddle.js'
import type { HuddleAnswered, HuddleCheckView, HuddleNote } from '@/components/spaces/huddle-stage'
import { isEcho } from '@x/spaces-client/dist/huddle-voice.js'
import type { HuddleThread } from '@x/spaces-client/dist/huddle-thread.js'
import { postHuddleQuestion, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent, type HuddleQuestionThread } from '@/lib/huddle-ask'
import { answerLine, type HuddleAnswer } from '@x/spaces-client/dist/huddle-live-tasks.js'
import { toast } from '@/components/kit/toast'

// What a huddle's call keeps besides its words (2026-12-02, moved out of
// huddle-call.tsx for the GPT-Live experiment, so both voices share it): the
// questions out with the agent, and what the talker did. The voice is the
// call's own; this is the same whichever voice talks. It kept the call's task
// list too until 2026-12-19, when the list went (docs/huddles.md).

type Agent = { id: string; name: string }
type Check = { id: string; question: string; agent: Agent; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } }
export type HuddleCheck = Check
export type { HuddleAnswer }
// The manager warms up this many of the person's own agents at most: each warm-up is a run.
const MAX_WARM = 3
// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10

// Shared with the phone since 2026-12-12 (spaces-client's huddle-live-tasks.ts).
export { answerLine }

export function useHuddleWork({ orgId, spaceId, card, agentId, agentName, team, focus, warm = true, linesRef, endedRef, onAnswer, onDoing, onEndCall, onDraw }: {
    orgId: string
    /** The Space the call was started from: its questions go in one thread there (2026-12-20). Absent, in a DM per agent. */
    spaceId?: string
    /** The huddle's card in that Space (2026-12-23): its questions reply under it. */
    card?: HuddleThread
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
    /** The backend drew on the call's whiteboard (2026-12-24): add it to the open board. */
    onDraw?: (event: Extract<HuddleToolEvent, { type: 'draw' }>) => void
}) {
    const onAnswerRef = useRef(onAnswer)
    const onDoingRef = useRef(onDoing)
    const onEndCallRef = useRef(onEndCall)
    const onDrawRef = useRef(onDraw)
    useEffect(() => {
        onDrawRef.current = onDraw
        onAnswerRef.current = onAnswer
        onDoingRef.current = onDoing
        onEndCallRef.current = onEndCall
    })
    const [checks, setChecks] = useState<HuddleCheckView[]>([])
    const [answered, setAnswered] = useState<HuddleAnswered[]>([])
    const stoppedRef = useRef<string[]>([])
    // What the call changed in the Space, told back each turn so a request handed over twice is done once.
    const doneRef = useRef<NonNullable<HuddleTurnRequest['done']>>([])
    // The tasks made and threads started in this call, for its list (2026-12-20): real already, so only shown.
    const [items, setItems] = useState<Array<HuddleItem & { id: string }>>([])
    // The same, for the wrap-up once the call hangs up (2026-12-21), which reads it outside a render.
    const itemsRef = useRef<Array<HuddleItem & { id: string }>>([])
    const checksRef = useRef<Check[]>([])
    const checkIdRef = useRef(0)
    const [notes, setNotes] = useState<HuddleNote[]>([])
    const seenEventsRef = useRef(new Set<string>())
    // This huddle's thread, once its warm-up or first question is posted: one in the call's Space for
    // every agent asked (2026-12-20), else one in the DM with each.
    const threadsRef = useRef(new Map<string, Promise<HuddleQuestionThread> | null>())
    const threadKey = useCallback((agent: Agent) => (spaceId ? '' : agent.id), [spaceId])
    const teamRef = useRef(team)
    const focusRef = useRef(focus)
    useEffect(() => { focusRef.current = focus }, [focus])
    const managed = !!team && team.length > 0
    /** Who a question goes to: the agent it names, in a call with the manager; else the call's agent. */
    const agentFor = useCallback((id?: string, name?: string): Agent => {
        const member = teamRef.current?.find((m) => m.id === id) ?? teamRef.current?.find((m) => m.id === focusRef.current) ?? teamRef.current?.[0]
        if (member) return { id: member.id, name: member.name }
        // Another agent in the Space, named in a call with one agent (2026-12-20).
        return id && name ? { id, name } : { id: agentId, name: agentName }
    }, [agentId, agentName])

    // The agent is woken when the call starts (2026-12-07), so its machine and harness start
    // during the hellos, not on the first question. Once per call: StrictMode runs effects twice.
    // With the manager, the person's own agents on the team, a few at most.
    useEffect(() => {
        // Not in the call's Space (2026-12-20, Gagan: "no need to invoke it in the space"): nothing goes there until a question.
        if (threadsRef.current.size > 0 || endedRef.current || !warm || spaceId) return
        const woken = managed ? (teamRef.current ?? []).filter((m) => m.mine).slice(0, MAX_WARM) : [{ id: agentId, name: agentName }]
        for (const agent of woken) {
            const started = warmHuddleAgent({ orgId, agent: { id: agent.id, name: agent.name } }).then((w) => w.thread)
            threadsRef.current.set(agent.id, started)
            // A warm-up that never got posted leaves no thread: the first question starts it, as before.
            started.catch(() => { if (threadsRef.current.get(agent.id) === started) threadsRef.current.set(agent.id, null) })
        }
    }, [orgId, spaceId, agentId, agentName, endedRef, managed, warm])

    const showChecks = useCallback((next: Check[]) => {
        checksRef.current = next
        setChecks(next.map((c) => ({ id: c.id, question: c.question, askedAt: c.askedAt, ...(managed ? { agentName: c.agent.name } : {}), ...(c.doing ? { doing: c.doing } : {}), ...(c.posted ? { thread: c.posted.thread } : {}) })))
    }, [managed])

    const ask = useCallback((question: string, askId?: string, askName?: string) => {
        if (endedRef.current) return
        const agent = agentFor(askId, askName)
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
        const key = threadKey(agent)
        // Under the huddle's card, posted by the first that needs it (2026-12-23, Gagan: "all the qs asked
        // should be under a single huddle card").
        const prior = card
            ? card.root().then((rootMessageId) => ({ spaceId: card.spaceId, rootMessageId }))
            : threadsRef.current.get(key) ?? null
        const lines = linesRef.current
        const posted = (async () => {
            const thread = (await prior?.catch(() => undefined)) ?? undefined
            // Stopped, or the call ended, while the thread was being started: never posted.
            if (signal.aborted) throw new Error('Stopped')
            return postHuddleQuestion({ orgId, agent, question, lines, thread, ...(spaceId ? { spaceId } : {}) })
        })()
        // Each question passes the thread on, so one whose warm-up or first question failed starts it
        // for the rest (2026-12-07). One that never got posted passes on the thread before it, if any.
        const mine = posted.then((p) => p.thread, (err) => prior ?? Promise.reject(err))
        threadsRef.current.set(key, mine)
        mine.catch(() => { if (threadsRef.current.get(key) === mine) threadsRef.current.set(key, null) })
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
    }, [orgId, spaceId, card, agentFor, threadKey, managed, showChecks, linesRef, endedRef])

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
        if (event.type === 'asked') return ask(event.question, event.agentId, event.agentName)
        if (event.type === 'lookup') return note('lookup', event.label)
        if (event.type === 'did') {
            doneRef.current.push({ tool: event.tool, label: event.label, quote: event.quote })
            const { item } = event
            if (item) {
                itemsRef.current = [...itemsRef.current, { ...item, id: event.id }]
                setItems(itemsRef.current)
            }
            return note('did', event.label)
        }
        if (event.type === 'end_call') return onEndCallRef.current?.()
        if (event.type === 'draw') {
            // Told back as done, so a handover GPT-Live makes twice doesn't draw it twice.
            doneRef.current.push({ tool: 'draw_on_board', label: `Drew ${event.label} on the whiteboard`, quote: '' })
            onDrawRef.current?.(event)
            return note('did', `Drew ${event.label}`)
        }
        const question = cancelCheck(event.questionId)
        if (question) note('stopped', `Stopped checking: ${question}`)
    }, [ask, cancelCheck, endedRef, linesRef])
    const onEventRef = useRef(onEvent)
    useEffect(() => { onEventRef.current = onEvent }, [onEvent])
    useEffect(() => window.ipc.on('huddle:tool', ({ event }) => onEventRef.current(event)), [])

    /** The questions out and those stopped, as a talker turn is told them. */
    const turnState = useCallback((now: number): Pick<HuddleTurnRequest, 'done' | 'stopped' | 'checks' | 'team' | 'focus'> => ({
        ...(doneRef.current.length > 0 ? { done: doneRef.current.slice(-TOLD_BACK) } : {}),
        ...(teamRef.current && teamRef.current.length > 0 ? { team: [...teamRef.current] } : {}),
        ...(focusRef.current && teamRef.current?.some((m) => m.id === focusRef.current) ? { focus: focusRef.current } : {}),
        ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
        ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}), ...(teamRef.current?.length ? { agent: c.agent.name } : {}) })) } : {}),
    }), [])

    /** Stops every question out: the call is over. */
    const stopAll = useCallback(() => {
        for (const c of checksRef.current) c.stop.abort()
    }, [])

    return {
        checks, answered, notes, setNotes, items, itemsRef,
        checksRef,
        onEvent, turnState, stopAll, stopCheck, openThread,
    }
}
