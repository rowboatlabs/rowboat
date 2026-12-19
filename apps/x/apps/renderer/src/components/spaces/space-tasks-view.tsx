import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ListTodo, Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, Pressable } from '@/components/kit/button'
import { Count } from '@/components/kit/badge'
import { Segmented } from '@/components/kit/segmented'
import { useTaskMoves } from '@/components/spaces/task-actions'
import { TaskDoneEntry, TaskRow, TaskStatusGlyph, TaskTile, finishedDay, useTakeTask } from '@/components/spaces/task-card'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { TaskView } from '@/components/spaces/task-view'
import { useSpaceLive } from '@/hooks/use-spaces'
import {
    TASK_COLUMNS, createTask, doneLog, groupTasks, loadSpaceTasks, useSpaceTasks, useTaskRefs,
    type TaskColumnId, type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { EmptyState, Page, SectionTitle, Spinner } from '@/components/kit/page'
import { List } from '@/components/kit/list'

// The Tasks tab (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks): who is doing what in a space, and what got done, without reading
// the whole channel. Three views of the same tasks, the Board by status, a
// List grouped by status and the Done log, and one task opened in a sheet
// beside them. The Board was called Columns until 2026-12-13, to keep the word
// for the space's whiteboard; it is Board now, as the prototype (#1668) names
// it and as people say it. Everything drawn comes from the task store, so a task taken or
// finished anywhere, by a person or an agent, moves here without asking
// Harbor again.
//
// Calmer since 2026-12-13 (the prototype merged in #1668): the header is the
// title, the views, Mine and New task; the description line and the assignee
// select went, since who has a task is its face, and the one filter people
// reach for is their own. The task no longer replaces the board: it opens as
// a sheet beside it, so the board stays where the reader left it.

type Task = spaces.Task
type TasksLayout = 'board' | 'list' | 'done'

const LAYOUTS: Array<{ value: TasksLayout; label: string }> = [
    { value: 'board', label: 'Board' },
    { value: 'list', label: 'List' },
    // The done log (2026-12-01): what got done here, with what came of it. The Done column says that it is done; this says what was.
    { value: 'done', label: 'Done' },
]
/** The view a person last chose, kept on the device, as the calendar's is: someone who reads tasks as a list opens every space's as a list. */
const LAYOUT_KEY = 'rowboat:spaces:tasks-view'
/** Mine, and the List's folded groups, kept on the device the same way. */
const MINE_KEY = 'rowboat:spaces:tasks-mine'
const FOLDED_KEY = 'rowboat:spaces:tasks-folded'

function stored<T>(key: string, read: (raw: string | null) => T): T {
    try { return read(localStorage.getItem(key)) } catch { return read(null) }
}
function store(key: string, value: string): void {
    try { localStorage.setItem(key, value) } catch { /* storage is off: the choice lasts the session */ }
}
// 'columns', the Board's name until 2026-12-13, falls through to the Board.
const storedLayout = (): TasksLayout => stored(LAYOUT_KEY, (raw) => (raw === 'list' || raw === 'done' ? raw : 'board'))

/** The List's groups, top to bottom: what needs a decision first, then the work in hand, then what is stuck, then what no one has started. Done folds away. */
const LIST_GROUPS: ReadonlyArray<TaskColumnId> = ['in_review', 'in_progress', 'blocked', 'open', 'done']

/** The status a card dropped on a column moves to. Done is the column of both ends; a drop there means done. */
const DROP_STATUS: Record<TaskColumnId, spaces.TaskStatus> = { open: 'open', in_progress: 'in_progress', blocked: 'blocked', in_review: 'in_review', done: 'done' }
const DRAG_TYPE = 'application/x-rowboat-task'

/** A heading over a List group or a Done day: the band, its count, and (in the List) the fold. */
function GroupBand({ label, count, open, onToggle }: { label: string; count: number; open?: boolean; onToggle?: () => void }) {
    const inner = <>
        <span>{label}</span>
        <Count value={count} max={999} variant="muted" size="md" />
        {onToggle && <ChevronDown aria-hidden="true" className="space-task-chevron ml-auto size-3.5 text-muted-foreground" />}
    </>
    const band = 'flex h-11 w-full items-center gap-2.5 px-3 text-left text-base font-semibold tracking-tight'
    return (
        <SectionTitle as="h3" size="sm" className="space-task-group mt-7 mb-0.5 first:mt-0" {...(onToggle ? { 'data-open': open } : {})}>
            {onToggle
                // Exception (kit/button): the group's band is the fold's button, drawn as a heading.
                ? <Pressable type="button" aria-expanded={open} onClick={onToggle} className={band}>{inner}</Pressable>
                : <span className={band}>{inner}</span>}
        </SectionTitle>
    )
}

export function SpaceTasksView({ orgId, space, spaceLabel, members, selfMemberId, selfIsAdmin = false, writable, taskId, onOpenTask, onOpenTaskIn, onOpenThread, threadRootMessage }: {
    orgId: string
    space: spaces.Space
    /** "#launch", or the other person's name in a DM. */
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    selfIsAdmin?: boolean
    /** A member of a space that is not archived: everyone else reads. */
    writable: boolean
    /** The task that is open, in the sheet beside the views. */
    taskId?: string
    /** Opens a task of this space, or closes the one open. */
    onOpenTask: (taskId?: string) => void
    /** Opens a task in any space: the one a task is part of may be elsewhere. */
    onOpenTaskIn: (ref: spaces.TaskRef) => void
    /** Opens a task's thread in the pane's thread view (2026-12-17: the task links to its thread rather than drawing it). */
    onOpenThread: (rootMessageId: string) => void
    /** A thread's root as the stream holds it, for the task's preview of its thread. */
    threadRootMessage?: (rootMessageId: string) => spaces.Message | undefined
}) {
    const tasks = useSpaceTasks(orgId, space.id)
    const refs = useTaskRefs(orgId)
    const [layout, setLayout] = useState<TasksLayout>(storedLayout)
    const [mine, setMine] = useState(() => stored(MINE_KEY, (raw) => raw === 'true'))
    const [folded, setFolded] = useState<Partial<Record<TaskColumnId, boolean>>>(() => stored(FOLDED_KEY, (raw) => {
        try { return raw ? JSON.parse(raw) as Partial<Record<TaskColumnId, boolean>> : { done: true } } catch { return { done: true } }
    }))
    const [loaded, setLoaded] = useState(false)
    const [creating, setCreating] = useState(false)
    const [dropOn, setDropOn] = useState<TaskColumnId | null>(null)
    const dragged = useRef<string | null>(null)
    const { take, taking } = useTakeTask(orgId)
    const moves = useTaskMoves({ orgId, members, selfMemberId })

    // --- reading -----------------------------------------------------------------
    const load = useMemo(() => () => {
        loadSpaceTasks(orgId, space.id).then(
            () => setLoaded(true),
            (err: unknown) => { setLoaded(true); toast.error(err instanceof Error ? err.message : 'Could not load the tasks') },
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

    // Escape closes the sheet, unless something on top of it (a dialog, a menu, a picker) is what Escape is for.
    useEffect(() => {
        if (!taskId) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            const target = event.target as HTMLElement | null
            if (target?.closest('input, textarea, [contenteditable="true"]')) return
            if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return
            onOpenTask()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [taskId, onOpenTask])

    const chooseLayout = (next: TasksLayout) => { setLayout(next); store(LAYOUT_KEY, next) }
    const toggleMine = () => setMine((on) => { store(MINE_KEY, String(!on)); return !on })
    const toggleGroup = (group: TaskColumnId) => setFolded((current) => {
        const next = { ...current, [group]: !current[group] }
        store(FOLDED_KEY, JSON.stringify(next))
        return next
    })

    // Mine: what is yours to do or to check.
    const shown = useMemo(() => (mine && selfMemberId ? tasks.filter((t) => t.assignee === selfMemberId || t.reviewer === selfMemberId) : tasks), [tasks, mine, selfMemberId])
    const columns = useMemo(() => groupTasks(shown), [shown])
    const log = useMemo(() => doneLog(shown, (stamp) => finishedDay(stamp)), [shown])
    const finished = columns.done.length

    const create = async (draft: TaskDraft) => {
        const written = await createTask(orgId, space.id, draft)
        // Harbor posted its card for the assignee: say so, or the message appears in the stream unexplained.
        toast.success(written.message ? `Task created · posted in ${spaceLabel}` : 'Task created')
    }

    const tile = (task: Task) => (
        <TaskTile key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.id)} taking={taking === task.id} selected={task.id === taskId}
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
    const nothingMine = mine && shown.length === 0

    // The page every tab is (2026-12-10, "pages look the same"): the board fills
    // the column; the list and the log scroll as a page does.
    return (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <Page title="Tasks" count={layout === 'done' ? finished : shown.length} className="space-tasks"
                actions={<>
                    {!loaded && <Spinner size="sm" label="Loading" className="text-muted-foreground" />}
                    <Segmented label="Layout" value={layout} options={LAYOUTS} onChange={chooseLayout} />
                    {selfMemberId && <Button variant="ghost" size="sm" aria-pressed={mine} tooltip="Assigned to you, or yours to review" onClick={toggleMine}>Mine</Button>}
                    {writable && <Button size="sm" onClick={() => setCreating(true)}><Plus className="size-3.5" />New task</Button>}
                </>}
                body={layout === 'board' || (loaded && tasks.length === 0) ? 'fill' : 'scroll'}>
                {loaded && tasks.length === 0 ? (
                    // A space with no tasks yet (2026-12-14, "redesign the no tasks page" in rowboat):
                    // the board's own empty columns, so the page already has the shape it
                    // will have, with one quiet line at its centre and the first task's place
                    // in To do. It had been the kit's left-aligned empty state with a second
                    // New task button under the header's.
                    <div className="relative flex min-h-[420px] min-w-0 flex-1 gap-4 overflow-hidden">
                        {TASK_COLUMNS.map((column, i) => (
                            <section key={column.id} aria-label={column.label} className="flex min-h-0 min-w-44 flex-1 basis-0 flex-col">
                                <SectionTitle as="h3" size="sm" className="mx-1 my-1.5 flex shrink-0 items-center">
                                    <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                                        <TaskStatusGlyph status={column.id} />
                                        {column.label}
                                        <span className="tabular-nums">0</span>
                                    </span>
                                </SectionTitle>
                                <div className="flex flex-col gap-2 pt-1.5">
                                    {i === 0 && writable ? (
                                        /* Exception: the dashed tile is a task card's place on the board, not a button's look. */
                                        <Pressable onClick={() => setCreating(true)}
                                            className="space-task-ghost flex h-[76px] items-center justify-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
                                            <Plus className="size-3.5" />New task
                                        </Pressable>
                                    ) : (
                                        <div aria-hidden="true" className="space-task-ghost h-[76px] opacity-60" />
                                    )}
                                </div>
                            </section>
                        ))}
                        <div className="pointer-events-none absolute inset-x-0 top-[30%] flex flex-col items-center px-6 text-center">
                            <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><ListTodo className="size-5" /></span>
                            <p className="mt-3 text-base font-medium text-foreground">No tasks in {spaceLabel} yet</p>
                            <p className="mt-1 max-w-sm text-sm text-muted-foreground">Ask a person or an agent for a piece of work here. Its card lands on this board and moves as it gets done.</p>
                        </div>
                    </div>
                ) : layout === 'board' ? (
                    <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto">
                        {TASK_COLUMNS.map((column) => (
                            // No wash under a column (2026-12-13): the cards' hairlines are the structure; the column lights only as a drop target.
                            <section key={column.id} aria-label={column.label} data-drop={dropOn === column.id}
                                className="space-task-column flex min-h-0 min-w-44 flex-1 basis-0 flex-col rounded-xl"
                                {...(writable ? {
                                    onDragOver: (event: React.DragEvent) => { if (dragged.current) { event.preventDefault(); if (dropOn !== column.id) setDropOn(column.id) } },
                                    onDragLeave: (event: React.DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOn((current) => (current === column.id ? null : current)) },
                                    onDrop: (event: React.DragEvent) => { event.preventDefault(); drop(column.id) },
                                } : {})}>
                                <SectionTitle as="h3" size="sm" className="mx-1 my-1.5 flex shrink-0 items-center">
                                    <span className="flex items-center gap-2 text-sm font-medium">
                                        <TaskStatusGlyph status={column.id} />
                                        {column.label}
                                        <span className="tabular-nums text-muted-foreground">{columns[column.id].length}</span>
                                    </span>
                                </SectionTitle>
                                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pt-1.5 pb-2">
                                    {columns[column.id].map(tile)}
                                    {columns[column.id].length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{column.id === 'done' ? 'Nothing finished yet' : 'No tasks'}</p>}
                                </div>
                            </section>
                        ))}
                    </div>
                ) : layout === 'done' ? (
                    <div className="@container">
                        {log.length === 0 && (mine
                            ? <EmptyState title="Nothing of yours is finished here yet" />
                            : <EmptyState title="Nothing is finished here yet">A task shows up here when it is done or cancelled, with what came of it.</EmptyState>)}
                        {log.map((group) => (
                            <section key={group.day} aria-label={group.day}>
                                <GroupBand label={group.day} count={group.tasks.length} />
                                <List variant="plain" className="space-task-rows">
                                    {group.tasks.map((task) => <TaskDoneEntry key={task.id} task={task} onOpen={() => onOpenTask(task.id)} />)}
                                </List>
                            </section>
                        ))}
                    </div>
                ) : (
                    <div>
                        {nothingMine && <EmptyState title="Nothing here is yours to do or to review" />}
                        {LIST_GROUPS.map((group) => {
                            const items = columns[group]
                            if (items.length === 0) return null
                            const open = !folded[group]
                            const label = TASK_COLUMNS.find((c) => c.id === group)!.label
                            return (
                                <section key={group} aria-label={label}>
                                    <GroupBand label={label} count={items.length} open={open} onToggle={() => toggleGroup(group)} />
                                    {open && (
                                        <List variant="plain" aria-label={`${label} tasks`} className="space-task-rows">
                                            {items.map((task) => (
                                                <TaskRow key={task.id} task={task} refs={refs} onOpen={() => onOpenTask(task.id)} taking={taking === task.id} selected={task.id === taskId}
                                                    {...(writable ? { onTake: () => void take(task), onStatus: (status: spaces.TaskStatus) => moves.moveTo(task, status) } : {})} />
                                            ))}
                                        </List>
                                    )}
                                </section>
                            )
                        })}
                    </div>
                )}

                {moves.dialog}
                {creating && (
                    <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} tasks={tasks} refs={refs}
                        onClose={() => setCreating(false)} onCreate={create} />
                )}
            </Page>

            {/* The task sheet (2026-12-13): beside the board, which stays in view; on a narrow pane it covers most of it. */}
            {taskId && (
                <aside key={taskId} aria-label={tasks.find((t) => t.id === taskId)?.title ?? 'Task'}
                    className="space-task-sheet absolute top-3 right-3 bottom-3 z-20 flex w-[min(540px,calc(100%-1.5rem))] flex-col overflow-hidden">
                    <TaskView orgId={orgId} space={space} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} selfIsAdmin={selfIsAdmin} writable={writable}
                        taskId={taskId} tasks={tasks} placement="sheet" onBack={() => onOpenTask()}
                        onOpenTask={(ref) => (ref.spaceId === space.id ? onOpenTask(ref.taskId) : onOpenTaskIn(ref))}
                        onOpenThread={onOpenThread} {...(threadRootMessage ? { threadRootMessage } : {})} />
                </aside>
            )}
        </div>
    )
}
