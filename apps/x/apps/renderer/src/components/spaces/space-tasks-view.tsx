import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListTodo, Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, Pressable } from '@/components/kit/button'
import { Segmented } from '@/components/kit/segmented'
import { useTaskMoves } from '@/components/spaces/task-actions'
import { TaskStatusGlyph, useTakeTask } from '@/components/spaces/task-card'
import { getTaskLayouts, LAYOUT_KEY, MINE_KEY, store, stored, storedLayout, type TasksLayout } from '@/components/spaces/task-layout'
import { TaskViews } from '@/components/spaces/task-views'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { TaskView } from '@/components/spaces/task-view'
import { useSpaceLive } from '@/hooks/use-spaces'
import {
    getTaskColumns, createTask, groupTasks, loadSpaceTasks, useSpaceTasks, useTaskRefs,
    type TaskDraft,
} from '@/lib/spaces-tasks'
import { toast } from '@/components/kit/toast'
import { Page, SectionTitle, Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// The Tasks tab (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks): who is doing what in a space, and what got done, without reading
// the whole channel. Three views of the same tasks, the Board by status, a
// List grouped by status and the Done log, and one task opened in a sheet
// beside them. The Board was called Columns until 2026-12-13, to keep the word
// for the space's whiteboard; it is Board now, as the prototype (#1668) names
// it and as people say it. Everything drawn comes from the task store, so a task taken or
// finished anywhere, by a person or an agent, moves here without asking
// Harbor again. The three views themselves are TaskViews (task-views.tsx,
// 2026-12-20), which the Activity page's Tasks tab draws across spaces too.
//
// Calmer since 2026-12-13 (the prototype merged in #1668): the header is the
// title, the views, Mine and New task; the description line and the assignee
// select went, since who has a task is its face, and the one filter people
// reach for is their own. The task no longer replaces the board: it opens as
// a sheet beside it, so the board stays where the reader left it.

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
    /** The task that is open, in the sheet beside the views. */
    taskId?: string
    /** Opens a task of this space, or closes the one open. */
    onOpenTask: (taskId?: string) => void
    /** Opens a task in any space: the one a task is part of may be elsewhere. */
    onOpenTaskIn: (ref: spaces.TaskRef) => void
    /** The task's thread, drawn by the pane, which holds what a thread needs. */
    renderThread: (rootMessageId: string, taskId: string) => ReactNode
}) {
    const { t } = useI18n()
    const tasks = useSpaceTasks(orgId, space.id)
    const refs = useTaskRefs(orgId)
    const [layout, setLayout] = useState<TasksLayout>(storedLayout)
    const [mine, setMine] = useState(() => stored(MINE_KEY, (raw) => raw === 'true'))
    const [loaded, setLoaded] = useState(false)
    const [creating, setCreating] = useState(false)
    const { take, taking } = useTakeTask(orgId)
    const moves = useTaskMoves({ orgId, members, selfMemberId })

    // --- reading -----------------------------------------------------------------
    const load = useMemo(() => () => {
        loadSpaceTasks(orgId, space.id).then(
            () => setLoaded(true),
            (err: unknown) => { setLoaded(true); toast.error(err instanceof Error ? err.message : t('tasks.loadFailed')) },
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

    const mayWrite = useCallback(() => writable, [writable])
    const chooseLayout = (next: TasksLayout) => { setLayout(next); store(LAYOUT_KEY, next) }
    const toggleMine = () => setMine((on) => { store(MINE_KEY, String(!on)); return !on })

    // Mine: what is yours to do or to check.
    const shown = useMemo(() => (mine && selfMemberId ? tasks.filter((t) => t.assignee === selfMemberId || t.reviewer === selfMemberId) : tasks), [tasks, mine, selfMemberId])
    const columns = useMemo(() => groupTasks(shown), [shown])
    const finished = columns.done.length

    const create = async (draft: TaskDraft) => {
        const written = await createTask(orgId, space.id, draft)
        // Harbor posted its card for the assignee: say so, or the message appears in the stream unexplained.
        toast.success(written.message ? t('tasks.createdPosted', { place: spaceLabel }) : t('tasks.created'))
    }

    // The page every tab is (2026-12-10, "pages look the same"): the board fills
    // the column; the list and the log scroll as a page does.
    return (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <Page title={t('tabs.tasks')} count={layout === 'done' ? finished : shown.length} className="space-tasks"
                actions={<>
                    {!loaded && <Spinner size="sm" label={t('common.loading')} className="text-muted-foreground" />}
                    <Segmented label={t('tasks.layout')} value={layout} options={getTaskLayouts()} onChange={chooseLayout} />
                    {selfMemberId && <Button variant="ghost" size="sm" aria-pressed={mine} tooltip={t('tasks.mineTooltip')} onClick={toggleMine}>{t('tasks.mine')}</Button>}
                    {writable && <Button size="sm" onClick={() => setCreating(true)}><Plus className="size-3.5" />{t('tasks.newTask')}</Button>}
                </>}
                body={layout === 'board' || (loaded && tasks.length === 0) ? 'fill' : 'scroll'}>
                {loaded && tasks.length === 0 ? (
                    // A space with no tasks yet (2026-12-14, "redesign the no tasks page" in rowboat):
                    // the board's own empty columns, so the page already has the shape it
                    // will have, with one quiet line at its centre and the first task's place
                    // in To do. It had been the kit's left-aligned empty state with a second
                    // New task button under the header's.
                    <div className="relative flex min-h-[420px] min-w-0 flex-1 gap-4 overflow-hidden">
                        {getTaskColumns().map((column, i) => (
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
                                            <Plus className="size-3.5" />{t('tasks.newTask')}
                                        </Pressable>
                                    ) : (
                                        <div aria-hidden="true" className="space-task-ghost h-[76px] opacity-60" />
                                    )}
                                </div>
                            </section>
                        ))}
                        <div className="pointer-events-none absolute inset-x-0 top-[30%] flex flex-col items-center px-6 text-center">
                            <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground"><ListTodo className="size-5" /></span>
                            <p className="mt-3 text-base font-medium text-foreground">{t('tasks.emptySpaceTitle', { place: spaceLabel })}</p>
                            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{t('tasks.emptySpaceBody')}</p>
                        </div>
                    </div>
                ) : (
                    <TaskViews layout={layout} tasks={shown} refs={refs} mine={mine} selectedId={taskId} mayWrite={mayWrite}
                        onOpen={(task) => onOpenTask(task.id)} onTake={(task) => void take(task)} taking={taking} onMove={moves.moveTo} />
                )}

                {moves.dialog}
                {creating && (
                    <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} tasks={tasks} refs={refs}
                        onClose={() => setCreating(false)} onCreate={create} />
                )}
            </Page>

            {/* The task sheet (2026-12-13): beside the board, which stays in view; on a narrow pane it covers most of it. */}
            {taskId && (
                <aside key={taskId} aria-label={tasks.find((t) => t.id === taskId)?.title ?? t('tasks.task')}
                    className="space-task-sheet absolute top-3 right-3 bottom-3 z-20 flex w-[min(540px,calc(100%-1.5rem))] flex-col overflow-hidden">
                    <TaskView orgId={orgId} space={space} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} selfIsAdmin={selfIsAdmin} writable={writable}
                        taskId={taskId} tasks={tasks} placement="sheet" onBack={() => onOpenTask()}
                        onOpenTask={(ref) => (ref.spaceId === space.id ? onOpenTask(ref.taskId) : onOpenTaskIn(ref))} renderThread={renderThread} />
                </aside>
            )}
        </div>
    )
}
