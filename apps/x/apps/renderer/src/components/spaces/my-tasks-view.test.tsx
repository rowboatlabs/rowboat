import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

const mine = vi.hoisted(() => ({ entry: { tasks: [] as unknown[], loaded: true } }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/lib/spaces-my-tasks', async (orig) => ({ ...(await orig<typeof import('@/lib/spaces-my-tasks')>()), useMyTasks: () => mine.entry }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceNames: () => new Map([['S1', 'launch'], ['S2', 'docs'], ['D1', 'Gagan']]) }))
vi.mock('@/hooks/use-space-members', () => ({
    useOrgRoster: () => [{ id: 'me', displayName: 'Arjun', kind: 'human', role: 'member' }, { id: 'gagan', displayName: 'Gagan', kind: 'human', role: 'member' }],
}))

import { resetTaskStore } from '@/lib/spaces-tasks'
import { MyTasksView } from './my-tasks-view'

// My tasks (2026-12-01): the caller's tasks across spaces, grouped by space.

const org = { id: 'org', memberId: 'me', address: 'org.test', name: 'Org', spaces: [{ id: 'S1' }, { id: 'S2' }], directs: [{ id: 'D1' }], directLabels: {} } as unknown as OrgWithSpaces
const task = (id: string, spaceId: string, patch: Partial<spaces.Task> = {}): spaces.Task => ({
    id, spaceId, title: `Task ${id}`, status: 'in_progress', assignee: 'me', waitsOn: [], outputs: [],
    createdBy: { memberId: 'gagan', actingMode: 'direct' }, createdAt: '2026-12-01T10:00:00.000Z', ...patch,
})
const [onOpenTask, onOpenSpaceTasks] = [vi.fn(), vi.fn()]
const mount = () => render(<MyTasksView org={org} onOpenTask={onOpenTask} onOpenSpaceTasks={onOpenSpaceTasks} />)

afterEach(cleanup)
beforeEach(() => { resetTaskStore(); onOpenTask.mockClear(); onOpenSpaceTasks.mockClear() })

describe('My tasks', () => {
    // A fixed today (2026-12-10): a due date that is today reads "Due today", so these failed on the 10th.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-01T12:00:00')) })
    afterEach(() => { vi.useRealTimers() })

    it('lists the caller’s tasks grouped by space, in the rail’s order, with a count', () => {
        mine.entry = { loaded: true, tasks: [task('a', 'D1'), task('b', 'S2', { status: 'blocked', blocked: 'needs a key' }), task('c', 'S1', { due: '2026-12-10' }), task('d', 'S2')] }
        mount()
        expect(screen.getByRole('heading', { name: /My tasks/ })).toHaveTextContent('4')
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['#launch1', '#docs2', 'Gagan1'])
        const docs = screen.getByRole('region', { name: 'docs' })
        expect(within(docs).getAllByRole('listitem').map((row) => within(row).getAllByRole('button')[0]!.textContent)).toEqual(['Task b', 'Task d'])
        expect(docs).toHaveTextContent('Blocked: needs a key')
        expect(screen.getByRole('region', { name: 'launch' })).toHaveTextContent('Due Dec 10')
    })

    it('marks a task that is the caller’s to review, not to do', () => {
        mine.entry = { loaded: true, tasks: [task('r', 'S1', { status: 'in_review', assignee: 'gagan', reviewer: 'me' }), task('m', 'S1', { status: 'in_review', reviewer: 'gagan' })] }
        mount()
        const rows = screen.getAllByRole('listitem')
        expect(rows[0]).toHaveTextContent('To review')
        expect(rows[0]).toHaveTextContent('Gagan')
        expect(rows[1]).not.toHaveTextContent('To review')
    })

    it('opens a task in its own space’s Tasks tab, and a space’s tasks from its name', () => {
        mine.entry = { loaded: true, tasks: [task('b', 'S2')] }
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Task b' }))
        expect(onOpenTask).toHaveBeenCalledWith('S2', 'b')
        fireEvent.click(screen.getByRole('button', { name: '#docs' }))
        expect(onOpenSpaceTasks).toHaveBeenCalledWith('S2')
    })

    it('says so when nothing is waiting, and waits while it loads', () => {
        mine.entry = { loaded: true, tasks: [] }
        const { unmount } = mount()
        expect(screen.getByText('Nothing is waiting on you')).toBeInTheDocument()
        unmount()
        mine.entry = { loaded: false, tasks: [] }
        mount()
        expect(screen.getByText(/Loading/)).toBeInTheDocument()
        expect(screen.queryByText('Nothing is waiting on you')).not.toBeInTheDocument()
    })
})
