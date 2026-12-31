import { useEffect, useId, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { ArrowUpRight, CalendarClock, Hourglass, Link2, ListTodo, OctagonAlert } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, IconButton, Pressable, TextButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Reveal } from '@/components/kit/reveal'
import { ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { MemberAvatar } from '@/components/spaces/atoms'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { useSpaceAccess } from '@/lib/spaces-access'
import { TASK_STATUSES, getTaskStatusLabel, dueLabel, finishedStamp, noteTasks, readForCard, refsCover, takeTask, taskWhy, todayDate, useTask, useTaskRefs, waitsOnLine } from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { getIntlLocale, t, useI18n } from '@/i18n'

// A task as people read it (2026-12-01, "pods, org charts and tasks"; harbor
// spec §7 Tasks): what it is, who has it, where it stands, and what it waits
// on. The same parts are drawn in four places, a tile on the Board, a
// row in the List view and in My tasks, and the card on the message Harbor
// posts when a task is given to someone, so a task looks the same wherever it
// is met. The text Harbor wrote on that message is what agents and older
// clients read instead of the card.

type Task = spaces.Task

/**
 * Where a task stands, as a glyph (2026-12-13, the calmer Tasks tab): one shape
 * per status, a dashed ring open, a half disc in progress, a slashed ring
 * blocked, three quarters in review, a filled check done and a filled cross
 * cancelled, so a status reads without its colour. The colour, the stream's
 * own, only confirms it. Decorative: the word beside it, or a label, says it.
 */
export function TaskStatusGlyph({ status, className }: { status: spaces.TaskStatus; className?: string }) {
    const cut = useId()
    const filled = status === 'done' || status === 'cancelled'
    return (
        <svg aria-hidden="true" viewBox="0 0 24 24" data-status={status} className={cn('space-task-glyph size-3.5 shrink-0', className)}
            fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
            {filled ? <>
                {/* The mark is cut out of the disc, so it shows the surface under it, whatever that is. */}
                <mask id={cut}>
                    <rect width="24" height="24" fill="white" />
                    <path d={status === 'done' ? 'M8.3 12.2l2.5 2.5 4.9-4.9' : 'M9.3 9.3l5.4 5.4M14.7 9.3l-5.4 5.4'} stroke="black" strokeWidth={2.2} />
                </mask>
                <circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" mask={`url(#${cut})`} />
            </> : <>
                <circle cx="12" cy="12" r="8.5" {...(status === 'open' ? { strokeDasharray: '2.8 2.8' } : {})} />
                {status === 'in_progress' && <path d="M12 7.5a4.5 4.5 0 0 1 0 9z" fill="currentColor" stroke="none" />}
                {status === 'in_review' && <path d="M12 7.5a4.5 4.5 0 1 1-4.5 4.5H12z" fill="currentColor" stroke="none" />}
                {status === 'blocked' && <path d="M6.5 17.5l11-11" />}
            </>}
        </svg>
    )
}

/** A task's status as a chip; `md` in a dense row, and `plain` (the glyph and the word, no frame) inside a picker. */
export function TaskStatusPill({ status, size = 'lg', plain = false, className }: { status: spaces.TaskStatus; size?: 'md' | 'lg'; plain?: boolean; className?: string }) {
    const glyph = <TaskStatusGlyph status={status} className={size === 'md' || plain ? 'size-3' : undefined} />
    if (plain) return <span data-task-status={status} className={cn('inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground', className)}>{glyph}{getTaskStatusLabel(status)}</span>
    return (
        <Badge variant="outline" size={size} pill data-task-status={status} className={className}>
            {glyph}
            {getTaskStatusLabel(status)}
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
    const { t: tr } = useI18n()
    if (!memberId) return <span className={cn('truncate text-muted-foreground', className)}>{tr('tasks.unassigned')}</span>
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
        <div data-task-excerpt className={cn(MESSAGE_PROSE, 'space-task-excerpt text-foreground', className)} style={{ '--task-excerpt-lines': lines } as CSSProperties}>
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
                toast(`${has ? names.get(has) ?? has : 'Someone else'} already has this task`)
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('tasks.takeFailed'))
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
                <p data-task-blocked className="flex items-start gap-1.5 text-foreground">
                    <OctagonAlert aria-hidden="true" className="mt-px size-3 shrink-0 text-destructive" /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{t('tasks.blockedPrefix')}</span> {blocked}</span>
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
                <span data-task-due className={cn('inline-flex items-center gap-1', due.overdue && 'font-medium text-destructive')} title={due.overdue ? t('tasks.pastDue') : undefined}>
                    <CalendarClock aria-hidden="true" className="size-3" />{due.text}
                </span>
            )}
            {task.outputs.length > 0 && (
                <span data-task-outputs className="inline-flex items-center gap-1" title={task.outputs.length === 1 ? t('tasks.outputOne', { count: task.outputs.length }) : t('tasks.outputsCount', { count: task.outputs.length })} aria-label={task.outputs.length === 1 ? t('tasks.outputOne', { count: task.outputs.length }) : t('tasks.outputsCount', { count: task.outputs.length })}>
                    <Link2 aria-hidden="true" className="size-3" />{task.outputs.length}
                </span>
            )}
        </span>
    )
}

// The Tasks tab, calmer (2026-12-13, the prototype merged in #1668): one ink,
// hairlines and room; colour only on the status glyph and on a late date. A
// tile, a row and a done entry each say the title, one quiet line on why the
// task is not moving when it is not, the face of who has it and when it is
// due, and nothing else; the rest is a click away, in the task sheet.

/**
 * A due date as a tile says it: Today, Tomorrow, Yesterday, "3 days ago", or
 * the date; red once it has passed. Only on a task still to be done: a finished
 * task's due date is history, and the sheet keeps it.
 */
export function TaskDue({ task, today = todayDate(), className }: { task: Pick<Task, 'due' | 'status'>; today?: string; className?: string }) {
    if (!task.due || !spaces.taskIsLive(task.status)) return null
    const days = Math.round((Date.parse(`${task.due}T12:00:00`) - Date.parse(`${today}T12:00:00`)) / 86_400_000)
    const loc = getIntlLocale()
    const text = days === 0 ? t('time.today') : days === 1 ? t('time.tomorrow') : days === -1 ? t('time.yesterday') : days < 0 ? t('tasks.daysAgo', { count: -days })
        : new Date(`${task.due}T12:00:00`).toLocaleDateString(loc, { month: 'short', day: 'numeric', ...(task.due.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) })
    return (
        <span data-task-due className={cn('shrink-0 tabular-nums', days < 0 && 'text-destructive', className)}
            title={days < 0 ? t('tasks.pastDue') : t('time.dueDate', { date: new Date(`${task.due}T12:00:00`).toLocaleDateString(loc, { weekday: 'long', month: 'long', day: 'numeric' }) })}>
            {text}
        </span>
    )
}

/** Who has the task, as a face alone: the name is its tooltip and what a screen reader says. No one is an empty ring. */
export function TaskFace({ memberId }: { memberId: string | undefined }) {
    const names = useMemberNames()
    if (!memberId) return <span data-task-face="none" title={t('tasks.unassigned')} className="space-task-face-none"><span className="sr-only">{t('tasks.unassigned')}</span></span>
    const name = names.get(memberId) ?? memberId
    return (
        <span data-task-face={memberId} title={name} className="inline-flex shrink-0">
            <MemberAvatar id={memberId} name={name} size="sm" />
            <span className="sr-only">{name}</span>
        </span>
    )
}

/** The status menu a glyph opens where the reader may change it: the six statuses, each a glyph and a word. */
export function TaskStatusMenu({ status, onChange }: { status: spaces.TaskStatus; onChange: (status: spaces.TaskStatus) => void }) {
    const { t: tr } = useI18n()
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <IconButton size="sm" label={tr('tasks.statusLabel', { status: getTaskStatusLabel(status) })} tooltip={tr('tasks.changeStatus')} className="relative z-10"><TaskStatusGlyph status={status} /></IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-44">
                {TASK_STATUSES.map((s) => (
                    <DropdownMenuItem key={s} disabled={s === status} onSelect={() => onChange(s)}>
                        <TaskStatusGlyph status={s} />{getTaskStatusLabel(s)}
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/**
 * One task in a column: a 1px card, the title, the why line when there is one,
 * then the face and the due date. The title is the button that opens it,
 * stretched over the tile; Take sits above that, shown on hover, so a tile
 * holds two actions without one button inside another.
 */
export function TaskTile({ task, refs, onOpen, onTake, taking = false, selected = false, drag, where }: {
    task: Task
    refs: readonly spaces.TaskRefInfo[]
    onOpen: () => void
    /** Present when the reader may take it. */
    onTake?: () => void
    taking?: boolean
    /** The task open in the sheet beside the board. */
    selected?: boolean
    drag?: { onDragStart: (event: DragEvent<HTMLElement>) => void; onDragEnd: () => void }
    /** The space it is in, on a board of several spaces' tasks (2026-12-20): "#launch". */
    where?: ReactNode
}) {
    const over = !spaces.taskIsLive(task.status)
    const why = taskWhy(task, refs)
    return (
        <Card asChild size="none">
            <article data-task={task.id} data-selected={selected || undefined} draggable={drag !== undefined} data-reveal-host="" {...(drag ?? {})}
                className={cn('space-task-tile relative flex flex-col', drag && 'cursor-grab active:cursor-grabbing')}>
                {/* Exception (kit/button): the title stretched over the whole tile (after:inset-0); the tile draws hover and focus. */}
                <Pressable type="button" onClick={onOpen}
                    className={cn('space-task-open text-left text-sm font-medium leading-snug outline-none focus-visible:ring-0 [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-lg', over && 'text-muted-foreground', task.status === 'cancelled' && 'line-through')}>
                    {task.title}
                </Pressable>
                {why && <p data-task-why className="mt-1 line-clamp-2 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{why}</p>}
                <div className="mt-3 flex min-h-5 items-center gap-2.5 text-xs text-muted-foreground">
                    <TaskFace memberId={task.assignee} />
                    {onTake && !task.assignee && spaces.taskIsLive(task.status) && (
                        <Reveal asChild>
                            <Button type="button" variant="ghost" size="xs" className="relative z-10" disabled={taking} onClick={onTake}>{t('tasks.take')}</Button>
                        </Reveal>
                    )}
                    {where && <span data-task-where className="min-w-0 truncate">{where}</span>}
                    <span className="flex-1" />
                    <TaskDue task={task} />
                </div>
            </article>
        </Card>
    )
}

/**
 * One task as a row: the List view's, and My tasks'. The glyph (a menu where
 * the reader may change the status), the title with its why line, Take and the
 * due date, and the face at the end. `lead` is what the row says before the
 * title (My tasks: "To review").
 */
export function TaskRow({ task, refs, onOpen, onTake, onStatus, taking = false, selected = false, lead, where }: {
    task: Task
    refs: readonly spaces.TaskRefInfo[]
    onOpen: () => void
    onTake?: () => void
    /** Present when the reader may change the status from the row. */
    onStatus?: (status: spaces.TaskStatus) => void
    taking?: boolean
    selected?: boolean
    lead?: ReactNode
    /** The space it is in, on a list of several spaces' tasks (2026-12-20). */
    where?: ReactNode
}) {
    const over = !spaces.taskIsLive(task.status)
    const why = taskWhy(task, refs)
    return (
        // A kit row (2026-12-10, "pages look the same"): its title is the target,
        // stretched over the row, and the row draws the hover and the focus ring.
        <ListRow data-task={task.id} selected={selected} className="space-task-row grid grid-cols-[1.75rem_minmax(0,1fr)_auto_1.25rem] gap-x-3 text-sm">
            {onStatus
                ? <TaskStatusMenu status={task.status} onChange={onStatus} />
                : <span className="grid size-7 place-items-center"><TaskStatusGlyph status={task.status} /><span className="sr-only">{getTaskStatusLabel(task.status)}</span></span>}
            <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                    {lead}
                    <ListRowTarget onClick={onOpen}
                        className={cn('block truncate font-medium', over ? 'text-muted-foreground' : 'text-ink-secondary group-hover/row:text-foreground', task.status === 'cancelled' && 'line-through')}>
                        {task.title}
                    </ListRowTarget>
                    {where && <span data-task-where className="shrink-0 text-xs text-muted-foreground">{where}</span>}
                </div>
                {why && <p data-task-why className="truncate text-xs text-muted-foreground">{why}</p>}
            </div>
            <span className="flex items-center gap-4 text-xs text-muted-foreground">
                {onTake && !task.assignee && spaces.taskIsLive(task.status) && (
                    <ListRowActions reveal><Button type="button" variant="ghost" size="xs" disabled={taking} onClick={onTake}>{t('tasks.take')}</Button></ListRowActions>
                )}
                <TaskDue task={task} />
            </span>
            <TaskFace memberId={task.assignee} />
        </ListRow>
    )
}

/** "Today", "Yesterday", or the date: the day a finished task's entry sits under in the Done view. */
export function finishedDay(iso: string, now = new Date()): string {
    const at = new Date(iso)
    const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000)
    if (days === 0) return t('time.today')
    if (days === 1) return t('time.yesterday')
    return at.toLocaleDateString(getIntlLocale(), { weekday: 'long', month: 'long', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/**
 * One finished task in the Done view (2026-12-01; read as the List reads since
 * 2026-12-13): the glyph, what it was and what came of it, the links it
 * produced as chips, who had it, and when it finished. Who approved it, or
 * marked it done or cancelled it, is the tooltip on who had it. "When" and
 * "who" are what Harbor recorded as the task reached its end (`finishedAt`,
 * `finishedBy`), so a later edit does not move it or rename who finished it.
 * Under 768px of list the chips and the face go under the title.
 */
export function TaskDoneEntry({ task, onOpen, where }: { task: Task; onOpen: () => void; where?: ReactNode }) {
    const names = useMemberNames()
    const cancelled = task.status === 'cancelled'
    const at = new Date(finishedStamp(task))
    const finisher = task.finishedBy ?? task.updatedBy
    const closedBy = task.reviewer && !cancelled
        ? t('tasks.approvedBy', { name: names.get(task.reviewer) ?? task.reviewer })
        : finisher ? (cancelled ? t('tasks.cancelledBy', { name: names.get(finisher.memberId) ?? finisher.memberId }) : t('tasks.markedDoneBy', { name: names.get(finisher.memberId) ?? finisher.memberId })) : undefined
    return (
        // A kit row (2026-12-10): the whole entry opens the task, where only its title did; the links in it stay links.
        <ListRow size="lg" data-task={task.id}
            className="space-task-row grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-5 gap-y-2 text-sm @3xl:grid-cols-[1rem_minmax(0,1fr)_minmax(0,16rem)_9rem_4rem]">
            <span className="mt-0.5"><TaskStatusGlyph status={task.status} /></span>
            <div className="min-w-0">
                <ListRowTarget onClick={onOpen} className={cn('font-medium [overflow-wrap:anywhere]', cancelled ? 'text-muted-foreground line-through' : 'text-ink-secondary group-hover/row:text-foreground')}>{task.title}</ListRowTarget>
                {where && <span data-task-where className="ml-2 text-xs text-muted-foreground">{where}</span>}
                {task.result
                    ? <TaskExcerpt body={task.result} lines={2} className="mt-0.5 text-muted-foreground" />
                    : cancelled && <p className="mt-0.5 text-muted-foreground">{t('tasks.statusCancelled')}</p>}
            </div>
            <time dateTime={finishedStamp(task)} title={cancelled ? t('tasks.cancelledAt', { time: at.toLocaleString(getIntlLocale()) }) : t('tasks.finishedAt', { time: at.toLocaleString(getIntlLocale()) })}
                className="col-start-3 row-start-1 pt-px text-right text-xs tabular-nums text-muted-foreground @3xl:col-start-5">
                {at.toLocaleTimeString(getIntlLocale(), { hour: 'numeric', minute: '2-digit' })}
            </time>
            {task.outputs.length > 0 && (
                <ul aria-label={t('tasks.outputs')} className="col-start-2 flex min-w-0 flex-wrap gap-1.5 @3xl:col-start-3 @3xl:row-start-1">
                    {task.outputs.map((o, i) => (
                        <li key={`${o.url}/${i}`} className="min-w-0 max-w-full">
                            <a href={o.url} target="_blank" rel="noreferrer" title={o.url} className="space-task-output">
                                <ArrowUpRight aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" /><span className="truncate">{o.title}</span>
                            </a>
                        </li>
                    ))}
                </ul>
            )}
            <span className="col-start-2 flex min-w-0 items-center gap-2 text-ink-secondary @3xl:col-start-4 @3xl:row-start-1" title={closedBy}>
                <TaskFace memberId={task.assignee} />
                {task.assignee && <span aria-hidden="true" className="truncate">{names.get(task.assignee) ?? task.assignee}</span>}
                {closedBy && <span className="sr-only">{closedBy}</span>}
            </span>
        </ListRow>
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
                    <Button type="button" variant="outline" size="xs" disabled={taking === task.id} onClick={() => void take(task)}>{t('tasks.take')}</Button>
                )}
                {task.reviewer && <span className="truncate text-sm text-muted-foreground">{t('tasks.reviewerPrefix', { name: names.get(task.reviewer) ?? task.reviewer })}</span>}
                <TaskFigures task={task} />
            </div>
            {open && (
                <TextButton type="button" variant="link" onClick={() => {
                    // The task view draws this task at once: it has to know it before it has asked for it.
                    if (refs?.orgId) noteTasks(refs.orgId, [task])
                    open(task.id)
                }}
                    className="mt-2.5 inline-flex min-h-7 items-center gap-1.5 text-sm font-medium">
                    <ListTodo aria-hidden="true" className="size-3.5" />{t('tasks.openTask')}
                </TextButton>
            )}
        </Card>
    )
}
