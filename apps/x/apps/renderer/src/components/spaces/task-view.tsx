import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Briefcase, ExternalLink, Loader2, MoreHorizontal, Pencil, Plus, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { Composer } from '@/components/spaces/composer'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { nameIn, reopenChange, useTaskMoves } from '@/components/spaces/task-actions'
import { TaskHolds, TaskStatusPill, useTakeTask } from '@/components/spaces/task-card'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { MemberPicker, TaskRefPicker } from '@/components/spaces/task-pickers'
import { useSpaceLive } from '@/hooks/use-spaces'
import { useChart } from '@/lib/spaces-chart'
import { invokeSpace } from '@/lib/spaces-invoke'
import {
    TASK_STATUSES, TASK_STATUS_LABEL, createTask, loadTask, noteTasks, taskActions, taskRefKey, useKnownTask, useTaskRefs,
    type TaskChange, type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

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
                <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
                {action}
            </div>
            {children}
        </section>
    )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="pt-1.5 text-[13px] text-muted-foreground">{label}</dt>
            <dd className="min-w-0">{children}</dd>
        </>
    )
}

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

export function TaskView({ orgId, space, spaceLabel, members, selfMemberId, selfIsAdmin = false, writable, taskId, tasks, onBack, onOpenTask, renderThread }: {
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
    onBack: () => void
    /** Opens a task this one names, in this space or another. */
    onOpenTask: (ref: spaces.TaskRef) => void
    /** The task's thread, drawn by the pane. Replies in it are addressed to the task. */
    renderThread: (rootMessageId: string, taskId: string) => ReactNode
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
        return (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-sm text-muted-foreground">
                {missing ? <p role="alert">{missing === 'no such task' ? 'This task is not here, or you cannot read it.' : missing}</p> : <Loader2 aria-label="Loading" className="size-4 animate-spin" />}
                <Button variant="outline" size="sm" onClick={onBack}><ArrowLeft className="size-3.5" />All tasks</Button>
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
        toast(written.message ? `Task created · posted in ${spaceLabel}` : 'Task created', 'success')
        load()
    }
    /** The first message about a task with no thread: addressed to the task, so Harbor starts its thread with the card. */
    const postFirst = async (body: string) => {
        try {
            const { message } = await invokeSpace('spaces:postMessage', { orgId, spaceId: space.id, taskId: task.id, body })
            // The `task` event brings the thread too; this draws it without waiting.
            if (message.threadRoot) noteTasks(orgId, [{ ...task, threadRoot: message.threadRoot }])
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not post the message', 'error')
            throw err
        }
    }

    const others = tasks.filter((t) => t.id !== task.id)

    return (
        <div data-task-view={task.id} className="@container flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border px-4">
                <Button variant="ghost" size="xs" className="gap-1 px-2 text-muted-foreground" onClick={onBack} aria-label="All tasks"><ArrowLeft className="size-3.5" />Tasks</Button>
                <span className="text-xs text-muted-foreground">in {spaceLabel}</span>
                {saving && <Loader2 aria-label="Saving" className="size-3.5 animate-spin text-muted-foreground" />}
            </div>

            {/* The task beside its thread from 940px of pane (2026-12-01, the UI pass; it was 1100px): a 1280px window leaves the pane
                1000px, and stacked there the task had under half the height, so its description and outputs were below a fold with a
                thread taking the rest. Stacked, on a narrower pane still, the task now has the larger share. */}
            <div className="flex min-h-0 flex-1 flex-col @[940px]:flex-row">
                <div className={cn('min-h-0 overflow-y-auto @[940px]:max-h-none @[940px]:flex-1', task.threadRoot ? 'max-h-[55%] shrink-0 @[940px]:shrink' : 'flex-1')}>
                    <div className="mx-auto w-full max-w-3xl px-6 py-5">
                        {writable ? (
                            <input aria-label="Title" value={title ?? task.title} maxLength={200}
                                onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
                                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setTitle(null); e.currentTarget.blur() } }}
                                className={cn('-mx-1.5 w-[calc(100%+0.75rem)] rounded-md bg-transparent px-1.5 py-0.5 text-[22px] font-semibold leading-tight tracking-tight outline-none hover:bg-accent/50 focus:bg-accent/50', task.status === 'cancelled' && 'line-through', !live && 'text-muted-foreground')} />
                        ) : <h2 className={cn('text-[22px] font-semibold leading-tight tracking-tight [overflow-wrap:anywhere]', !live && 'text-muted-foreground')}>{task.title}</h2>}

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            {writable ? (
                                <Select value={task.status} onValueChange={(status) => moves.moveTo(task, status as spaces.TaskStatus)}>
                                    <SelectTrigger aria-label="Status" className="h-8 w-auto gap-2 text-[13px] font-medium">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {TASK_STATUSES.map((status) => (
                                            <SelectItem key={status} value={status}>
                                                <span className="inline-flex items-center gap-2"><span aria-hidden="true" className="space-task-dot" data-status={status} />{TASK_STATUS_LABEL[status]}</span>
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            ) : <TaskStatusPill status={task.status} />}
                            {writable && <>
                                {can.take && <Button size="sm" disabled={taking === task.id} onClick={() => void take(task)}>Take</Button>}
                                {can.approve && <Button size="sm" onClick={() => moves.ask('done', task)}>Approve</Button>}
                                {can.sendBack && <Button size="sm" variant="outline" onClick={() => moves.ask('send_back', task)}>Send back</Button>}
                                {can.sendForReview && <Button size="sm" variant="outline" onClick={() => moves.ask('review', task)}>Send for review</Button>}
                                {can.markDone && <Button size="sm" variant="outline" onClick={() => moves.ask('done', task)}>Mark done</Button>}
                                {can.handOn && <Button size="sm" variant="outline" onClick={() => moves.ask('hand_on', task)}>Hand on</Button>}
                                {can.block && <Button size="sm" variant="outline" onClick={() => moves.ask('block', task)}>Mark blocked</Button>}
                                {can.reopen && <Button size="sm" variant="outline" onClick={() => void write(reopenChange(task))}>Reopen</Button>}
                                {can.cancel && (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button size="icon" variant="ghost" className="size-8 text-muted-foreground" aria-label="More task actions"><MoreHorizontal className="size-4" /></Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start">
                                            <DropdownMenuItem onSelect={() => moves.ask('cancel', task)}>Cancel task…</DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )}
                            </>}
                        </div>

                        {refused && (
                            <p role="alert" className="mt-3 flex items-start justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] text-destructive">
                                <span className="min-w-0 [overflow-wrap:anywhere]">{refused}</span>
                                <button type="button" aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100" onClick={() => setRefused(null)}><X className="size-3.5" /></button>
                            </p>
                        )}

                        <TaskHolds task={task} refs={refs} className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-[13px]" />

                        <dl className="mt-4 grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2">
                            <Field label="Assignee">
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    {writable
                                        ? <MemberPicker orgId={orgId} members={members} value={task.assignee} label="Assignee" placeholder="Unassigned" clearLabel="Unassigned"
                                            onChange={(id) => void write({ assignee: id ?? null })} />
                                        : <span className="inline-block pt-1.5 text-[13px]">{task.assignee ? nameIn(members, task.assignee) : 'Unassigned'}</span>}
                                    {/* The position the task follows (2026-12-01, pods): it goes to whoever holds that position next. */}
                                    {heldAs && (
                                        <span data-task-position className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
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
                                        {!maySetReviewer && <span className="text-xs text-muted-foreground">Changed by the reviewer, the member who opened the task, or an admin.</span>}
                                    </span>
                                    : <span className="inline-block pt-1.5 text-[13px]">{task.reviewer ? nameIn(members, task.reviewer) : 'No reviewer'}</span>}
                            </Field>
                            <Field label="Due">
                                {writable
                                    ? <span className="flex items-center gap-1">
                                        <Input type="date" aria-label="Due" value={task.due ?? ''} className="h-8 w-auto text-[13px]" onChange={(e) => void write({ due: e.target.value || null })} />
                                        {task.due && <Button variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label="Clear the due date" onClick={() => void write({ due: null })}><X className="size-3.5" /></Button>}
                                    </span>
                                    : <span className="inline-block pt-1.5 text-[13px]">{task.due ? day(`${task.due}T12:00:00`) : 'No due date'}</span>}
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

                        <Section title="Description" action={writable && describing === null && task.description
                            ? <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setDescribing(task.description ?? '')}><Pencil className="size-3" />Edit</Button> : undefined}>
                            {describing !== null ? (
                                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void saveDescription() }}>
                                    <Textarea autoFocus aria-label="Description" value={describing} rows={5} maxLength={10000} placeholder="What does done look like?" className="text-sm" onChange={(e) => setDescribing(e.target.value)} />
                                    <div className="flex gap-2">
                                        <Button type="submit" size="sm" disabled={saving}>Save</Button>
                                        <Button type="button" variant="ghost" size="sm" onClick={() => setDescribing(null)}>Cancel</Button>
                                    </div>
                                </form>
                            ) : task.description ? (
                                <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.description} /></div>
                            ) : writable ? (
                                <button type="button" className="text-[13px] text-muted-foreground hover:text-foreground hover:underline" onClick={() => setDescribing('')}>Add a description: what does done look like?</button>
                            ) : <p className="text-[13px] text-muted-foreground">No description.</p>}
                        </Section>

                        {task.result && (
                            <Section title="What came of it">
                                <div className={MESSAGE_PROSE}><SpaceMarkdown body={task.result} /></div>
                            </Section>
                        )}

                        <Section title="Outputs" action={writable && !output
                            ? <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setOutput({ title: '', url: '' })}><Plus className="size-3" />Add a link</Button> : undefined}>
                            {task.outputs.length === 0 && !output && <p className="text-[13px] text-muted-foreground">Nothing yet. Outputs are links to what the task produced: a pull request, a file, a page.</p>}
                            {task.outputs.length > 0 && (
                                <ul aria-label="Outputs" className="flex flex-col">
                                    {task.outputs.map((o, at) => (
                                        <li key={`${o.url}/${at}`} className="group flex min-h-8 items-center gap-2 text-[13px]">
                                            <ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                                            <a href={o.url} target="_blank" rel="noreferrer" title={o.url} className="min-w-0 truncate font-medium text-[var(--stream-link)] hover:underline">{o.title}</a>
                                            {writable && (
                                                <button type="button" aria-label={`Remove ${o.title}`} className="ml-auto shrink-0 rounded p-1 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                                                    onClick={() => void write({ outputs: task.outputs.filter((_, i) => i !== at) })}><X className="size-3.5" /></button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {output && (
                                <form className="mt-1.5 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void addOutput() }}>
                                    <Input autoFocus aria-label="Output title" value={output.title} maxLength={200} placeholder="Title" className="h-8 w-44 text-[13px]" onChange={(e) => setOutput({ ...output, title: e.target.value })} />
                                    <Input aria-label="Output link" type="url" value={output.url} maxLength={2000} placeholder="https://…" className="h-8 min-w-48 flex-1 text-[13px]" onChange={(e) => setOutput({ ...output, url: e.target.value })} />
                                    <Button type="submit" size="sm" disabled={!output.url.trim() || saving}>Add</Button>
                                    <Button type="button" variant="ghost" size="sm" onClick={() => setOutput(null)}>Cancel</Button>
                                </form>
                            )}
                        </Section>

                        <Section title="Tasks that are part of this" action={writable
                            ? <Button variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setAddingPart(true)}><Plus className="size-3" />Add a task</Button> : undefined}>
                            {children.length === 0
                                ? <p className="text-[13px] text-muted-foreground">None.</p>
                                : (
                                    <ul aria-label="Tasks that are part of this" className="flex flex-col">
                                        {children.map((child) => (
                                            <li key={taskRefKey(child)} className="flex min-h-8 items-center gap-2 text-[13px]">
                                                <button type="button" className="min-w-0 truncate text-left font-medium hover:underline" onClick={() => onOpenTask(child)}>{child.title ?? 'A task you can’t see'}</button>
                                                {child.status && <TaskStatusPill status={child.status} className="ml-auto h-5 text-[11px]" />}
                                            </li>
                                        ))}
                                    </ul>
                                )}
                        </Section>

                        <p className="mt-6 text-xs text-muted-foreground">
                            Asked by {nameIn(members, task.createdBy.memberId)} on {day(task.createdAt)}
                            {task.updatedBy && task.updatedAt ? ` · last changed by ${nameIn(members, task.updatedBy.memberId)} on ${day(task.updatedAt)}` : ''}
                        </p>
                    </div>
                </div>

                <section aria-label="Task thread" className={cn('flex min-h-0 flex-col border-t border-border @[940px]:w-[400px] @[940px]:flex-none @[940px]:border-l @[940px]:border-t-0 @[1200px]:w-[440px]', task.threadRoot ? 'flex-1' : 'shrink-0 @[940px]:justify-end')}>
                    {task.threadRoot ? renderThread(task.threadRoot, task.id) : writable ? (
                        <div>
                            <p className="px-5 pt-3 text-xs text-muted-foreground">No thread yet. The first message about this task starts it, with the task’s card.</p>
                            <Composer placeholder="Write about this task…" busy={false} onSend={postFirst} draftKey={`task:${orgId}/${space.id}/${task.id}`} />
                        </div>
                    ) : <p className="px-5 py-3 text-xs text-muted-foreground">No thread yet.</p>}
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
