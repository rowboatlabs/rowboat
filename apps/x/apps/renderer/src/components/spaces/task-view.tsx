import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Briefcase, ExternalLink, MoreHorizontal, Pencil, Plus, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Input } from '@/components/kit/input'
import { EmptyState, ErrorState, LoadingState, PaneHeader, SectionTitle, Spinner } from '@/components/kit/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Textarea } from '@/components/kit/textarea'
import { Composer } from '@/components/spaces/composer'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { nameIn, reopenChange, useTaskMoves } from '@/components/spaces/task-actions'
import { TaskHolds, TaskStatusGlyph, TaskStatusPill, useTakeTask } from '@/components/spaces/task-card'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { MemberPicker, TaskRefPicker } from '@/components/spaces/task-pickers'
import { useSpaceLive } from '@/hooks/use-spaces'
import { useChart } from '@/lib/spaces-chart'
import { invokeSpace } from '@/lib/spaces-invoke'
import {
    TASK_STATUSES, getTaskStatusLabel, createTask, loadTask, noteTasks, taskActions, taskRefKey, useKnownTask, useTaskRefs,
    type TaskChange, type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { Reveal } from '@/components/kit/reveal'
import { getIntlLocale, useI18n } from '@/i18n'

// One task, opened from its card (2026-12-01, "pods, org charts and tasks";
// harbor spec §7 Tasks): what is wanted, who has it, who checks it, what it
// is part of and waits on, what it produced, and what came of it, with the
// task's one thread under it. Any member changes any field, as Harbor
// allows; the actions are the moves Harbor has rules for, and each is shown
// only to a member it will accept from. When Harbor refuses anyway (two
// members acting at once), what it said is shown as it came back.

type Task = spaces.Task

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
    return (
        <section aria-label={title} className="mt-6">
            <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
                <SectionTitle as="h3" size="label">{title}</SectionTitle>
                {action}
            </div>
            {children}
        </section>
    )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="pt-1.5 text-sm text-muted-foreground">{label}</dt>
            <dd className="min-w-0">{children}</dd>
        </>
    )
}

const day = (iso: string): string => new Date(iso).toLocaleDateString(getIntlLocale(), { month: 'short', day: 'numeric', year: 'numeric' })

export function TaskView({ orgId, space, spaceLabel, members, selfMemberId, selfIsAdmin = false, writable, taskId, tasks, placement = 'page', threadFills = true, onBack, onOpenTask, renderThread }: {
    orgId: string
    space: spaces.Space
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    selfIsAdmin?: boolean
    writable: boolean
    taskId: string
    /** The space's tasks, for the pickers. */
    tasks: readonly Task[]
    /** `page` fills the pane, with Tasks as the way back; `sheet` sits beside the board (2026-12-13), with a close button. */
    placement?: 'page' | 'sheet'
    /** False where `renderThread` draws a link to the thread and not the thread (the Activity page's sheet, 2026-12-20): the task keeps the room. */
    threadFills?: boolean
    /** Back to all the tasks: the way back from a page, the close of a sheet. */
    onBack: () => void
    /** Opens a task this one names, in this space or another. */
    onOpenTask: (ref: spaces.TaskRef) => void
    /** The task's thread, drawn by the pane. Replies in it are addressed to the task. */
    renderThread: (rootMessageId: string, taskId: string) => ReactNode
}) {
    const task = useKnownTask(orgId, space.id, taskId)
    const refs = useTaskRefs(orgId)
    const { t } = useI18n()
    const [children, setChildren] = useState<spaces.TaskRefInfo[]>([])
    const [missing, setMissing] = useState<string | null>(null)
    const [refused, setRefused] = useState<string | null>(null)
    const [title, setTitle] = useState<string | null>(null)
    const [describing, setDescribing] = useState<string | null>(null)
    const [output, setOutput] = useState<{ title: string; url: string } | null>(null)
    const [addingPart, setAddingPart] = useState(false)
    const [saving, setSaving] = useState(false)
    const moves = useTaskMoves({ orgId, members, selfMemberId, onRefused: setRefused })
    const { take, taking } = useTakeTask(orgId)

    // --- reading -----------------------------------------------------------------
    const load = useCallback(() => {
        loadTask(orgId, space.id, taskId).then(
            (read) => { setChildren(read.children); setMissing(null) },
            (err: unknown) => setMissing(err instanceof Error ? err.message : t('tasks.loadOneFailed')),
        )
    }, [orgId, space.id, taskId])
    useEffect(load, [load])
    // The tasks that are part of this one are known only from its own read: ask again when one of them changes, or a task newly names this one.
    const parts = useRef(children)
    parts.current = children
    useSpaceLive(orgId, space.id, (frame) => {
        if (frame.kind === 'subscribed') return load()
        if (frame.kind !== 'event' || frame.event.type !== 'task') return
        const changed = frame.event.task
        if (changed.parent?.taskId === taskId || parts.current.some((c) => c.taskId === changed.id)) load()
    })

    // The position this task follows (2026-12-01, pods): looked up on the org chart, which is read once and kept.
    const { chart } = useChart(orgId, false)

    if (!task) {
        const back = <Button variant="outline" size="sm" onClick={onBack}>{placement === 'sheet' ? t('common.close') : <><ArrowLeft className="size-3.5" />{t('tasks.allTasks')}</>}</Button>
        return (
            // The kit's states, in the middle of the pane (2026-12-10, "pages look the same").
            <div className="flex min-h-0 flex-1 flex-col justify-center">
                {missing === 'no such task'
                    ? <ErrorState align="center" title={t('tasks.missingTitle')} action={back} />
                    : missing
                        ? <ErrorState align="center" title={t('tasks.couldNotOpen')} action={back}>{missing}</ErrorState>
                        : <><LoadingState align="center" /><div className="flex justify-center">{back}</div></>}
            </div>
        )
    }

    const can = taskActions(task, selfMemberId)
    const heldAs = task.position ? chart.positions.find((p) => p.id === task.position) : undefined
    // Once named, the reviewer is changed only by the reviewer, the member who opened the task, or an admin (CONTRACT.md Tasks, The reviewer).
    const maySetReviewer = task.reviewer === undefined || task.reviewer === selfMemberId || task.createdBy.memberId === selfMemberId || selfIsAdmin
    const live = spaces.taskIsLive(task.status)

    /** One change, with Harbor's refusal shown above the fields when it has one. */
    const write = async (change: TaskChange): Promise<boolean> => {
        setSaving(true)
        setRefused(null)
        const ok = await moves.write(task, change)
        setSaving(false)
        return ok
    }

    const saveTitle = () => {
        const next = title?.trim()
        setTitle(null)
        if (next && next !== task.title) void write({ title: next })
    }
    const saveDescription = async () => {
        const next = (describing ?? '').trim()
        if (next === (task.description ?? '')) return setDescribing(null)
        if (await write({ description: next || null })) setDescribing(null)
    }
    const addOutput = async () => {
        if (!output) return
        const [name, url] = [output.title.trim(), output.url.trim()]
        if (!/^https?:\/\//.test(url)) return setRefused('An output is a link: it starts with http:// or https://')
        if (await write({ outputs: [...task.outputs, { title: name || url, url }] })) setOutput(null)
    }
    const createPart = async (draft: TaskDraft) => {
        const written = await createTask(orgId, space.id, draft)
        toast.success(written.message ? t('tasks.createdPosted', { place: spaceLabel }) : t('tasks.created'))
        load()
    }
    /** The first message about a task with no thread: addressed to the task, so Harbor starts its thread with the card. */
    const postFirst = async (body: string) => {
        try {
            const { message } = await invokeSpace('spaces:postMessage', { orgId, spaceId: space.id, taskId: task.id, body })
            // The `task` event brings the thread too; this draws it without waiting.
            if (message.threadRoot) noteTasks(orgId, [{ ...task, threadRoot: message.threadRoot }])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('tasks.postMessageFailed'))
            throw err
        }
    }

    const others = tasks.filter((t) => t.id !== task.id)

    return (
        <div data-task-view={task.id} className="@container flex min-h-0 flex-1 flex-col">
            <PaneHeader size="split" className="gap-2">
                {placement === 'page' && <Button variant="ghost" size="xs" onClick={onBack} aria-label={t('tasks.allTasks')}><ArrowLeft className="size-3.5" />{t('tabs.tasks')}</Button>}
                <span className="text-sm text-muted-foreground">{placement === 'sheet' ? t('tasks.taskInPlace', { place: spaceLabel }) : t('tasks.inPlace', { place: spaceLabel })}</span>
                {saving && <Spinner size="sm" label={t('tasks.savingLabel')} className="text-muted-foreground" />}
                {placement === 'sheet' && <IconButton label={t('common.close')} tooltip={t('tasks.closeEsc')} className="ml-auto" onClick={onBack}><X /></IconButton>}
            </PaneHeader>

            {/* The task beside its thread from 940px of pane (2026-12-01, the UI pass; it was 1100px): a 1280px window leaves the pane
                1000px, and stacked there the task had under half the height, so its description and outputs were below a fold with a
                thread taking the rest. Stacked, on a narrower pane still, the task now has the larger share. */}
            <div className="flex min-h-0 flex-1 flex-col @[940px]:flex-row">
                <div className={cn('min-h-0 overflow-y-auto @[940px]:max-h-none @[940px]:flex-1', task.threadRoot ? 'max-h-[55%] shrink-0 @[940px]:shrink' : 'flex-1')}>
                    <div className="mx-auto w-full max-w-3xl px-6 py-5">
                        {writable ? (
                            <Input variant="inline" size="lg" aria-label={t('tasks.titleLabel')} value={title ?? task.title} maxLength={200}
                                onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTitle(null); e.currentTarget.blur() } }}
                                className={cn('-mx-3 w-[calc(100%+1.5rem)] text-2xl font-semibold leading-tight tracking-tight', task.status === 'cancelled' && 'line-through', !live && 'text-muted-foreground')} />
                        ) : <SectionTitle size="lg" tone={live ? 'default' : 'muted'} className="[overflow-wrap:anywhere]">{task.title}</SectionTitle>}

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            {writable ? (
                                <Select value={task.status} onValueChange={(status) => moves.moveTo(task, status as spaces.TaskStatus)}>
                                    <SelectTrigger aria-label={t('tasks.statusAria')} size="md" className="w-auto">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {TASK_STATUSES.map((status) => (
                                            <SelectItem key={status} value={status}>
                                                <span className="inline-flex items-center gap-2"><TaskStatusGlyph status={status} />{getTaskStatusLabel(status)}</span>
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            ) : <TaskStatusPill status={task.status} />}
                            {writable && (() => {
                                // At most two moves as buttons (2026-12-13, the calmer Tasks tab): the next ones, in this order;
                                // the rest, and Cancel, wait behind ⋯. Which a member sees is still Harbor's rules (taskActions).
                                type Move = { label: string; primary?: boolean; run: () => void; busy?: boolean }
                                const all = ([
                                    can.take && { label: t('tasks.take'), primary: true, run: () => void take(task), busy: taking === task.id },
                                    can.approve && { label: t('tasks.approve'), primary: true, run: () => moves.ask('done', task) },
                                    can.sendBack && { label: t('tasks.sendBack'), run: () => moves.ask('send_back', task) },
                                    // With a reviewer named, review is the way to done; without one, done is.
                                    ...(task.reviewer
                                        ? [can.sendForReview && { label: t('tasks.sendForReview'), run: () => moves.ask('review', task) }, can.markDone && { label: t('tasks.markDone'), run: () => moves.ask('done', task) }]
                                        : [can.markDone && { label: t('tasks.markDone'), run: () => moves.ask('done', task) }, can.sendForReview && { label: t('tasks.sendForReview'), run: () => moves.ask('review', task) }]),
                                    can.reopen && { label: t('tasks.reopen'), run: () => void write(reopenChange(task)) },
                                    can.handOn && { label: t('tasks.handOn'), run: () => moves.ask('hand_on', task) },
                                    can.block && { label: t('tasks.markBlocked'), run: () => moves.ask('block', task) },
                                ] as Array<Move | false>).filter((m): m is Move => m !== false)
                                const [shown, rest] = [all.slice(0, 2), all.slice(2)]
                                return <>
                                    {shown.map((m) => <Button key={m.label} size="sm" variant={m.primary ? 'default' : 'outline'} disabled={m.busy} onClick={m.run}>{m.label}</Button>)}
                                    {(rest.length > 0 || can.cancel) && (
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <IconButton size="lg" label={t('tasks.moreTaskActions')}><MoreHorizontal /></IconButton>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="start">
                                                {rest.map((m) => <DropdownMenuItem key={m.label} onSelect={m.run}>{m.label}{m.label === t('tasks.handOn') || m.label === t('tasks.markBlocked') ? '…' : ''}</DropdownMenuItem>)}
                                                {can.cancel && <DropdownMenuItem onSelect={() => moves.ask('cancel', task)}>{t('tasks.cancelTaskEllipsis')}</DropdownMenuItem>}
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    )}
                                </>
                            })()}
                        </div>

                        {refused && (
                            <Card asChild tone="danger" size="sm">
                                <p role="alert" className="mt-3 flex items-start justify-between gap-3 text-sm text-destructive">
                                    <span className="min-w-0 [overflow-wrap:anywhere]">{refused}</span>
                                    <IconButton type="button" label={t('tasks.dismiss')} size="xs" className="shrink-0" onClick={() => setRefused(null)}><X className="size-3.5" /></IconButton>
                                </p>
                            </Card>
                        )}

                        <TaskHolds task={task} refs={refs} className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-sm" />

                        <dl className="mt-4 grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
                            <Field label={t('tasks.assignee')}>
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    {writable
                                        ? <MemberPicker orgId={orgId} members={members} value={task.assignee} label={t('tasks.assignee')} placeholder={t('tasks.unassigned')} clearLabel={t('tasks.unassigned')}
                                            onChange={(id) => void write({ assignee: id ?? null })} />
                                        : <span className="inline-block pt-1.5 text-sm">{task.assignee ? nameIn(members, task.assignee) : t('tasks.unassigned')}</span>}
                                    {/* The position the task follows (2026-12-01, pods): it goes to whoever holds that position next. */}
                                    {heldAs && (
                                        <span data-task-position className="inline-flex min-w-0 items-center gap-1 text-sm text-muted-foreground"
                                            title={task.assignee ? t('tasks.followsPositionTooltip') : t('tasks.waitsPositionTooltip')}>
                                            <Briefcase aria-hidden="true" className="size-3 shrink-0" />
                                            <span className="truncate">{task.assignee ? heldAs.title : t('tasks.waitsForNextPosition', { title: heldAs.title })}</span>
                                        </span>
                                    )}
                                </span>
                            </Field>
                            <Field label={t('tasks.reviewer')}>
                                {writable
                                    ? <span className="flex flex-wrap items-center gap-2">
                                        <MemberPicker orgId={orgId} members={members} value={task.reviewer} label={t('tasks.reviewer')} placeholder={t('tasks.noReviewer')} clearLabel={t('tasks.noReviewer')} disabled={!maySetReviewer}
                                            onChange={(id) => void write({ reviewer: id ?? null })} />
                                        {!maySetReviewer && <span className="text-sm text-muted-foreground">{t('tasks.reviewerChangeHint')}</span>}
                                    </span>
                                    : <span className="inline-block pt-1.5 text-sm">{task.reviewer ? nameIn(members, task.reviewer) : t('tasks.noReviewer')}</span>}
                            </Field>
                            <Field label={t('tasks.due')}>
                                {writable
                                    ? <span className="flex items-center gap-1">
                                        <Input type="date" aria-label={t('tasks.due')} value={task.due ?? ''} size="md" className="w-auto" onChange={(e) => void write({ due: e.target.value || null })} />
                                        {task.due && <IconButton size="lg" label={t('tasks.clearDueDate')} onClick={() => void write({ due: null })}><X className="size-3.5" /></IconButton>}
                                    </span>
                                    : <span className="inline-block pt-1.5 text-sm">{task.due ? day(`${task.due}T12:00:00`) : t('tasks.noDueDate')}</span>}
                            </Field>
                            <Field label={t('tasks.partOf')}>
                                <div className="pt-0.5">
                                    <TaskRefPicker tasks={others} refs={refs} value={task.parent ? [task.parent] : []} multiple={false} label={t('tasks.partOf')} addLabel={t('tasks.pickTask')} disabled={!writable}
                                        onChange={(next) => void write({ parent: next[0] ?? null })} onOpenTask={onOpenTask} />
                                </div>
                            </Field>
                            <Field label={t('tasks.waitsOn')}>
                                <div className="pt-0.5">
                                    <TaskRefPicker tasks={others} refs={refs} value={task.waitsOn} multiple label={t('tasks.waitsOn')} addLabel={t('tasks.addTask')} disabled={!writable}
                                        onChange={(next) => void write({ waitsOn: next })} onOpenTask={onOpenTask} />
                                </div>
                            </Field>
                        </dl>

                        <Section title={t('tasks.description')} action={writable && describing === null && task.description
                            ? <Button variant="ghost" size="xs" onClick={() => setDescribing(task.description ?? '')}><Pencil className="size-3" />{t('common.edit')}</Button> : undefined}>
                            {describing !== null ? (
                                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void saveDescription() }}>
                                    <Textarea autoFocus aria-label={t('tasks.description')} value={describing} rows={5} maxLength={10000} placeholder={t('tasks.descriptionPlaceholder')} onChange={(e) => setDescribing(e.target.value)} />
                                    <div className="flex gap-2">
                                        <Button type="submit" size="sm" disabled={saving}>{t('common.save')}</Button>
                                        <Button type="button" variant="outline" size="sm" onClick={() => setDescribing(null)}>{t('common.cancel')}</Button>
                                    </div>
                                </form>
                            ) : task.description ? (
                                <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.description} /></div>
                            ) : writable ? (
                                <TextButton className="text-sm" type="button" variant="muted" onClick={() => setDescribing('')}>{t('tasks.addDescriptionPrompt')}</TextButton>
                            ) : <p className="text-sm text-muted-foreground">{t('tasks.noDescription')}</p>}
                        </Section>

                        {task.result && (
                            <Section title={t('tasks.resultHeading')}>
                                <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.result} /></div>
                            </Section>
                        )}

                        <Section title={t('tasks.outputs')} action={writable && !output
                            ? <Button variant="ghost" size="xs" onClick={() => setOutput({ title: '', url: '' })}><Plus className="size-3" />{t('tasks.addLink')}</Button> : undefined}>
                            {task.outputs.length === 0 && !output && <p className="text-sm text-muted-foreground">{t('tasks.noOutputsHint')}</p>}
                            {task.outputs.length > 0 && (
                                <ul aria-label={t('tasks.outputs')} className="flex flex-col">
                                    {task.outputs.map((o, at) => (
                                        <li data-reveal-host="" key={`${o.url}/${at}`} className="flex min-h-8 items-center gap-2 text-sm">
                                            <ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                                            <a href={o.url} target="_blank" rel="noreferrer" title={o.url} className="min-w-0 truncate font-medium text-link hover:underline">{o.title}</a>
                                            {writable && (
                                                <Reveal asChild>
                                                    <IconButton type="button" label={t('picker.removeItem', { title: o.title })} variant="destructive-ghost" size="sm" className="ml-auto shrink-0"
                                                        onClick={() => void write({ outputs: task.outputs.filter((_, i) => i !== at) })}><X /></IconButton>
                                                </Reveal>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {output && (
                                <form className="mt-1.5 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void addOutput() }}>
                                    <Input autoFocus aria-label={t('tasks.outputTitle')} value={output.title} maxLength={200} placeholder={t('tasks.titleLabel')} size="md" className="w-44" onChange={(e) => setOutput({ ...output, title: e.target.value })} />
                                    <Input aria-label={t('tasks.outputLink')} type="url" value={output.url} maxLength={2000} placeholder="https://…" size="md" className="min-w-48 flex-1" onChange={(e) => setOutput({ ...output, url: e.target.value })} />
                                    <Button type="submit" size="sm" disabled={!output.url.trim() || saving}>{t('common.add')}</Button>
                                    <Button type="button" variant="outline" size="sm" onClick={() => setOutput(null)}>{t('common.cancel')}</Button>
                                </form>
                            )}
                        </Section>

                        <Section title={t('tasks.subtasksHeading')} action={writable
                            ? <Button variant="ghost" size="xs" onClick={() => setAddingPart(true)}><Plus className="size-3" />{t('tasks.addTask')}</Button> : undefined}>
                            {children.length === 0
                                ? <p className="text-sm text-muted-foreground">{t('tasks.nonePeriod')}</p>
                                : (
                                    <ul aria-label={t('tasks.subtasksHeading')} className="flex flex-col">
                                        {children.map((child) => (
                                            <li key={taskRefKey(child)} className="flex min-h-8 items-center gap-2 text-sm">
                                                <TextButton type="button" variant="inherit" className="min-w-0 truncate font-medium" onClick={() => onOpenTask(child)}>{child.title ?? t('picker.hiddenTask')}</TextButton>
                                                {child.status && <TaskStatusPill status={child.status} size="md" className="ml-auto" />}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                        </Section>

                        <p className="mt-6 text-sm text-muted-foreground">
                            {t('tasks.askedByOn', { name: nameIn(members, task.createdBy.memberId), date: day(task.createdAt) })}
                            {task.updatedBy && task.updatedAt ? t('tasks.lastChangedByOn', { name: nameIn(members, task.updatedBy.memberId), date: day(task.updatedAt) }) : ''}
                        </p>
                    </div>
                </div>

                <section aria-label={t('tasks.taskThreadAria')} className={cn('flex min-h-0 flex-col border-t border-border @[940px]:w-[400px] @[940px]:flex-none @[940px]:border-l @[940px]:border-t-0 @[1200px]:w-[440px]', task.threadRoot && threadFills ? 'flex-1' : 'shrink-0 @[940px]:justify-end')}>
                    {task.threadRoot ? renderThread(task.threadRoot, task.id) : writable ? (
                        <div>
                            <EmptyState align="center" title={t('tasks.noThreadYet')}>{t('tasks.noThreadHint')}</EmptyState>
                            <Composer placeholder={t('tasks.writeAboutTask')} busy={false} onSend={postFirst} draftKey={`task:${orgId}/${space.id}/${task.id}`} />
                        </div>
                    ) : <EmptyState align="center" title={t('tasks.noThreadYetPeriod')} />}
                </section>
            </div>

            {moves.dialog}
            {addingPart && (
                <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} tasks={others} refs={refs}
                    initial={{ parent: { spaceId: task.spaceId, taskId: task.id } }}
                    onClose={() => setAddingPart(false)} onCreate={createPart} />
            )}
        </div>
    )
}
