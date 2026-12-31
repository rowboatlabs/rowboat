import { useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Pressable } from '@/components/kit/button'
import { Count } from '@/components/kit/badge'
import { List } from '@/components/kit/list'
import { EmptyState, SectionTitle } from '@/components/kit/page'
import { TaskDoneEntry, TaskRow, TaskStatusGlyph, TaskTile, finishedDay } from '@/components/spaces/task-card'
import { FOLDED_KEY, store, stored, type TasksLayout } from '@/components/spaces/task-layout'
import { getTaskColumns, doneLog, groupTasks, type TaskColumnId } from '@/lib/spaces-tasks'
import { useI18n } from '@/i18n'

// The three views of a page of tasks: the Board by status, the List grouped
// by status, and the Done log. They were the body of a space's Tasks tab
// (space-tasks-view.tsx, 2026-12-01); since 2026-12-20 the Activity page's
// Tasks tab draws the same ones over every space (Arjun in rowboat, "common
// cal and tasks": "shouldn't the tasks show the same set of things you can do
// in the task view in a channel"), so the two cannot drift apart. The page
// around them (title, layout switch, Mine, the task's sheet) is the caller's.
// Across spaces a task says where it is (`where`), and whether the reader may
// change it is asked per task, since it follows the task's own space.

type Task = spaces.Task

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

export function TaskViews({ layout, tasks, refs, mine, selectedId, mayWrite, onOpen, onTake, taking, onMove, where }: {
    layout: TasksLayout
    /** The tasks to draw: the caller has already narrowed them (Mine). */
    tasks: readonly Task[]
    refs: readonly spaces.TaskRefInfo[]
    /** Narrowed to the reader's own: only the empty lines differ. */
    mine: boolean
    /** The task open in the sheet beside the views. */
    selectedId?: string | undefined
    /** A member of the task's space, which is not archived: everyone else reads. */
    mayWrite: (task: Task) => boolean
    onOpen: (task: Task) => void
    onTake: (task: Task) => void
    /** The id of the task being taken. */
    taking: string | null
    /** A status picked from a row, or a card dropped on a column: the caller's moves ask for the words a change needs. */
    onMove: (task: Task, status: spaces.TaskStatus) => void
    /** Where a task is, on a page of several spaces' tasks: "#launch". */
    where?: (task: Task) => ReactNode
}) {
    const { t } = useI18n()
    const taskColumns = getTaskColumns()
    const [folded, setFolded] = useState<Partial<Record<TaskColumnId, boolean>>>(() => stored(FOLDED_KEY, (raw) => {
        try { return raw ? JSON.parse(raw) as Partial<Record<TaskColumnId, boolean>> : { done: true } } catch { return { done: true } }
    }))
    const [dropOn, setDropOn] = useState<TaskColumnId | null>(null)
    const dragged = useRef<string | null>(null)
    const toggleGroup = (group: TaskColumnId) => setFolded((current) => {
        const next = { ...current, [group]: !current[group] }
        store(FOLDED_KEY, JSON.stringify(next))
        return next
    })
    const columns = useMemo(() => groupTasks(tasks), [tasks])
    const log = useMemo(() => doneLog(tasks, (stamp) => finishedDay(stamp)), [tasks])
    // A page where the reader can write to nothing has nothing to drop on.
    const droppable = useMemo(() => tasks.some(mayWrite), [tasks, mayWrite])

    const tile = (task: Task) => {
        const writable = mayWrite(task)
        return (
            <TaskTile key={task.id} task={task} refs={refs} onOpen={() => onOpen(task)} taking={taking === task.id} selected={task.id === selectedId}
                {...(where ? { where: where(task) } : {})}
                {...(writable ? { onTake: () => onTake(task) } : {})}
                {...(writable ? {
                    drag: {
                        onDragStart: (event) => { dragged.current = task.id; event.dataTransfer.setData(DRAG_TYPE, task.id); event.dataTransfer.effectAllowed = 'move' },
                        onDragEnd: () => { dragged.current = null; setDropOn(null) },
                    },
                } : {})} />
        )
    }
    const drop = (column: TaskColumnId) => {
        const task = tasks.find((t) => t.id === dragged.current)
        dragged.current = null
        setDropOn(null)
        // The same path as the status control: a status that needs words asks for them, and Harbor's rules hold.
        if (task) onMove(task, DROP_STATUS[column])
    }

    if (layout === 'board') return (
        <div className="flex min-h-0 flex-1 gap-4 overflow-x-auto">
            {taskColumns.map((column) => (
                // No wash under a column (2026-12-13): the cards' hairlines are the structure; the column lights only as a drop target.
                <section key={column.id} aria-label={column.label} data-drop={dropOn === column.id}
                    className="space-task-column flex min-h-0 min-w-44 flex-1 basis-0 flex-col rounded-xl"
                    {...(droppable ? {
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
                        {columns[column.id].length === 0 && <p className="px-1 py-2 text-xs text-muted-foreground">{column.id === 'done' ? t('tasks.nothingFinishedYet') : t('tasks.noTasks')}</p>}
                    </div>
                </section>
            ))}
        </div>
    )
    if (layout === 'done') return (
        <div className="@container">
            {log.length === 0 && (mine
                ? <EmptyState title={t('tasks.nothingMineFinished')} />
                : <EmptyState title={t('tasks.nothingHereFinished')}>{t('tasks.nothingHereFinishedBody')}</EmptyState>)}
            {log.map((group) => (
                <section key={group.day} aria-label={group.day}>
                    <GroupBand label={group.day} count={group.tasks.length} />
                    <List variant="plain" className="space-task-rows">
                        {group.tasks.map((task) => <TaskDoneEntry key={task.id} task={task} onOpen={() => onOpen(task)} {...(where ? { where: where(task) } : {})} />)}
                    </List>
                </section>
            ))}
        </div>
    )
    return (
        <div>
            {mine && tasks.length === 0 && <EmptyState title={t('tasks.nothingMineHere')} />}
            {LIST_GROUPS.map((group) => {
                const items = columns[group]
                if (items.length === 0) return null
                const open = !folded[group]
                const label = taskColumns.find((c) => c.id === group)!.label
                return (
                    <section key={group} aria-label={label}>
                        <GroupBand label={label} count={items.length} open={open} onToggle={() => toggleGroup(group)} />
                        {open && (
                            <List variant="plain" aria-label={t('tasks.groupTasksAria', { label })} className="space-task-rows">
                                {items.map((task) => (
                                    <TaskRow key={task.id} task={task} refs={refs} onOpen={() => onOpen(task)} taking={taking === task.id} selected={task.id === selectedId}
                                        {...(where ? { where: where(task) } : {})}
                                        {...(mayWrite(task) ? { onTake: () => onTake(task), onStatus: (status: spaces.TaskStatus) => onMove(task, status) } : {})} />
                                ))}
                            </List>
                        )}
                    </section>
                )
            })}
        </div>
    )
}
