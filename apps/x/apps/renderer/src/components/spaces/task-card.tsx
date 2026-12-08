import { useEffect, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { CalendarClock, CircleCheck, CircleSlash, ExternalLink, Hourglass, Link2, ListTodo, OctagonAlert } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, Pressable, TextButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { MemberAvatar } from '@/components/spaces/atoms'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { useSpaceAccess } from '@/lib/spaces-access'
import { TASK_STATUS_LABEL, dueLabel, finishedStamp, noteTasks, readForCard, refsCover, takeTask, useTask, useTaskRefs, waitsOnLine } from '@/lib/spaces-tasks'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// A task as people read it (2026-12-01, "pods, org charts and tasks"; harbor
// spec §7 Tasks): what it is, who has it, where it stands, and what it waits
// on. The same parts are drawn in four places, a tile in the Columns view, a
// row in the List view and in My tasks, and the card on the message Harbor
// posts when a task is given to someone, so a task looks the same wherever it
// is met. The text Harbor wrote on that message is what agents and older
// clients read instead of the card.

type Task = spaces.Task

/** Where a task stands, as a dot and a word. */
/** A task's status as a chip; `md` in a dense row, and `plain` (the dot and the word, no frame) inside a picker. */
export function TaskStatusPill({ status, size = 'lg', plain = false, className }: { status: spaces.TaskStatus; size?: 'md' | 'lg'; plain?: boolean; className?: string }) {
    const dot = <span aria-hidden="true" className="space-task-dot" data-status={status} />
    if (plain) return <span data-task-status={status} className={cn('inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground', className)}>{dot}{TASK_STATUS_LABEL[status]}</span>
    return (
        <Badge variant="outline" size={size} pill data-task-status={status} className={className}>
            {dot}
            {TASK_STATUS_LABEL[status]}
        </Badge>
    )
}

/**
 * Who has the task: their face and name. The avatar is the roster's, so a
 * person is a photo or initials and an agent carries its kind in the
 * corner, exactly as in the stream. No one is "Unassigned".
 */
export function TaskAssignee({ memberId, className }: { memberId: string | undefined; className?: string }) {
    const names = useMemberNames()
    if (!memberId) return <span className={cn('truncate text-muted-foreground', className)}>Unassigned</span>
    const name = names.get(memberId) ?? memberId
    return (
        <span className={cn('inline-flex min-w-0 items-center gap-1.5', className)}>
            <MemberAvatar id={memberId} name={name} size="sm" />
            <span className="truncate">{name}</span>
        </span>
    )
}

/**
 * A task's description, or what came of it, where there is room for a few
 * lines only: the same Markdown the task view draws, so inline code and
 * links read as they do there, cut off after `lines` (2026-12-01; the card
 * first showed the source text, backticks and all).
 */
export function TaskExcerpt({ body, lines = 3, className }: { body: string; lines?: number; className?: string }) {
    return (
        <div data-task-excerpt className={cn(MESSAGE_PROSE, 'space-task-excerpt text-foreground/90', className)} style={{ '--task-excerpt-lines': lines } as CSSProperties}>
            <SpaceMarkdown body={body} />
        </div>
    )
}

/** Take: for a task no one has. Another member getting there first is said, not thrown. */
export function useTakeTask(orgId: string | undefined): { take: (task: Task) => Promise<void>; taking: string | null } {
    const names = useMemberNames()
    const [taking, setTaking] = useState<string | null>(null)
    const take = async (task: Task) => {
        if (!orgId || taking) return
        setTaking(task.id)
        try {
            const answer = await takeTask(orgId, task)
            if (!answer.taken) {
                const has = answer.task.assignee
                toast(`${has ? names.get(has) ?? has : 'Someone else'} already has this task`, 'info')
            }
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not take the task', 'error')
        } finally {
            setTaking(null)
        }
    }
    return { take, taking }
}

/** The lines under a title that say why a task is not moving: what it waits on, and why it is blocked. */
export function TaskHolds({ task, refs, className }: { task: Task; refs: readonly spaces.TaskRefInfo[]; className?: string }) {
    const waits = spaces.taskIsLive(task.status) ? waitsOnLine(task, refs) : null
    const blocked = task.status === 'blocked' ? task.blocked : undefined
    if (!waits && !blocked) return null
    return (
        <div className={cn('flex flex-col gap-1 text-sm leading-snug', className)}>
            {waits && (
                <p data-task-waits className="flex items-start gap-1.5 text-muted-foreground">
                    <Hourglass aria-hidden="true" className="mt-px size-3 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{waits}</span>
                </p>
            )}
            {blocked && (
                <p data-task-blocked className="flex items-start gap-1.5 text-foreground/90">
                    <OctagonAlert aria-hidden="true" className="mt-px size-3 shrink-0 text-[var(--stream-alert)]" /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">Blocked:</span> {blocked}</span>
                </p>
            )}
        </div>
    )
}

/** The due date and how many outputs it has, as quiet figures. */
export function TaskFigures({ task, className }: { task: Task; className?: string }) {
    const due = dueLabel(task)
    if (!due && task.outputs.length === 0) return null
    return (
        <span className={cn('inline-flex shrink-0 items-center gap-2.5 text-sm tabular-nums text-muted-foreground', className)}>
            {due && (
                <span data-task-due className={cn('inline-flex items-center gap-1', due.overdue && 'font-medium text-[var(--stream-alert)]')} title={due.overdue ? 'Past its due date' : undefined}>
                    <CalendarClock aria-hidden="true" className="size-3" />{due.text}
                </span>
            )}
            {task.outputs.length > 0 && (
                <span data-task-outputs className="inline-flex items-center gap-1" title={`${task.outputs.length} ${task.outputs.length === 1 ? 'output' : 'outputs'}`} aria-label={`${task.outputs.length} ${task.outputs.length === 1 ? 'output' : 'outputs'}`}>
                    <Link2 aria-hidden="true" className="size-3" />{task.outputs.length}
                </span>
            )}
        </span>
    )
}

/**
 * One task in a column. The title is the button that opens it, stretched
 * over the tile; Take sits above that, so a tile holds two actions without
 * one button inside another.
 */
export function TaskTile({ task, refs, onOpen, onTake, taking = false, drag }: {
    task: Task
    refs: readonly spaces.TaskRefInfo[]
    onOpen: () => void
    /** Present when the reader may take it. */
    onTake?: () => void
    taking?: boolean
    drag?: { onDragStart: (event: DragEvent<HTMLElement>) => void; onDragEnd: () => void }
}) {
    const over = !spaces.taskIsLive(task.status)
    return (
        <Card asChild size="sm" lifted>
            <article data-task={task.id} draggable={drag !== undefined} {...(drag ?? {})}
                className={cn('space-task-tile relative flex flex-col gap-2 text-sm transition-colors', drag && 'cursor-grab active:cursor-grabbing')}>
                {/* Exception (kit/button): the title stretched over the whole tile (after:inset-0); the tile draws hover and focus. */}
                <Pressable type="button" onClick={onOpen}
                    className={cn('space-task-open text-left text-sm font-medium leading-snug outline-none focus-visible:ring-0 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-lg', over && 'text-muted-foreground', task.status === 'cancelled' && 'line-through')}>
                    {task.title}
                </Pressable>
                <TaskHolds task={task} refs={refs} />
                {task.status === 'cancelled' && <span className="text-sm text-muted-foreground">Cancelled</span>}
                <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className="flex min-w-0 items-center gap-2">
                        <TaskAssignee memberId={task.assignee} className="text-sm" />
                        {onTake && !task.assignee && (
                            <Button type="button" variant="outline" size="xs" className="relative z-10" disabled={taking} onClick={onTake}>Take</Button>
                        )}
                    </span>
                    <TaskFigures task={task} />
                </div>
            </article>
        </Card>
    )
}

/** One task as a row: the List view's, and My tasks'. `lead` is what the row says before the title (My tasks: "To review"). */
export function TaskRow({ task, refs, onOpen, onTake, taking = false, lead }: {
    task: Task
    refs: readonly spaces.TaskRefInfo[]
    onOpen: () => void
    onTake?: () => void
    taking?: boolean
    lead?: ReactNode
}) {
    const over = !spaces.taskIsLive(task.status)
    return (
        <li data-task={task.id} className="space-task-tile relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2.5 text-sm last:border-b-0 hover:bg-accent/40 sm:grid-cols-[minmax(0,1fr)_8.5rem_11rem_8.5rem]">
            <div className="min-w-0">
                {/* `lead` sits with the title (2026-12-01, the UI pass): beside the status pill the two were wider than their column, and "To review" broke onto two lines. */}
                <div className="flex min-w-0 items-center gap-2">
                    {lead}
                    {/* Exception (kit/button): the title stretched over the whole row (after:inset-0); the row draws hover and focus. */}
                    <Pressable type="button" onClick={onOpen}
                        className={cn('space-task-open block min-w-0 truncate text-left text-base font-medium outline-none focus-visible:ring-0 after:absolute after:inset-0', over && 'text-muted-foreground', task.status === 'cancelled' && 'line-through')}>
                        {task.title}
                    </Pressable>
                </div>
                <TaskHolds task={task} refs={refs} className="mt-1" />
            </div>
            <span className="flex items-center gap-1.5 justify-self-start"><TaskStatusPill status={task.status} /></span>
            <span className="col-span-1 flex min-w-0 items-center gap-2">
                <TaskAssignee memberId={task.assignee} />
                {onTake && !task.assignee && (
                    <Button type="button" variant="outline" size="xs" className="relative z-10" disabled={taking} onClick={onTake}>Take</Button>
                )}
            </span>
            <TaskFigures task={task} className="min-w-16 justify-self-end" />
        </li>
    )
}

/** "Today", "Yesterday", or the date: the day a finished task's entry sits under in the Done view. */
export function finishedDay(iso: string, now = new Date()): string {
    const at = new Date(iso)
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000)
    if (days === 0) return 'Today'
    if (days === 1) return 'Yesterday'
    return at.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/**
 * One finished task in the Done view (2026-12-01): what it was, what came
 * of it, the links it produced, who had it and when it finished. The
 * answer to "what got done here" without opening each task. "When" and
 * "who" are what Harbor recorded as the task reached its end (`finishedAt`,
 * `finishedBy`), so a later edit does not move it or rename who finished it.
 */
export function TaskDoneEntry({ task, onOpen }: { task: Task; onOpen: () => void }) {
    const names = useMemberNames()
    const cancelled = task.status === 'cancelled'
    const at = new Date(finishedStamp(task))
    const finisher = task.finishedBy ?? task.updatedBy
    return (
        <li data-task={task.id} className="flex gap-3 border-b border-border px-3.5 py-3 text-sm last:border-b-0">
            {cancelled
                ? <CircleSlash aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                : <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-success" />}
            <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 text-base font-medium [overflow-wrap:anywhere]"><TextButton type="button" variant={cancelled ? 'muted' : 'inherit'} onClick={onOpen} className={cn(cancelled && 'line-through')}>{task.title}</TextButton></span>
                    <time dateTime={finishedStamp(task)} title={at.toLocaleString()} className="shrink-0 text-sm tabular-nums text-muted-foreground">
                        {cancelled ? 'Cancelled' : 'Finished'} {at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                    </time>
                </div>
                {task.result
                    ? <TaskExcerpt body={task.result} lines={4} className="mt-1" />
                    : <p className="mt-1 text-muted-foreground">{cancelled ? 'Cancelled, with nothing to show for it.' : 'No result was written.'}</p>}
                {task.outputs.length > 0 && (
                    <ul aria-label="Outputs" className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                        {task.outputs.map((o, i) => (
                            <li key={`${o.url}/${i}`} className="flex min-w-0 items-center gap-1.5">
                                <ExternalLink aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                                <a href={o.url} target="_blank" rel="noreferrer" title={o.url} className="min-w-0 truncate font-medium text-[var(--stream-link)] hover:underline">{o.title}</a>
                            </li>
                        ))}
                    </ul>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                    <TaskAssignee memberId={task.assignee} className="text-foreground" />
                    {task.reviewer && !cancelled && <span>Approved by {names.get(task.reviewer) ?? task.reviewer}</span>}
                    {finisher && (cancelled || !task.reviewer) && <span>{cancelled ? 'Cancelled' : 'Marked done'} by {names.get(finisher.memberId) ?? finisher.memberId}</span>}
                </div>
            </div>
        </li>
    )
}

/** The card on the message Harbor posted for a task. It replaces the body, which is the card's text for agents and older clients. */
export function TaskCard({ task: posted }: { task: Task }) {
    const refs = useSpaceRefs()
    const nav = useSpaceNav()
    const names = useMemberNames()
    const { writable } = useSpaceAccess()
    // The task as it stands: a card posted last week shows today's status and assignee.
    const task = useTask(refs?.orgId, posted)
    const known = useTaskRefs(refs?.orgId)
    // A card knows only its own task: what it waits on is said once a read has covered the tasks it names, and asked for here.
    const covered = refsCover(task, known)
    const orgId = refs?.orgId
    useEffect(() => {
        if (orgId && !covered) void readForCard(orgId, { id: task.id, spaceId: task.spaceId })
    }, [orgId, covered, task.id, task.spaceId])
    const { take, taking } = useTakeTask(refs?.orgId)
    const over = !spaces.taskIsLive(task.status)
    const open = nav?.onOpenTask
    return (
        <Card variant="soft" size="sm" data-task-card={task.id} className="mt-1 w-full max-w-md">
            <div className="flex items-start justify-between gap-3">
                <div className={cn('min-w-0 text-base font-semibold leading-snug [overflow-wrap:anywhere]', over && 'text-muted-foreground', task.status === 'cancelled' && 'line-through')}>{task.title}</div>
                <TaskStatusPill status={task.status} />
            </div>
            {task.description && spaces.taskIsLive(task.status) && <TaskExcerpt body={task.description} className="mt-1.5" />}
            {task.status === 'done' && task.result && <TaskExcerpt body={task.result} className="mt-1.5" />}
            <TaskHolds task={covered ? task : { ...task, waitsOn: [] }} refs={known} className="mt-2" />
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
                <TaskAssignee memberId={task.assignee} />
                {writable && !task.assignee && spaces.taskIsLive(task.status) && (
                    <Button type="button" variant="outline" size="xs" disabled={taking === task.id} onClick={() => void take(task)}>Take</Button>
                )}
                {task.reviewer && <span className="truncate text-sm text-muted-foreground">Reviewer: {names.get(task.reviewer) ?? task.reviewer}</span>}
                <TaskFigures task={task} />
            </div>
            {open && (
                <TextButton type="button" variant="stream" onClick={() => {
                    // The task view draws this task at once: it has to know it before it has asked for it.
                    if (refs?.orgId) noteTasks(refs.orgId, [task])
                    open(task.id)
                }}
                    className="mt-2.5 inline-flex min-h-7 items-center gap-1.5 text-sm font-medium">
                    <ListTodo aria-hidden="true" className="size-3.5" />Open task
                </TextButton>
            )}
        </Card>
    )
}
