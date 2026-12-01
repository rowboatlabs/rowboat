import type { spaces } from '@x/shared'
import type { HuddleTaskStatus } from '@/lib/huddle-tasks'
import { HUDDLE_CARRY_ON, HUDDLE_MORE_MARKER, huddleDoneIn } from '@/lib/huddle-tasks'

// Where a huddle's tasks are up to (2026-12-01): read from the agent's runs in
// the thread and what it has said is done. `current` is the task it is on,
// which the agent doesn't report: it was asked to take them in order, so it is
// the first one left, and only while it is working on the tasks themselves.

export type HuddleProgress =
    | { kind: 'working'; current: number | null; activity?: string; invocation: spaces.Invocation }
    | { kind: 'needs'; current: number | null; activity?: string; approval?: spaces.Approval; invocation?: spaces.Invocation }
    | { kind: 'queued'; next: boolean; invocation: spaces.Invocation }
    | { kind: 'failed'; error?: string; invocation: spaces.Invocation }
    | { kind: 'done'; at?: string }
    | { kind: 'ended'; stopped: boolean }

const ENDED: readonly spaces.InvocationState[] = ['done', 'failed', 'cancelled', 'refused']

export function huddleProgress({ agentId, message, tasks, replies, invocations }: {
    agentId: string
    message: spaces.Message
    tasks: readonly HuddleTaskStatus[]
    replies: readonly spaces.Message[]
    invocations: readonly spaces.Invocation[]
}): HuddleProgress {
    const left = tasks.filter((t) => !t.done)
    const runs = invocations
        .filter((i) => i.agentId === agentId && i.conversation.threadRootId === (message.threadRoot ?? message.id) && !i.steers)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    const forTasks = (i: spaces.Invocation) => i.trigger.messageId === message.id || i.trigger.body.includes(HUDDLE_CARRY_ON) || i.trigger.body.includes(HUDDLE_MORE_MARKER)
    // Its run on the tasks, while there is one; else whatever else it is doing here; else how the tasks' run ended.
    const run = runs.find((i) => forTasks(i) && !ENDED.includes(i.state)) ?? runs.find((i) => !ENDED.includes(i.state)) ?? runs.find(forTasks)
    const live = !!run && !ENDED.includes(run.state)
    const current = live && forTasks(run) ? left[0]?.n ?? null : null

    if (live && run.state === 'waiting') {
        const approval = [...replies].reverse().find((m) => m.approval?.agentId === agentId && m.approval.state === 'open' && !m.deletedAt)?.approval
        return { kind: 'needs', current, invocation: run, ...(run.activity ? { activity: run.activity } : {}), ...(approval ? { approval } : {}) }
    }
    if (left.length === 0 && tasks.length > 0) {
        const last = [...replies].reverse().find((m) => m.author.memberId === agentId && m.offset > message.offset && huddleDoneIn(m.body, tasks).done.length > 0)
        return { kind: 'done', ...(last ? { at: last.postedAt } : {}) }
    }
    if (live && run.state === 'working') return { kind: 'working', current, invocation: run, ...(run.activity ? { activity: run.activity } : {}) }
    if (live) return { kind: 'queued', next: run.state === 'queued', invocation: run }
    if (run?.state === 'failed' || run?.state === 'refused') {
        const error = run.error ?? run.refusal?.message
        return { kind: 'failed', invocation: run, ...(error ? { error } : {}) }
    }
    return { kind: 'ended', stopped: run?.state === 'cancelled' }
}
