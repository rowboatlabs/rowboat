import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ListTodo, Loader2, Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Segmented } from '@/components/kit/segmented'
import { nameIn, useTaskMoves } from '@/components/spaces/task-actions'
import { TaskDoneEntry, TaskRow, TaskTile, finishedDay, useTakeTask } from '@/components/spaces/task-card'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { TaskView } from '@/components/spaces/task-view'
import { useSpaceLive } from '@/hooks/use-spaces'
import {
    TASK_COLUMNS, TASK_STATUSES, TASK_STATUS_LABEL, createTask, doneLog, filterTasks, groupTasks, loadSpaceTasks, useSpaceTasks, useTaskRefs,
    type AssigneeFilter, type TaskColumnId, type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// The Tasks tab (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks): who is doing what in a space, and what got done, without reading
// the whole channel. Two views of the same tasks, Columns by status and a
// List, and one task opened in place. Neither is called a board: a space
// already has one, the whiteboard in its header. Everything drawn comes
// from the task store, so a task taken or finished anywhere, by a person
// or an agent, moves here without asking Harbor again.

type Task = spaces.Task
type TasksLayout = 'columns' | 'list' | 'done'

const LAYOUTS: Array<{ value: TasksLayout; label: string }> = [
    { value: 'columns', label: 'Columns' },
    { value: 'list', label: 'List' },
    // The done log (2026-12-01): what got done here, with what came of it. The Done column says that it is done; this says what was.
    { value: 'done', label: 'Done' },
]
/** The view a person last chose, kept on the device, as the calendar's is: someone who reads tasks as a list opens every space's as a list. */
const LAYOUT_KEY = 'rowboat:spaces:tasks-view'

function storedLayout(): TasksLayout {
    try {
        const stored = localStorage.getItem(LAYOUT_KEY)
        if (stored === 'list' || stored === 'done') return stored
    } catch { /* storage is off: the default view */ }
    return 'columns'
}

/** The status a card dropped on a column moves to. Done is the column of both ends; a drop there means done. */
const DROP_STATUS: Record<TaskColumnId, spaces.TaskStatus> = { open: 'open', in_progress: 'in_progress', blocked: 'blocked', in_review: 'in_review', done: 'done' }
const DRAG_TYPE = 'application/x-rowboat-task'

export function SpaceTasksView({ orgId, space, spaceLabel, members, selfMemberId, selfIsAdmin = false, writable, taskId, onOpenTask, onOpenTaskIn, renderThread }: {
    orgId: string
    space: spaces.Space
    /** "#launch", or the other person's name in a DM. */
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    selfIsAdmin?: boolean
    /** A member of a space that is not archived: everyone else reads. */
    writable: boolean
    /** The task that is open, in place of the columns. */
    taskId?: string
    /** Opens a task of this space, or goes back to all of them. */
    onOpenTask: (taskId?: string) => void
    /** Opens a task in any space: the one a task is part of may be elsewhere. */
    onOpenTaskIn: (ref: spaces.TaskRef) => void
    /** The task's thread, drawn by the pane, which holds what a thread needs. */
    renderThread: (rootMessageId: string, taskId: string) => ReactNode
}) {
    const tasks = useSpaceTasks(orgId, space.id)
    const refs = useTaskRefs(orgId)
    const [layout, setLayout] = useState<TasksLayout>(storedLayout)
    const [loaded, setLoaded] = useState(false)
    const [assignee, setAssignee] = useState<AssigneeFilter>('all')
    const [statuses, setStatuses] = useState<spaces.TaskStatus[]>([])
    const [creating, setCreating] = useState(false)
    const [dropOn, setDropOn] = useState<TaskColumnId | null>(null)
    const dragged = useRef<string | null>(null)
    const { take, taking } = useTakeTask(orgId)
    const moves = useTaskMoves({ orgId, members, selfMemberId })

    // --- reading -----------------------------------------------------------------
    const load = useMemo(() => () => {
        loadSpaceTasks(orgId, space.id).then(
            () => setLoaded(true),
            (err: unknown) => { setLoaded(true); toast(err instanceof Error ? err.message : 'Could not load the tasks', 'error') },
        )
    }, [orgId, space.id])
    useEffect(load, [load])
    // A socket that came back missed whatever changed meanwhile: ask again.
    const seenSubscribed = useRef(false)
    useSpaceLive(orgId, space.id, (frame) => {
        if (frame.kind !== 'subscribed') return
        if (seenSubscribed.current) load()
        seenSubscribed.current = true
    })

    const chooseLayout = (next: TasksLayout) => {
        setLayout(next)
        try { localStorage.setItem(LAYOUT_KEY, next) } catch { /* storage is off: the choice lasts the session */ }
    }

    // The members the filter offers: whoever has a task here, by name.
    const assignees = useMemo(() => {
        const ids = [...new Set(tasks.flatMap((t) => (t.assignee && t.assignee !== selfMemberId ? [t.assignee] : [])))]
        return ids.map((id) => ({ id, name: nameIn(members, id) })).sort((a, b) => a.name.localeCompare(b.name))
    }, [tasks, members, selfMemberId])
    // Columns are the statuses already; the status filter is the List's.
    const shown = useMemo(() => filterTasks(tasks, { assignee, ...(layout === 'list' ? { statuses } : {}) }), [tasks, assignee, statuses, layout])
    const columns = useMemo(() => groupTasks(shown), [shown])
    const log = useMemo(() => doneLog(shown, (stamp) => finishedDay(stamp)), [shown])
    const finished = columns.done.length

    const create = async (draft: TaskDraft) => {
        const written = await createTask(orgId, space.id, draft)
        // Harbor posted its card for the assignee: say so, or the message appears in the stream unexplained.
        toast(written.message ? `Task created · posted in ${spaceLabel}` : 'Task created', 'success')
    }

    if (taskId) {
        return (
            <TaskView orgId={orgId} space={space} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} selfIsAdmin={selfIsAdmin} writable={writable}
                taskId={taskId} tasks={tasks} onBack={() => onOpenTask()} onOpenTask={(ref) => (ref.spaceId === space.id ? onOpenTask(ref.taskId) : onOpenTaskIn(ref))} renderThread={renderThread} />
        )
    }

    const tile = (task: Task) => (
        <TaskTile key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.id)} taking={taking === task.id}
            {...(writable ? { onTake: () => void take(task) } : {})}
            {...(writable ? {
                drag: {
                    onDragStart: (event) => { dragged.current = task.id; event.dataTransfer.setData(DRAG_TYPE, task.id); event.dataTransfer.effectAllowed = 'move' },
                    onDragEnd: () => { dragged.current = null; setDropOn(null) },
                },
            } : {})} />
    )
    const drop = (column: TaskColumnId) => {
        const task = tasks.find((t) => t.id === dragged.current)
        dragged.current = null
        setDropOn(null)
        // The same path as the status control: a status that needs words asks for them, and Harbor's rules hold.
        if (task) moves.moveTo(task, DROP_STATUS[column])
    }
    const statusLabel = statuses.length === 0 ? 'Any status' : statuses.length === 1 ? TASK_STATUS_LABEL[statuses[0]!] : `${statuses.length} statuses`

    return (
        <div className="space-tasks flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-12 flex-wrap items-center gap-2 px-5 py-2">
                <h2 className="text-lg font-semibold">Tasks</h2>
                <span className="text-sm tabular-nums text-muted-foreground">{layout === 'done' ? finished : shown.length}</span>
                {!loaded && <Loader2 aria-label="Loading" className="size-3.5 animate-spin text-muted-foreground" />}
                <div className="min-w-0 flex-1" />
                <Select value={assignee} onValueChange={(value) => setAssignee(value)}>
                    <SelectTrigger aria-label="Assignee" className="h-8 w-auto min-w-36 text-sm"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">Everyone</SelectItem>
                        {selfMemberId && <SelectItem value={selfMemberId}>Assigned to me</SelectItem>}
                        <SelectItem value="unassigned">Unassigned</SelectItem>
                        {assignees.length > 0 && <SelectSeparator />}
                        {assignees.map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
                    </SelectContent>
                </Select>
                {layout === 'list' && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="outline" size="sm" aria-label="Status" className="h-8 gap-1.5 px-3 text-sm font-normal">{statusLabel}<ChevronDown className="size-3.5 text-muted-foreground" /></Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-44">
                            {TASK_STATUSES.map((status) => (
                                <DropdownMenuCheckboxItem key={status} checked={statuses.includes(status)} onSelect={(e) => e.preventDefault()}
                                    onCheckedChange={(on) => setStatuses((current) => (on ? [...current, status] : current.filter((s) => s !== status)))}>
                                    {TASK_STATUS_LABEL[status]}
                                </DropdownMenuCheckboxItem>
                            ))}
                            {statuses.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setStatuses([])}>Any status</DropdownMenuItem></>}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
                <Segmented label="Layout" value={layout} options={LAYOUTS} onChange={chooseLayout} />
                {writable && <Button size="sm" onClick={() => setCreating(true)}><Plus className="size-3.5" />New task</Button>}
            </div>

            {loaded && tasks.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-1 px-8 pb-16 text-center">
                    <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground"><ListTodo className="size-5" /></span>
                    <p className="mt-3 text-base font-medium">No tasks in {spaceLabel} yet</p>
                    <p className="max-w-sm text-base text-muted-foreground">A task is a piece of work a member asks for here, of a person or an agent: who has it, where it stands, and what came of it.</p>
                    {writable && <Button size="sm" className="mt-3" onClick={() => setCreating(true)}><Plus className="size-3.5" />New task</Button>}
                </div>
            ) : layout === 'columns' ? (
                <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-5 pb-4">
                    {TASK_COLUMNS.map((column) => (
                        <section key={column.id} aria-label={column.label} data-drop={dropOn === column.id}
                            className="space-task-column flex min-h-0 min-w-[184px] flex-1 basis-0 flex-col rounded-xl bg-muted/50 transition-colors"
                            {...(writable ? {
                                onDragOver: (event: React.DragEvent) => { if (dragged.current) { event.preventDefault(); if (dropOn !== column.id) setDropOn(column.id) } },
                                onDragLeave: (event: React.DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOn((current) => (current === column.id ? null : current)) },
                                onDrop: (event: React.DragEvent) => { event.preventDefault(); drop(column.id) },
                            } : {})}>
                            <h3 className="flex shrink-0 items-center gap-2 px-3 pb-1.5 pt-2.5 text-sm font-semibold">
                                <span aria-hidden="true" className="space-task-dot" data-status={column.id} />
                                {column.label}
                                <span className="font-normal tabular-nums text-muted-foreground">{columns[column.id].length}</span>
                            </h3>
                            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                                {columns[column.id].map(tile)}
                                {columns[column.id].length === 0 && <p className="px-1 py-3 text-sm text-muted-foreground">{column.id === 'done' ? 'Nothing finished yet.' : 'Nothing here.'}</p>}
                            </div>
                        </section>
                    ))}
                </div>
            ) : layout === 'done' ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
                    <div className="mx-auto w-full max-w-3xl">
                        {log.length === 0 && <p className="px-1 py-8 text-base text-muted-foreground">{assignee === 'all' ? 'Nothing is finished here yet. A task shows up here when it is done or cancelled, with what came of it.' : 'Nothing finished matches this filter.'}</p>}
                        {log.map((group) => (
                            <section key={group.day} aria-label={group.day} className="mb-5">
                                <h3 className="mb-1.5 px-1 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{group.day}</h3>
                                <ul className="rounded-xl border border-border bg-background">
                                    {group.tasks.map((task) => <TaskDoneEntry key={task.id} task={task} onOpen={() => onOpenTask(task.id)} />)}
                                </ul>
                            </section>
                        ))}
                    </div>
                </div>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-4">
                    {shown.length === 0
                        ? <p className="px-1 py-8 text-base text-muted-foreground">No task matches these filters.</p>
                        : (
                            <ul aria-label="Tasks" className={cn('rounded-xl border border-border bg-background')}>
                                {shown.map((task) => (
                                    <TaskRow key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.id)} taking={taking === task.id}
                                        {...(writable ? { onTake: () => void take(task) } : {})} />
                                ))}
                            </ul>
                        )}
                </div>
            )}

            {moves.dialog}
            {creating && (
                <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} tasks={tasks} refs={refs}
                    onClose={() => setCreating(false)} onCreate={create} />
            )}
        </div>
    )
}
