import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import { spaces } from '@x/shared'
import { IconButton, TextButton } from '@/components/kit/button'
import { ErrorState, LoadingState, SectionTitle } from '@/components/kit/page'
import { useMemberNames, useSpaceName } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { AGENT_WORK_DAYS, agentWork } from '@/lib/spaces-agent-work'
import { TASK_STATUS_LABEL, dueLabel, loadSpaceTasks, taskWhy, useSpaceTasks, useTaskRefs } from '@/lib/spaces-tasks'
import { cn } from '@/lib/utils'

// An agent's work in the space its profile was opened from (2026-12-30,
// "paperclip ai agent roles discussion" in rowboat): what it has, what waits
// for its review, and what it finished lately, so someone who missed the
// thread can see who is on it and what happens next. In the profile, which
// every reader of the space can open; an agent's settings are its owner's and
// the admins'. This space only: a count from a space the reader is not in
// would tell them of it.
//
// It imports nothing from task-card.tsx: that draws faces with atoms.tsx,
// which draws this.

/** What has to happen next, when the task cannot simply go on. */
function nextStep(task: spaces.Task, refs: readonly spaces.TaskRefInfo[], nameOf: (id: string) => string): string | null {
    if (task.status === 'blocked') return task.blocked ?? null
    if (task.status === 'in_review' && task.reviewer) return `Waiting for ${nameOf(task.reviewer)} to review`
    return taskWhy(task, refs)
}

function WorkRow({ task, refs, reviewing = false, onOpen, onOpenThread }: {
    task: spaces.Task
    refs: readonly spaces.TaskRefInfo[]
    /** Listed because this agent reviews it: say whose work it is instead of who reviews it. */
    reviewing?: boolean
    onOpen: () => void
    onOpenThread?: () => void
}) {
    const names = useMemberNames()
    const nameOf = (id: string) => names.get(id) ?? id
    const due = dueLabel(task)
    const next = reviewing ? null : nextStep(task, refs, nameOf)
    const who = reviewing
        ? task.assignee && `From ${nameOf(task.assignee)}`
        : task.reviewer && task.status !== 'in_review' && `Reviewer ${nameOf(task.reviewer)}`
    return (
        <li data-task={task.id} className="flex items-start gap-2 py-2 text-sm">
            <span aria-hidden="true" className="space-task-dot mt-1.5" data-status={task.status} />
            <div className="min-w-0 flex-1">
                <TextButton variant="inherit" onClick={onOpen} className="max-w-full text-left font-medium [overflow-wrap:anywhere]">{task.title}</TextButton>
                <p className="flex flex-wrap gap-x-2 text-muted-foreground">
                    <span>{TASK_STATUS_LABEL[task.status]}</span>
                    {who && <span>{who}</span>}
                    {due && <span className={cn(due.overdue && 'font-medium text-destructive')}>{due.text}{due.overdue && ' (overdue)'}</span>}
                </p>
                {next && <p className="mt-0.5 line-clamp-3 [overflow-wrap:anywhere]">{next}</p>}
                {task.status === 'done' && task.result && <p className="mt-0.5 line-clamp-3 [overflow-wrap:anywhere]">{task.result}</p>}
                {task.outputs.length > 0 && (
                    <ul aria-label="Outputs" className="mt-0.5 flex flex-col">
                        {task.outputs.map((output, at) => (
                            <li key={`${at}/${output.url}`} className="min-w-0 truncate">
                                <a href={output.url} target="_blank" rel="noreferrer" className="text-link hover:underline">{output.title}</a>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {onOpenThread && <IconButton size="sm" label="Open thread" onClick={onOpenThread}><MessageSquare /></IconButton>}
        </li>
    )
}

function Group({ title, tasks, children }: { title: string; tasks: readonly spaces.Task[]; children: (task: spaces.Task) => ReactNode }) {
    if (tasks.length === 0) return null
    return (
        <section aria-label={title}>
            <SectionTitle as="h4" size="label" className="flex items-baseline gap-1.5">{title}<span className="font-normal tabular-nums">{tasks.length}</span></SectionTitle>
            <ul className="divide-y divide-border">{tasks.map(children)}</ul>
        </section>
    )
}

export function AgentWork({ agentId, onLeave }: {
    agentId: string
    /** Called before a task or a thread opens: the profile closes over it. */
    onLeave: () => void
}) {
    const refs = useSpaceRefs()
    const nav = useSpaceNav()
    // Nowhere to read tasks from, or nowhere to open one: a page that is not a space's.
    if (!refs?.spaceId || !nav?.onOpenTask) return null
    return <SpaceWork key={`${refs.orgId}/${refs.spaceId}/${agentId}`} orgId={refs.orgId} spaceId={refs.spaceId} direct={refs.directWith !== undefined} agentId={agentId}
        onOpenTask={(taskId) => { onLeave(); nav.onOpenTask?.(taskId) }}
        {...(nav.onOpenMessage ? { onOpenThread: (root: string) => { onLeave(); nav.onOpenMessage?.(refs.orgId, refs.spaceId, root) } } : {})} />
}

function SpaceWork({ orgId, spaceId, direct, agentId, onOpenTask, onOpenThread }: {
    orgId: string
    spaceId: string
    direct: boolean
    agentId: string
    onOpenTask: (taskId: string) => void
    onOpenThread?: (rootMessageId: string) => void
}) {
    const spaceName = useSpaceName(spaceId)
    const tasks = useSpaceTasks(orgId, spaceId)
    const taskRefs = useTaskRefs(orgId)
    const [read, setRead] = useState<'loading' | 'done' | 'failed'>('loading')
    const load = useCallback(() => {
        let gone = false
        loadSpaceTasks(orgId, spaceId).then(() => { if (!gone) setRead('done') }, () => { if (!gone) setRead('failed') })
        return () => { gone = true }
    }, [orgId, spaceId])
    useEffect(load, [load])

    const { assigned, reviews, finished } = agentWork(tasks, agentId)
    const row = (task: spaces.Task, reviewing = false) => (
        <WorkRow key={task.id} task={task} refs={taskRefs} reviewing={reviewing} onOpen={() => onOpenTask(task.id)}
            {...(task.threadRoot && onOpenThread ? { onOpenThread: () => onOpenThread(task.threadRoot!) } : {})} />
    )
    return (
        <section aria-label="Work" className="flex flex-col gap-3 border-t border-border pt-5">
            <SectionTitle as="h3" size="sm">{direct || !spaceName ? 'Work here' : `Work in #${spaceName}`}</SectionTitle>
            {/* A failed read shows none of what was read before: the reader may have lost the space since. */}
            {read === 'loading' && <LoadingState align="start" size="sm" label="Loading tasks…" />}
            {read === 'failed' && <ErrorState align="start" size="sm" title="Could not load its tasks" onRetry={() => { setRead('loading'); load() }} />}
            {read === 'done' && (assigned.length + reviews.length + finished.length === 0
                ? <p className="text-sm text-muted-foreground">No open tasks, and nothing finished in the last {AGENT_WORK_DAYS} days.</p>
                : <>
                    <Group title="Assigned" tasks={assigned}>{(task) => row(task)}</Group>
                    <Group title="Needs its review" tasks={reviews}>{(task) => row(task, true)}</Group>
                    <Group title="Recently finished" tasks={finished}>{(task) => row(task)}</Group>
                </>)}
            {/* Harbor lists a space's newest tasks up to a limit: past it these lists may be missing older ones, so say so. */}
            {read === 'done' && tasks.length >= spaces.TASK_LIST_MAX && <p className="text-sm text-muted-foreground">This space has many tasks, so older ones may be missing here.</p>}
        </section>
    )
}
