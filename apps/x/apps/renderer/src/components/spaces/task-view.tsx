import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Briefcase, ChevronRight, ExternalLink, MessageSquare, MoreHorizontal, Pencil, Plus, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, IconButton, RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Input } from '@/components/kit/input'
import { ErrorState, LoadingState, PaneHeader, SectionTitle, Spinner } from '@/components/kit/page'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Textarea } from '@/components/kit/textarea'
import { Composer } from '@/components/spaces/composer'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { nameIn, reopenChange, useTaskMoves } from '@/components/spaces/task-actions'
import { TaskHolds, TaskStatusGlyph, TaskStatusPill, useTakeTask } from '@/components/spaces/task-card'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { MemberPicker, TaskRefPicker } from '@/components/spaces/task-pickers'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceLive } from '@/hooks/use-spaces'
import { useChart } from '@/lib/spaces-chart'
import { invokeSpace } from '@/lib/spaces-invoke'
import {
    TASK_STATUSES, TASK_STATUS_LABEL, createTask, loadTask, noteTasks, taskActions, taskRefKey, useKnownTask, useTaskRefs,
    type TaskChange, type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/relative-time'
import { threadLabelOf } from '@/lib/spaces-conventions'
import { Reveal } from '@/components/kit/reveal'

// One task, opened from its card (2026-12-01, "pods, org charts and tasks";
// harbor spec §7 Tasks): what is wanted, who has it, who checks it, what it
// is part of and waits on, what it produced, and what came of it, and a link
// to the task's one thread. Any member changes any field, as Harbor
// allows; the actions are the moves Harbor has rules for, and each is shown
// only to a member it will accept from. When Harbor refuses anyway (two
// members acting at once), what it said is shown as it came back.
//
// The thread is a link, not a copy (2026-12-17, Arjun: "it seems to replicate
// the thread in the task … make it point to the thread"). A task's thread is
// often the conversation it came out of, shared with everything else said
// there, so drawing it all beside the task repeated the stream inside the
// task. The task shows the thread's opening line, its replies and when it
// last moved, and Open thread takes you to the thread itself, where the
// task's status notes are posted. A task with no thread still starts one from
// here: the first message is addressed to the task, so Harbor starts its
// thread with the card.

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

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

export function TaskView({ orgId, space, spaceLabel, members, selfMemberId, selfIsAdmin = false, writable, taskId, tasks, placement = 'page', onBack, onOpenTask, onOpenThread, threadRootMessage }: {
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
    /** Back to all the tasks: the way back from a page, the close of a sheet. */
    onBack: () => void
    /** Opens a task this one names, in this space or another. */
    onOpenTask: (ref: spaces.TaskRef) => void
    /** Opens the task's thread in the space's own thread view. */
    onOpenThread: (rootMessageId: string) => void
    /** The thread's root as the space's stream holds it, for the preview; undefined when it is outside what is loaded. */
    threadRootMessage?: (rootMessageId: string) => spaces.Message | undefined
}) {
    const task = useKnownTask(orgId, space.id, taskId)
    const refs = useTaskRefs(orgId)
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
            (err: unknown) => setMissing(err instanceof Error ? err.message : 'Could not load the task'),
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
        const back = <Button variant="outline" size="sm" onClick={onBack}>{placement === 'sheet' ? 'Close' : <><ArrowLeft className="size-3.5" />All tasks</>}</Button>
        return (
            // The kit's states, in the middle of the pane (2026-12-10, "pages look the same").
            <div className="flex min-h-0 flex-1 flex-col justify-center">
                {missing === 'no such task'
                    ? <ErrorState align="center" title="This task is not here, or you cannot read it" action={back} />
                    : missing
                        ? <ErrorState align="center" title="Could not open the task" action={back}>{missing}</ErrorState>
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
        toast.success(written.message ? `Task created · posted in ${spaceLabel}` : 'Task created')
        load()
    }
    /** The first message about a task with no thread: addressed to the task, so Harbor starts its thread with the card. */
    const postFirst = async (body: string) => {
        try {
            const { message } = await invokeSpace('spaces:postMessage', { orgId, spaceId: space.id, taskId: task.id, body })
            // The `task` event brings the thread too; this draws it without waiting.
            if (message.threadRoot) noteTasks(orgId, [{ ...task, threadRoot: message.threadRoot }])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not post the message')
            throw err
        }
    }

    const others = tasks.filter((t) => t.id !== task.id)

    return (
        <div data-task-view={task.id} className="@container flex min-h-0 flex-1 flex-col">
            <PaneHeader size="split" className="gap-2">
                {placement === 'page' && <Button variant="ghost" size="xs" onClick={onBack} aria-label="All tasks"><ArrowLeft className="size-3.5" />Tasks</Button>}
                <span className="text-sm text-muted-foreground">{placement === 'sheet' ? `Task in ${spaceLabel}` : `in ${spaceLabel}`}</span>
                {saving && <Spinner size="sm" label="Saving" className="text-muted-foreground" />}
                {placement === 'sheet' && <IconButton label="Close" tooltip="Close (Esc)" className="ml-auto" onClick={onBack}><X /></IconButton>}
            </PaneHeader>

            <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-3xl px-6 py-5">
                    {writable ? (
                        <Input variant="inline" size="lg" aria-label="Title" value={title ?? task.title} maxLength={200}
                            onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
                            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTitle(null); e.currentTarget.blur() } }}
                            className={cn('-mx-3 w-[calc(100%+1.5rem)] text-2xl font-semibold leading-tight tracking-tight', task.status === 'cancelled' && 'line-through', !live && 'text-muted-foreground')} />
                    ) : <SectionTitle size="lg" tone={live ? 'default' : 'muted'} className="[overflow-wrap:anywhere]">{task.title}</SectionTitle>}

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        {writable ? (
                            <Select value={task.status} onValueChange={(status) => moves.moveTo(task, status as spaces.TaskStatus)}>
                                <SelectTrigger aria-label="Status" size="md" className="w-auto">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {TASK_STATUSES.map((status) => (
                                        <SelectItem key={status} value={status}>
                                            <span className="inline-flex items-center gap-2"><TaskStatusGlyph status={status} />{TASK_STATUS_LABEL[status]}</span>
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
                                can.take && { label: 'Take', primary: true, run: () => void take(task), busy: taking === task.id },
                                can.approve && { label: 'Approve', primary: true, run: () => moves.ask('done', task) },
                                can.sendBack && { label: 'Send back', run: () => moves.ask('send_back', task) },
                                // With a reviewer named, review is the way to done; without one, done is.
                                ...(task.reviewer
                                    ? [can.sendForReview && { label: 'Send for review', run: () => moves.ask('review', task) }, can.markDone && { label: 'Mark done', run: () => moves.ask('done', task) }]
                                    : [can.markDone && { label: 'Mark done', run: () => moves.ask('done', task) }, can.sendForReview && { label: 'Send for review', run: () => moves.ask('review', task) }]),
                                can.reopen && { label: 'Reopen', run: () => void write(reopenChange(task)) },
                                can.handOn && { label: 'Hand on', run: () => moves.ask('hand_on', task) },
                                can.block && { label: 'Mark blocked', run: () => moves.ask('block', task) },
                            ] as Array<Move | false>).filter((m): m is Move => m !== false)
                            const [shown, rest] = [all.slice(0, 2), all.slice(2)]
                            return <>
                                {shown.map((m) => <Button key={m.label} size="sm" variant={m.primary ? 'default' : 'outline'} disabled={m.busy} onClick={m.run}>{m.label}</Button>)}
                                {(rest.length > 0 || can.cancel) && (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <IconButton size="lg" label="More task actions"><MoreHorizontal /></IconButton>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start">
                                            {rest.map((m) => <DropdownMenuItem key={m.label} onSelect={m.run}>{m.label}{m.label === 'Hand on' || m.label === 'Mark blocked' ? '…' : ''}</DropdownMenuItem>)}
                                            {can.cancel && <DropdownMenuItem onSelect={() => moves.ask('cancel', task)}>Cancel task…</DropdownMenuItem>}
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
                                <IconButton type="button" label="Dismiss" size="xs" className="shrink-0" onClick={() => setRefused(null)}><X className="size-3.5" /></IconButton>
                            </p>
                        </Card>
                    )}

                    <TaskHolds task={task} refs={refs} className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-sm" />

                    <dl className="mt-4 grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
                        <Field label="Assignee">
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                {writable
                                    ? <MemberPicker orgId={orgId} members={members} value={task.assignee} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned"
                                        onChange={(id) => void write({ assignee: id ?? null })} />
                                    : <span className="inline-block pt-1.5 text-sm">{task.assignee ? nameIn(members, task.assignee) : 'Unassigned'}</span>}
                                {/* The position the task follows (2026-12-01, pods): it goes to whoever holds that position next. */}
                                {heldAs && (
                                    <span data-task-position className="inline-flex min-w-0 items-center gap-1 text-sm text-muted-foreground"
                                        title={task.assignee ? 'This task follows the position: when its holder changes, the task goes to the new holder.' : 'This task waits for whoever holds this position next.'}>
                                        <Briefcase aria-hidden="true" className="size-3 shrink-0" />
                                        <span className="truncate">{task.assignee ? heldAs.title : `Waits for the next ${heldAs.title}`}</span>
                                    </span>
                                )}
                            </span>
                        </Field>
                        <Field label="Reviewer">
                            {writable
                                ? <span className="flex flex-wrap items-center gap-2">
                                    <MemberPicker orgId={orgId} members={members} value={task.reviewer} label="Reviewer" placeholder="No reviewer" clearLabel="No reviewer" disabled={!maySetReviewer}
                                        onChange={(id) => void write({ reviewer: id ?? null })} />
                                    {!maySetReviewer && <span className="text-sm text-muted-foreground">Changed by the reviewer, the member who opened the task, or an admin.</span>}
                                </span>
                                : <span className="inline-block pt-1.5 text-sm">{task.reviewer ? nameIn(members, task.reviewer) : 'No reviewer'}</span>}
                        </Field>
                        <Field label="Due">
                            {writable
                                ? <span className="flex items-center gap-1">
                                    <Input type="date" aria-label="Due" value={task.due ?? ''} size="md" className="w-auto" onChange={(e) => void write({ due: e.target.value || null })} />
                                    {task.due && <IconButton size="lg" label="Clear the due date" onClick={() => void write({ due: null })}><X className="size-3.5" /></IconButton>}
                                </span>
                                : <span className="inline-block pt-1.5 text-sm">{task.due ? day(`${task.due}T12:00:00`) : 'No due date'}</span>}
                        </Field>
                        <Field label="Part of">
                            <div className="pt-0.5">
                                <TaskRefPicker tasks={others} refs={refs} value={task.parent ? [task.parent] : []} multiple={false} label="Part of" addLabel="Pick a task" disabled={!writable}
                                    onChange={(next) => void write({ parent: next[0] ?? null })} onOpenTask={onOpenTask} />
                            </div>
                        </Field>
                        <Field label="Waits on">
                            <div className="pt-0.5">
                                <TaskRefPicker tasks={others} refs={refs} value={task.waitsOn} multiple label="Waits on" addLabel="Add a task" disabled={!writable}
                                    onChange={(next) => void write({ waitsOn: next })} onOpenTask={onOpenTask} />
                            </div>
                        </Field>
                    </dl>

                    <Section title="Thread">
                        {task.threadRoot
                            ? <TaskThreadLink root={task.threadRoot} message={threadRootMessage?.(task.threadRoot)} taskId={task.id} onOpen={onOpenThread} />
                            : writable ? (
                                <div className="flex flex-col gap-2">
                                    <p className="text-sm text-muted-foreground">No thread yet. The first message about this task starts it, with the task’s card.</p>
                                    <div className="-mx-3"><Composer placeholder="Write about this task…" busy={false} onSend={postFirst} draftKey={`task:${orgId}/${space.id}/${task.id}`} /></div>
                                </div>
                            ) : <p className="text-sm text-muted-foreground">No thread yet.</p>}
                    </Section>

                    <Section title="Description" action={writable && describing === null && task.description
                        ? <Button variant="ghost" size="xs" onClick={() => setDescribing(task.description ?? '')}><Pencil className="size-3" />Edit</Button> : undefined}>
                        {describing !== null ? (
                            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void saveDescription() }}>
                                <Textarea autoFocus aria-label="Description" value={describing} rows={5} maxLength={10000} placeholder="What does done look like?" onChange={(e) => setDescribing(e.target.value)} />
                                <div className="flex gap-2">
                                    <Button type="submit" size="sm" disabled={saving}>Save</Button>
                                    <Button type="button" variant="outline" size="sm" onClick={() => setDescribing(null)}>Cancel</Button>
                                </div>
                            </form>
                        ) : task.description ? (
                            <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.description} /></div>
                        ) : writable ? (
                            <TextButton className="text-sm" type="button" variant="muted" onClick={() => setDescribing('')}>Add a description: what does done look like?</TextButton>
                        ) : <p className="text-sm text-muted-foreground">No description.</p>}
                    </Section>

                    {task.result && (
                        <Section title="What came of it">
                            <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.result} /></div>
                        </Section>
                    )}

                    <Section title="Outputs" action={writable && !output
                        ? <Button variant="ghost" size="xs" onClick={() => setOutput({ title: '', url: '' })}><Plus className="size-3" />Add a link</Button> : undefined}>
                        {task.outputs.length === 0 && !output && <p className="text-sm text-muted-foreground">Nothing yet. Outputs are links to what the task produced: a pull request, a file, a page.</p>}
                        {task.outputs.length > 0 && (
                            <ul aria-label="Outputs" className="flex flex-col">
                                {task.outputs.map((o, at) => (
                                    <li data-reveal-host="" key={`${o.url}/${at}`} className="flex min-h-8 items-center gap-2 text-sm">
                                        <ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                                        <a href={o.url} target="_blank" rel="noreferrer" title={o.url} className="min-w-0 truncate font-medium text-link hover:underline">{o.title}</a>
                                        {writable && (
                                            <Reveal asChild>
                                                <IconButton type="button" label={`Remove ${o.title}`} variant="destructive-ghost" size="sm" className="ml-auto shrink-0"
                                                    onClick={() => void write({ outputs: task.outputs.filter((_, i) => i !== at) })}><X /></IconButton>
                                            </Reveal>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        )}
                        {output && (
                            <form className="mt-1.5 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void addOutput() }}>
                                <Input autoFocus aria-label="Output title" value={output.title} maxLength={200} placeholder="Title" size="md" className="w-44" onChange={(e) => setOutput({ ...output, title: e.target.value })} />
                                <Input aria-label="Output link" type="url" value={output.url} maxLength={2000} placeholder="https://…" size="md" className="min-w-48 flex-1" onChange={(e) => setOutput({ ...output, url: e.target.value })} />
                                <Button type="submit" size="sm" disabled={!output.url.trim() || saving}>Add</Button>
                                <Button type="button" variant="outline" size="sm" onClick={() => setOutput(null)}>Cancel</Button>
                            </form>
                        )}
                    </Section>

                    <Section title="Tasks that are part of this" action={writable
                        ? <Button variant="ghost" size="xs" onClick={() => setAddingPart(true)}><Plus className="size-3" />Add a task</Button> : undefined}>
                        {children.length === 0
                            ? <p className="text-sm text-muted-foreground">None.</p>
                            : (
                                <ul aria-label="Tasks that are part of this" className="flex flex-col">
                                    {children.map((child) => (
                                        <li key={taskRefKey(child)} className="flex min-h-8 items-center gap-2 text-sm">
                                            <TextButton type="button" variant="inherit" className="min-w-0 truncate font-medium" onClick={() => onOpenTask(child)}>{child.title ?? 'A task you can’t see'}</TextButton>
                                            {child.status && <TaskStatusPill status={child.status} size="md" className="ml-auto" />}
                                        </li>
                                    ))}
                                </ul>
                            )}
                    </Section>

                    <p className="mt-6 text-sm text-muted-foreground">
                        Asked by {nameIn(members, task.createdBy.memberId)} on {day(task.createdAt)}
                        {task.updatedBy && task.updatedAt ? ` · last changed by ${nameIn(members, task.updatedBy.memberId)} on ${day(task.updatedAt)}` : ''}
                    </p>
                </div>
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

/**
 * The task's thread as a link (2026-12-17): what it opens with, how many replies it has and when it last moved.
 * The root is known only when the space's stream holds it; without it the link still opens the thread.
 */
function TaskThreadLink({ root, message, taskId, onOpen }: { root: string; message: spaces.Message | undefined; taskId: string; onOpen: (rootMessageId: string) => void }) {
    const names = useMemberNames()
    // A thread Harbor started for the task opens with the task's own card; one the task came out of opens with what was said there.
    const label = !message || message.deletedAt
        ? 'The task’s thread'
        : message.task?.id === taskId ? 'Started with this task' : spaces.resolveMentions(threadLabelOf(message.body), names)
    const replies = message?.replyCount ?? 0
    const when = message ? formatRelativeTime(message.lastReplyAt ?? message.postedAt) : ''
    return (
        <Card asChild size="sm">
            <RowButton data-task-thread={root} onClick={() => onOpen(root)} className="flex items-center gap-3">
                <MessageSquare aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{label}</span>
                    {message && (
                        <span className="block text-xs text-muted-foreground">
                            {replies === 0 ? 'No replies yet' : replies === 1 ? '1 reply' : `${replies} replies`}{when ? ` · ${when === 'just now' ? when : `${when} ago`}` : ''}
                        </span>
                    )}
                </span>
                <span className="flex shrink-0 items-center gap-0.5 text-sm text-muted-foreground">Open thread<ChevronRight aria-hidden="true" className="size-3.5" /></span>
            </RowButton>
        </Card>
    )
}
