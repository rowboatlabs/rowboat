import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

const readFinishedFrom = vi.hoisted(() => vi.fn())
const lists = vi.hoisted(() => ({ mine: { tasks: [] as unknown[], loaded: true }, all: { tasks: [] as unknown[], loaded: true } }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/lib/spaces-my-tasks', async (orig) => ({ ...(await orig<typeof import('@/lib/spaces-my-tasks')>()), useMyTasks: () => lists.mine, useAllTasks: () => lists.all, readFinishedFrom }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceLive: () => {}, useSpaceNames: () => new Map([['S1', 'launch'], ['S2', 'docs'], ['D1', 'Gagan']]) }))
const roster = vi.hoisted(() => [{ id: 'me', displayName: 'Arjun', kind: 'human', role: 'member' }, { id: 'gagan', displayName: 'Gagan', kind: 'human', role: 'member' }])
vi.mock('@/hooks/use-space-members', () => ({
    useOrgRoster: () => roster,
    useSpaceRosters: (_org: string, ids: string[]) => new Map(ids.map((id) => [id, roster])),
}))
// The task view has its own tests; here it only has to be what opens, for the right space.
vi.mock('./task-view', () => ({
    TaskView: ({ taskId, spaceLabel, writable, onBack, renderThread }: { taskId: string; spaceLabel: string; writable: boolean; onBack: () => void; renderThread: (root: string, taskId: string) => React.ReactNode }) => (
        <div data-testid="task-view">{taskId} in {spaceLabel} {writable ? 'writable' : 'read-only'}<button type="button" onClick={onBack}>back</button>{renderThread('ROOT', taskId)}</div>
    ),
}))

import type React from 'react'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { ActivityTasks } from './activity-tasks'

// The Activity page's Tasks tab (2026-12-19; My tasks, 2026-12-01): since
// 2026-12-20 a space's Tasks tab over every space, with its three views,
// finished tasks, and changes made in place.

const org = { id: 'org', memberId: 'me', address: 'org.test', name: 'Org', spaces: [{ id: 'S1' }, { id: 'S2' }, { id: 'S3', archived: true }], directs: [{ id: 'D1' }], directLabels: {} } as unknown as OrgWithSpaces
const task = (id: string, spaceId: string, patch: Partial<spaces.Task> = {}): spaces.Task => ({
    id, spaceId, title: `Task ${id}`, status: 'in_progress', assignee: 'me', waitsOn: [], outputs: [],
    createdBy: { memberId: 'gagan', actingMode: 'direct' }, createdAt: '2026-12-01T10:00:00.000Z', ...patch,
})
const a = task('a', 'S1')
const g = task('g', 'S2', { assignee: 'gagan' })
const open = task('n', 'S2', { status: 'open', assignee: undefined })
const review = task('r', 'D1', { status: 'in_review', assignee: 'gagan', reviewer: 'me' })
const done = task('d', 'S2', { status: 'done', assignee: 'gagan', result: 'Shipped it', finishedAt: '2026-12-02T10:00:00.000Z' })
const shelved = task('s', 'S3', { assignee: 'gagan' })

const invoke = vi.fn(async (channel: string, args: Record<string, unknown>): Promise<unknown> => {
    const all = lists.all.tasks as spaces.Task[]
    if (channel === 'spaces:takeTask') return { task: { ...all.find((t) => t.id === args.taskId)!, assignee: 'me', status: 'in_progress', updatedAt: '2026-12-03T10:00:00.000Z' }, taken: true }
    if (channel === 'spaces:updateTask') return { task: { ...all.find((t) => t.id === args.taskId)!, status: args.status, updatedAt: '2026-12-03T11:00:00.000Z' } }
    throw new Error(`unexpected ${channel}`)
})
const [onOpenTask, onOpenThread] = [vi.fn(), vi.fn()]
const mount = () => render(<ActivityTasks org={org} tabs={<nav>the tabs</nav>} onOpenTask={onOpenTask} onOpenThread={onOpenThread} />)
const column = (name: string) => screen.getByRole('region', { name })
const titles = (within_: HTMLElement) => within(within_).queryAllByRole('button').map((b) => b.textContent).filter((t) => t?.startsWith('Task '))
const onlyMine = () => fireEvent.click(screen.getByRole('button', { name: 'Mine' }))

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    window.localStorage.clear()
    // Every period at once, so these tasks' dates do not matter; the periods have a test of their own.
    window.localStorage.setItem('rowboat:spaces:activity-tasks-period', 'all')
    onOpenTask.mockClear()
    onOpenThread.mockClear()
    invoke.mockClear()
    lists.mine = { loaded: true, tasks: [a, review] }
    lists.all = { loaded: true, tasks: [a, g, open, review, done, shelved] }
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('Activity tasks', () => {
    it('opens on Everyone as a board, under the Activity page’s tabs: every space’s tasks, finished ones in Done, each card saying its space', () => {
        mount()
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Activity')
        expect(screen.getByText('the tabs')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Everyone', pressed: true })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Board', pressed: true })).toBeInTheDocument()
        expect(titles(column('Open'))).toEqual(['Task n'])
        expect(titles(column('In progress'))).toEqual(['Task a', 'Task g', 'Task s'])
        expect(titles(column('Done'))).toEqual(['Task d'])
        expect(column('In progress')).toHaveTextContent('#launch')
        // A direct message is named for the person, with no #.
        expect(column('In review')).toHaveTextContent('Gagan')
        expect(column('In review')).not.toHaveTextContent('#Gagan')
    })

    it('Mine is what is yours to do or to review, and the choice is kept', () => {
        const { unmount } = mount()
        onlyMine()
        expect(titles(column('In progress'))).toEqual(['Task a'])
        expect(titles(column('In review'))).toEqual(['Task r'])
        expect(screen.queryByRole('button', { name: 'Task g' })).toBeNull()
        unmount()
        mount()
        expect(screen.getByRole('button', { name: 'Mine', pressed: true })).toBeInTheDocument()
    })

    it('has the List and the Done log of a space’s tab, and keeps the view with theirs', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'List' }))
        expect(window.localStorage.getItem('rowboat:spaces:tasks-view')).toBe('list')
        expect(within(screen.getByRole('region', { name: 'In progress' })).getAllByRole('listitem')).toHaveLength(3)
        expect(screen.getByRole('region', { name: 'In progress' })).toHaveTextContent('#docs')
        fireEvent.click(screen.getByRole('button', { name: 'Done' }))
        expect(screen.getByText('Shipped it')).toBeInTheDocument()
        expect(screen.getByRole('listitem')).toHaveTextContent('#docs')
    })

    it('takes a task and changes a status in place, each in the task’s own space, and the card moves at once', async () => {
        mount()
        fireEvent.click(within(column('Open')).getByRole('button', { name: 'Take' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:takeTask', expect.objectContaining({ orgId: 'org', spaceId: 'S2', taskId: 'n' })))
        await waitFor(() => expect(titles(column('In progress'))).toContain('Task n'))
        expect(titles(column('Open'))).toEqual([])

        fireEvent.click(screen.getByRole('button', { name: 'List' }))
        const row = screen.getByRole('button', { name: 'Task g' }).closest('li')!
        fireEvent.pointerDown(within(row).getByRole('button', { name: 'Status: In progress' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Open' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateTask', expect.objectContaining({ spaceId: 'S2', taskId: 'g', status: 'open' })))
        await waitFor(() => expect(within(screen.getByRole('region', { name: 'Open' })).getByRole('button', { name: 'Task g' })).toBeInTheDocument())
    })

    it('gives no way to change a task in an archived space', () => {
        mount()
        const card = screen.getByRole('button', { name: 'Task s' }).closest('article')!
        expect(card).toHaveAttribute('draggable', 'false')
        expect(screen.getByRole('button', { name: 'Task g' }).closest('article')).toHaveAttribute('draggable', 'true')
    })

    it('opens a task in a sheet beside the board, for its own space, with a link to its thread; Escape closes it', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Task g' }))
        expect(screen.getByTestId('task-view')).toHaveTextContent('g in #docs writable')
        expect(titles(column('In progress'))).toContain('Task a')
        expect(onOpenTask).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Open thread in #docs' }))
        expect(onOpenThread).toHaveBeenCalledWith('S2', 'ROOT')
        fireEvent.keyDown(document.body, { key: 'Escape' })
        expect(screen.queryByTestId('task-view')).toBeNull()
    })

    it('narrows to a day, a week or a month, with the calendar’s Today and arrows: what was finished then, and what stood open', () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date(2026, 11, 23, 12))
        window.localStorage.removeItem('rowboat:spaces:activity-tasks-period')
        try {
            const day = (d: number) => new Date(2026, 11, d, 12).toISOString()
            const thisWeek = task('w', 'S1', { status: 'done', assignee: 'gagan', finishedAt: day(22) })
            const lastWeek = task('l', 'S1', { status: 'done', assignee: 'gagan', finishedAt: day(15) })
            const standing = task('o', 'S2', { status: 'open', assignee: undefined, createdAt: day(2) })
            const newer = task('y', 'S2', { status: 'open', assignee: undefined, createdAt: day(21) })
            lists.all = { loaded: true, tasks: [thisWeek, lastWeek, standing, newer] }
            const { unmount } = mount()
            // It opens on this week, where there is nothing after to step to.
            expect(screen.getByRole('button', { name: 'Week', pressed: true })).toBeInTheDocument()
            expect(screen.getByRole('heading', { name: 'Dec 20 – 26, 2026' })).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
            expect(titles(column('Done'))).toEqual(['Task w'])
            expect(titles(column('Open'))).toEqual(['Task o', 'Task y'])

            fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
            expect(screen.getByRole('heading', { name: 'Dec 13 – 19, 2026' })).toBeInTheDocument()
            // Back a week, Next works again, as far as this week.
            expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
            expect(titles(column('Done'))).toEqual(['Task l'])
            // Asked for after that week: not there to do yet.
            expect(titles(column('Open'))).toEqual(['Task o'])
            // A period older than what the list holds of finished tasks is asked for from its start.
            fireEvent.click(screen.getByRole('button', { name: 'Month' }))
            fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
            expect(readFinishedFrom).toHaveBeenLastCalledWith('org', new Date(2026, 10, 1))
            expect(screen.getByText('Nothing in November 2026')).toBeInTheDocument()

            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
            fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
            fireEvent.click(screen.getByRole('button', { name: 'Today' }))
            expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
            // All: no arrows, everything.
            fireEvent.click(screen.getByRole('button', { name: 'All' }))
            expect(screen.queryByRole('button', { name: 'Today' })).toBeNull()
            expect(titles(column('Done'))).toEqual(['Task w', 'Task l'])
            fireEvent.click(screen.getByRole('button', { name: 'Month' }))
            // The kind of period is kept on the device; the tab opens on today's.
            unmount()
            mount()
            expect(screen.getByRole('button', { name: 'Month', pressed: true })).toBeInTheDocument()
            expect(screen.getByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
        } finally {
            vi.useRealTimers()
        }
    })

    it('says so when nothing is waiting, and waits while it loads', () => {
        lists.mine = { loaded: true, tasks: [] }
        lists.all = { loaded: true, tasks: [g] }
        const { unmount } = mount()
        onlyMine()
        expect(screen.getByText('Nothing is waiting on you')).toBeInTheDocument()
        unmount()
        window.localStorage.clear()
        lists.all = { loaded: false, tasks: [] }
        mount()
        expect(screen.getByText(/Loading/)).toBeInTheDocument()
        expect(screen.queryByText('Nothing is waiting on you')).not.toBeInTheDocument()
    })
})
