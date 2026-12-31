import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, ListTodo, MessageSquare } from 'lucide-react'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useSpaceNames } from '@/hooks/use-spaces'
import { useOrgRoster, useSpaceRosters } from '@/hooks/use-space-members'
import { Button, IconButton } from '@/components/kit/button'
import { EmptyState, LoadingState, Page, SectionTitle } from '@/components/kit/page'
import { Segmented } from '@/components/kit/segmented'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { useTaskMoves } from '@/components/spaces/task-actions'
import { useTakeTask } from '@/components/spaces/task-card'
import { getTaskLayouts, LAYOUT_KEY, store, storedLayout, type TasksLayout } from '@/components/spaces/task-layout'
import { TaskView } from '@/components/spaces/task-view'
import { TaskViews } from '@/components/spaces/task-views'
import { memberLabel } from '@/lib/spaces-direct'
import { readFinishedFrom, useAllTasks, useMyTasks, type TaskScope } from '@/lib/spaces-my-tasks'
import { TASK_PERIODS, getTaskPeriods, periodRange, periodTitle, shiftPeriod, taskInPeriod, type TaskPeriod } from '@/lib/spaces-task-period'
import { useLatestTasks, useTaskRefs } from '@/lib/spaces-tasks'
import { useI18n, type MessageKey } from '@/i18n'

/**
 * Tasks across the server: the Activity page's Tasks tab (2026-12-19, "common
 * cal and tasks" in rowboat), which was the My tasks page (2026-12-01).
 *
 * The same page as a space's Tasks tab since 2026-12-20 (Arjun in rowboat:
 * "shouldn't the tasks show the same set of things you can do in the task
 * view in a channel? … at least the vertical view, and also not filtering
 * for just what is not done"). It had been a flat list of open tasks grouped
 * by space, which opened a task by leaving for its space. Now it is the
 * Board, the List and the Done log (task-views.tsx, the views a space's tab
 * draws), over every space you are in: a card is dragged between columns, a
 * status changed or a task taken in place, and a task opens in the sheet
 * beside the views. Each card says which space it is in.
 *
 * Everyone | Mine, opening on Everyone (2026-12-20, Arjun: "make everyone
 * the default view"): the page is for seeing the whole team's work at once,
 * and a space's own tab opens on everyone's too. It had opened on Mine.
 * Mine is what is yours to do or to review, as a space's Mine is. Harbor decides both lists (myTasks, allTasks); finished tasks come
 * for the last FINISHED_DAYS (lib/spaces-my-tasks.ts).
 *
 * All | Month | Week | Day (2026-12-20, Arjun: "add week, month, day option
 * just like calendar"), with the calendar's Today and arrows: a period shows
 * what was finished in it and what stood open (lib/spaces-task-period.ts).
 * The tab opens on this week (Arjun: "make the week, the default"). Next
 * stops at today's period (Arjun: "disable the right arrow after the
 * current month"): nothing is finished in a period to come, so one would
 * show an empty Done beside the open tasks already on the page.
 *
 * Not here: New task, which needs a space picked first; it is one click away
 * in the space's own tab. A task's thread is drawn by a space's pane, so the
 * sheet links to it instead of holding it.
 */
const NO_ONE_HERE: ReadonlySet<string> = new Set()
const NO_MEMBERS: readonly spaces.Member[] = []
/** Mine or Everyone, as last chosen on this device. */
const SCOPE_KEY = 'rowboat:spaces:activity-tasks-scope'

function storedScope(): TaskScope {
    try {
        return localStorage.getItem(SCOPE_KEY) === 'mine' ? 'mine' : 'all'
    } catch { /* storage is off: Everyone */ }
    return 'all'
}

/** The kind of period last chosen, kept on the device; this week until one is (2026-12-20, Arjun: "make the week, the default"). The period itself is not kept: the tab opens on today's. */
const PERIOD_KEY = 'rowboat:spaces:activity-tasks-period'

function storedPeriod(): TaskPeriod {
    try {
        const stored = localStorage.getItem(PERIOD_KEY)
        if (TASK_PERIODS.some((p) => p.value === stored)) return stored as TaskPeriod
    } catch { /* storage is off: Week */ }
    return 'week'
}

const EMPTY_KEYS: Record<TaskScope, { title: MessageKey; body: MessageKey }> = {
    mine: { title: 'tasks.emptyMineTitle', body: 'tasks.emptyMineBody' },
    all: { title: 'tasks.emptyAllTitle', body: 'tasks.emptyAllBody' },
}

export function ActivityTasks({ org, active = true, tabs, onOpenTask, onOpenThread }: {
    org: OrgWithSpaces
    active?: boolean
    /** The Activity page's tabs (ActivityTabs). */
    tabs?: ReactNode
    /** A task this page does not hold (one a task here names, in a space's older history): opened in its own space's Tasks tab. */
    onOpenTask: (spaceId: string, taskId: string) => void
    /** A task's thread, in its space. */
    onOpenThread: (spaceId: string, rootMessageId: string) => void
}) {
    const { t } = useI18n()
    const [scope, setScope] = useState<TaskScope>(storedScope)
    const [layout, setLayout] = useState<TasksLayout>(storedLayout)
    const [open, setOpen] = useState<spaces.TaskRef | null>(null)
    const [period, setPeriod] = useState<TaskPeriod>(storedPeriod)
    /** A moment in the period shown. */
    const [at, setAt] = useState(() => new Date())
    const range = useMemo(() => periodRange(period, at), [period, at])
    // Today's period: there is nothing after it to step to. "Now" is when the tab opened or Today was last pressed.
    const [now, setNow] = useState(() => new Date())
    const atLatest = !range || range.end.getTime() > now.getTime()
    const mine = useMyTasks(active ? org.id : null)
    const all = useAllTasks(active ? org.id : null)
    const refs = useTaskRefs(org.id)
    const selfId = org.memberId

    // What Harbor listed: everyone's, and yours, which may hold a task the first left out (it lists at most 500).
    const listed = useMemo(() => {
        const seen = new Set(all.tasks.map((t) => t.id))
        return [...all.tasks, ...mine.tasks.filter((t) => !seen.has(t.id))]
    }, [all.tasks, mine.tasks])
    // Each as the store has it now, so a card moved here, or by anyone, moves at once.
    const tasks = useLatestTasks(org.id, listed)
    // Mine: what is yours to do or to check, as a space's Mine is.
    const whose = useMemo(() => (scope === 'mine' ? tasks.filter((t) => t.assignee === selfId || t.reviewer === selfId) : tasks), [tasks, scope, selfId])
    const shown = useMemo(() => (range ? whose.filter((t) => taskInPeriod(t, range)) : whose), [whose, range])
    // A period before what the list holds of finished tasks: ask for them from its start.
    useEffect(() => {
        if (active && range) readFinishedFrom(org.id, range.start)
    }, [active, org.id, range])
    const loaded = all.loaded && mine.loaded

    const rooms = useMemo(() => new Map([...org.spaces, ...org.directs].map((s) => [s.id, s])), [org.spaces, org.directs])
    const directs = useMemo(() => new Set(org.directs.map((s) => s.id)), [org.directs])
    const spaceNames = useSpaceNames(org.id)
    const labelOf = useCallback((spaceId: string) => {
        const name = spaceNames.get(spaceId) ?? 'A space'
        return directs.has(spaceId) ? name : `#${name}`
    }, [spaceNames, directs])
    const roster = useOrgRoster(org.id, useMemo(() => org.spaces.map((s) => s.id), [org.spaces]))
    const memberNames = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    // Who a task can be given to is its own space's members: asked for the spaces that have tasks here.
    const taskSpaces = useMemo(() => [...new Set(tasks.map((t) => t.spaceId))].sort(), [tasks])
    const rosters = useSpaceRosters(org.id, taskSpaces)
    const membersOf = useCallback((spaceId: string) => rosters.get(spaceId) ?? NO_MEMBERS, [rosters])
    // A member of a space that is not archived writes; every space listed here is one you are in.
    const mayWrite = useCallback((task: spaces.Task) => { const space = rooms.get(task.spaceId); return !!space && !space.archived }, [rooms])
    const refsOf = useMemo(() => ({ orgId: org.id, orgAddress: org.address, spaceId: '' }), [org.id, org.address])

    const { take, taking } = useTakeTask(org.id)
    const moves = useTaskMoves({ orgId: org.id, members: (task) => membersOf(task.spaceId), selfMemberId: selfId })

    const chooseScope = (next: TaskScope) => {
        setScope(next)
        try { localStorage.setItem(SCOPE_KEY, next) } catch { /* storage is off: the choice lasts the session */ }
    }
    // The space tabs' own key: someone who reads tasks as a list opens every page of them as a list.
    const choosePeriod = (next: TaskPeriod) => {
        setPeriod(next)
        try { localStorage.setItem(PERIOD_KEY, next) } catch { /* storage is off: the choice lasts the session */ }
    }
    const chooseLayout = (next: TasksLayout) => { setLayout(next); store(LAYOUT_KEY, next) }

    // Escape closes the sheet, unless something on top of it (a dialog, a menu, a picker) is what Escape is for.
    useEffect(() => {
        if (!open) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            const target = event.target as HTMLElement | null
            if (target?.closest('input, textarea, [contenteditable="true"]')) return
            if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return
            setOpen(null)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [open])

    const openSpace = open ? rooms.get(open.spaceId) : undefined
    const openTask = open ? tasks.find((t) => t.id === open.taskId) : undefined
    const inOpenSpace = useMemo(() => (open ? tasks.filter((t) => t.spaceId === open.spaceId) : []), [tasks, open])

    return (
        <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
            <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={selfId}>
                <SpaceRefsProvider refs={refsOf}>
                    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                        <Page label={t('tabs.activity')} title={t('tabs.activity')} tabs={tabs} className="space-tasks"
                            description={scope === 'all'
                                ? 'Everyone’s tasks, in every space you are in.'
                                : 'The tasks that are yours to do or to review, in every space you are in.'}
                            toolbar={<>
                                <Segmented label={t('tasks.whoseTasks')} value={scope} onChange={chooseScope} options={[{ value: 'all', label: t('server.inviteEveryone') }, { value: 'mine', label: t('tasks.mine') }]} />
                                {range && <>
                                    <Button variant="outline" size="sm" onClick={() => { const today = new Date(); setNow(today); setAt(today) }}>{t('time.today')}</Button>
                                    <div className="flex items-center">
                                        <IconButton variant="ghost" size="lg" label={t('common.previous')} onClick={() => setAt((shown) => shiftPeriod(period, shown, -1))}><ChevronLeft className="size-[18px]" /></IconButton>
                                        <IconButton variant="ghost" size="lg" label={t('common.next')} disabled={atLatest} onClick={() => setAt((shown) => shiftPeriod(period, shown, 1))}><ChevronRight className="size-[18px]" /></IconButton>
                                    </div>
                                    <SectionTitle aria-live="polite" className="truncate">{periodTitle(period, range)}</SectionTitle>
                                </>}
                                <div className="min-w-0 flex-1" />
                                <Segmented label={t('tasks.period')} value={period} options={getTaskPeriods()} onChange={choosePeriod} />
                                <Segmented label={t('tasks.layout')} value={layout} options={getTaskLayouts()} onChange={chooseLayout} />
                            </>}
                            body={layout === 'board' && loaded && shown.length > 0 ? 'fill' : 'scroll'}>
                            {!loaded && <LoadingState />}
                            {loaded && shown.length === 0
                                ? (range && whose.length > 0
                                    // Something to show, but not in this period: say that, not that there are no tasks.
                                    ? <EmptyState icon={<ListTodo />} title={t('tasks.nothingInPeriod', { period: periodTitle(period, range) })}>{t('tasks.nothingInPeriodBody')}</EmptyState>
                                    : <EmptyState icon={<ListTodo />} title={t(EMPTY_KEYS[scope].title)}>{t(EMPTY_KEYS[scope].body)}</EmptyState>)
                                : loaded && (
                                    // `mine` is for a space's own empty lines; here an empty page has said so already.
                                    <TaskViews layout={layout} tasks={shown} refs={refs} mine={false} selectedId={open?.taskId} mayWrite={mayWrite}
                                        onOpen={(task) => setOpen({ spaceId: task.spaceId, taskId: task.id })}
                                        onTake={(task) => void take(task)} taking={taking} onMove={moves.moveTo}
                                        where={(task) => labelOf(task.spaceId)} />
                                )}
                            {moves.dialog}
                        </Page>

                        {/* The task sheet, as beside a space's board (2026-12-13). */}
                        {open && openSpace && (
                            <aside key={open.taskId} aria-label={openTask?.title ?? t('tasks.task')}
                                className="space-task-sheet absolute top-3 right-3 bottom-3 z-20 flex w-[min(540px,calc(100%-1.5rem))] flex-col overflow-hidden">
                                <TaskView orgId={org.id} space={openSpace} spaceLabel={labelOf(open.spaceId)} members={membersOf(open.spaceId)} selfMemberId={selfId}
                                    selfIsAdmin={roster.find((m) => m.id === selfId)?.role === 'admin'} writable={!openSpace.archived}
                                    taskId={open.taskId} tasks={inOpenSpace} placement="sheet" threadFills={false} onBack={() => setOpen(null)}
                                    onOpenTask={(ref) => (tasks.some((t) => t.id === ref.taskId) ? setOpen(ref) : onOpenTask(ref.spaceId, ref.taskId))}
                                    renderThread={(rootMessageId) => (
                                        <div className="p-3">
                                            <Button variant="outline" size="sm" className="w-full justify-center" onClick={() => onOpenThread(open.spaceId, rootMessageId)}>
                                                <MessageSquare className="size-3.5" />{t('tasks.openThreadIn', { place: labelOf(open.spaceId) })}
                                            </Button>
                                        </div>
                                    )} />
                            </aside>
                        )}
                    </div>
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>
    )
}
