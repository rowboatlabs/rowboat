import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-access', async () => {
    const { createContext, useContext } = await import('react')
    const SpaceAccessContext = createContext({ member: true, writable: true, archived: false, join: () => {}, joining: false })
    return { SpaceAccessContext, useSpaceAccess: () => useContext(SpaceAccessContext), canActInSpace: () => true, isSpaceArchived: () => false }
})

import { toast } from '@/components/kit/toast'
import { SpaceAccessContext } from '@/lib/spaces-access'
import { noteTaskRefs, noteTasks, resetTaskStore } from '@/lib/spaces-tasks'
import { SpaceMembersProvider } from './member-text'
import { SpaceNavContext, SpaceRefsProvider } from './space-nav'
import { TaskCard, TaskDoneEntry, TaskRow, TaskTile, finishedDay } from './task-card'
import { later, names, task } from './task-fixtures.test-util'
import { clearToasts } from '@/test/toast'

// A task's card on its message, and the tile and row drawn from the same parts (2026-12-01).

const onOpenTask = vi.fn()
let answer: { task: spaces.Task; taken: boolean }
const invoke = vi.fn(async (): Promise<unknown> => answer)

function mount(posted: spaces.Task, writable = true) {
    return render(
        <SpaceAccessContext.Provider value={{ member: writable, writable, archived: false, join: () => {}, joining: false }}>
            <SpaceMembersProvider members={names}>
                <SpaceRefsProvider refs={{ orgId: 'org', orgAddress: 'org.test', spaceId: 'S1' }}>
                    <SpaceNavContext.Provider value={{ onOpenFile: () => {}, onOpenTask }}>
                        <TaskCard task={posted} />
                    </SpaceNavContext.Provider>
                </SpaceRefsProvider>
            </SpaceMembersProvider>
        </SpaceAccessContext.Provider>,
    )
}

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    onOpenTask.mockClear()
    invoke.mockClear()
    clearToasts()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('the task card', () => {
    // A fixed today (2026-12-10): a due date that is today reads "Due today", so these failed on the 10th.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-01T12:00:00')) })
    afterEach(() => { vi.useRealTimers() })

    it('shows the task: title, status, description, who has it, who reviews it, when it is due and how many outputs', () => {
        mount(task({ description: 'Everything before 1.3', status: 'in_progress', assignee: 'gagan', reviewer: 'arjun', due: '2026-12-10', outputs: [{ title: 'PR', url: 'https://example.com/1' }, { title: 'Doc', url: 'https://example.com/2' }] }))
        expect(screen.getByText('Ship the launch')).toBeInTheDocument()
        expect(screen.getByText('In progress')).toBeInTheDocument()
        expect(screen.getByText('Everything before 1.3')).toBeInTheDocument()
        expect(screen.getByText('Gagan')).toBeInTheDocument()
        expect(screen.getByText('Reviewer: Arjun')).toBeInTheDocument()
        expect(screen.getByText('Due Dec 10')).toBeInTheDocument()
        expect(screen.getByLabelText('2 outputs')).toHaveTextContent('2')
    })

    it('draws the description as Markdown, as the task view does, not as its source text', () => {
        const { container } = mount(task({ description: 'Done when `sync.reconnect` passes **200 runs** on CI.' }))
        const excerpt = container.querySelector('[data-task-excerpt]')!
        expect(excerpt.querySelector('code')).toHaveTextContent('sync.reconnect')
        expect(excerpt.querySelector('strong, [data-streamdown="strong"]')).toHaveTextContent('200 runs')
        expect(excerpt.textContent).not.toMatch(/[`*]/)
        // Cut off after a few lines, by the excerpt's own rule.
        expect(excerpt).toHaveClass('space-task-excerpt')
        expect((excerpt as HTMLElement).style.getPropertyValue('--task-excerpt-lines')).toBe('3')
    })

    it('shows the task as it stands: a live change folds onto a card posted earlier', () => {
        const posted = task({ assignee: 'gagan' })
        mount(posted)
        expect(screen.getByText('Open')).toBeInTheDocument()
        act(() => noteTasks('org', [task({ assignee: 'gagan', status: 'blocked', blocked: 'needs the signing key', updatedAt: later(5) })]))
        expect(screen.getByText('Blocked')).toBeInTheDocument()
        expect(screen.getByText('needs the signing key')).toBeInTheDocument()
        act(() => noteTasks('org', [task({ assignee: 'gagan', status: 'done', result: 'Shipped in 1.3', updatedAt: later(9) })]))
        expect(screen.getByText('Done')).toBeInTheDocument()
        expect(screen.getByText('Shipped in 1.3')).toBeInTheDocument()
        expect(screen.queryByText('needs the signing key')).not.toBeInTheDocument()
    })

    it('says what it waits on, by title where the reader can see the task and without one where they cannot', () => {
        const seen = { spaceId: 'S1', taskId: 'T2' }
        const hidden = { spaceId: 'S9', taskId: 'T9' }
        act(() => noteTaskRefs('org', [{ ...seen, title: 'Draft the note', status: 'open' }, hidden]))
        const { unmount } = mount(task({ waitsOn: [seen] }))
        expect(screen.getByText('Waits on: Draft the note')).toBeInTheDocument()
        unmount()
        mount(task({ waitsOn: [hidden] }))
        expect(screen.getByText('Waits on a task you can’t see')).toBeInTheDocument()
    })

    it('says nothing of a task it waits on until a read has covered it, and asks for that read once', async () => {
        const named = { spaceId: 'S1', taskId: 'T2' }
        const posted = task({ waitsOn: [named] })
        invoke.mockImplementationOnce(async () => ({ task: posted, refs: [{ ...named, title: 'Draft the note', status: 'open' }], children: [] }))
        mount(posted)
        // Not "a task you can’t see": nothing is known of it yet.
        expect(screen.queryByText(/Waits on/)).not.toBeInTheDocument()
        expect(await screen.findByText('Waits on: Draft the note')).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledTimes(1)
        expect(invoke).toHaveBeenCalledWith('spaces:getTask', { orgId: 'org', spaceId: posted.spaceId, taskId: posted.id })
    })

    it('stops waiting when the task it names is finished', () => {
        const seen = { spaceId: 'S1', taskId: 'T2' }
        act(() => noteTaskRefs('org', [{ ...seen, title: 'Draft the note', status: 'open' }]))
        mount(task({ waitsOn: [seen] }))
        act(() => noteTasks('org', [task({ id: 'T2', title: 'Draft the note', status: 'done', result: 'written', updatedAt: later(3) })]))
        expect(screen.queryByText(/Waits on/)).not.toBeInTheDocument()
    })

    it('opens the task view on the task', () => {
        mount(task())
        fireEvent.click(screen.getByRole('button', { name: 'Open task' }))
        expect(onOpenTask).toHaveBeenCalledWith(task().id)
    })

    it('offers Take on a task no one has, and takes it', async () => {
        answer = { task: task({ assignee: 'arjun', status: 'in_progress', updatedAt: later(1) }), taken: true }
        mount(task())
        expect(screen.getByText('Unassigned')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Take' }))
        expect(invoke).toHaveBeenCalledWith('spaces:takeTask', { orgId: 'org', spaceId: 'S1', taskId: task().id })
        await waitFor(() => expect(screen.getByText('In progress')).toBeInTheDocument())
        expect(screen.getByText('Arjun')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
    })

    it('says who has it when another member took it first, which is not an error', async () => {
        answer = { task: task({ assignee: 'gagan', status: 'in_progress', updatedAt: later(1) }), taken: false }
        mount(task())
        fireEvent.click(screen.getByRole('button', { name: 'Take' }))
        await waitFor(() => expect(toast).toHaveBeenCalledWith('Gagan already has this task'))
        expect(screen.getByText('Gagan')).toBeInTheDocument()
    })

    it('offers a reader no Take, and a finished task none either', () => {
        const { unmount } = mount(task(), false)
        expect(screen.queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
        unmount()
        mount(task({ status: 'cancelled' }))
        expect(screen.queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
    })
})

describe('a tile and a row', () => {
    it('open the task from the title and take it from the button, as two separate actions', () => {
        const [onOpen, onTake] = [vi.fn(), vi.fn()]
        render(<SpaceMembersProvider members={names}><TaskTile task={task({ due: '2020-01-01' })} refs={[]} onOpen={onOpen} onTake={onTake} /></SpaceMembersProvider>)
        fireEvent.click(screen.getByRole('button', { name: 'Take' }))
        expect(onTake).toHaveBeenCalledTimes(1)
        expect(onOpen).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Ship the launch' }))
        expect(onOpen).toHaveBeenCalledTimes(1)
        expect(screen.getByTitle('Past its due date')).toBeInTheDocument()
    })

    it('a row says the same things, with its status in words', () => {
        render(<SpaceMembersProvider members={names}><ul><TaskRow task={task({ status: 'blocked', blocked: 'waiting on legal', assignee: 'bot' })} refs={[]} onOpen={() => {}} /></ul></SpaceMembersProvider>)
        expect(screen.getByText('Blocked')).toBeInTheDocument()
        expect(screen.getByRole('listitem')).not.toHaveTextContent('Blocked: ')
        expect(screen.getByText('waiting on legal')).toBeInTheDocument()
        // The why line is the reason alone (2026-12-13): the glyph and the word beside it already say blocked.
        expect(screen.getByRole('listitem')).not.toHaveTextContent('Blocked: ')
        expect(screen.getByText('Release Bot')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
    })
})

describe('a finished task in the Done view', () => {
    const entry = (of: spaces.Task, onOpen = vi.fn()) => render(<SpaceMembersProvider members={names}><ul><TaskDoneEntry task={of} onOpen={onOpen} /></ul></SpaceMembersProvider>)

    it('says what came of it, links its outputs, and names who had it, who approved it and when it finished', () => {
        const onOpen = vi.fn()
        const { container } = entry(task({
            status: 'done', result: 'p95 fell to `210 ms`.', assignee: 'bot', reviewer: 'arjun', updatedAt: later(90),
            updatedBy: { memberId: 'arjun', actingMode: 'direct' }, outputs: [{ title: 'Report', url: 'https://example.com/report' }],
        }), onOpen)
        expect(container.querySelector('[data-task-excerpt] code')).toHaveTextContent('210 ms')
        expect(screen.getByRole('link', { name: 'Report' })).toHaveAttribute('href', 'https://example.com/report')
        expect(screen.getAllByText('Release Bot').length).toBeGreaterThan(0)
        // Who approved it is the tooltip on who had it, and what a screen reader says (2026-12-13).
        expect(screen.getByText('Approved by Arjun')).toBeInTheDocument()
        expect(container.querySelector('time')).toHaveAttribute('datetime', later(90))
        expect(container.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Finished /))
        fireEvent.click(screen.getByRole('button', { name: 'Ship the launch' }))
        expect(onOpen).toHaveBeenCalled()
    })

    it('names who marked a task with no reviewer done', () => {
        entry(task({ status: 'done', assignee: 'gagan', updatedAt: later(5), updatedBy: { memberId: 'gagan', actingMode: 'direct' } }))
        expect(screen.getByText('Marked done by Gagan')).toBeInTheDocument()
    })

    it('shows a cancelled task as cancelled, by whom', () => {
        const { container } = entry(task({ status: 'cancelled', reviewer: 'arjun', updatedAt: later(5), updatedBy: { memberId: 'gagan', actingMode: 'direct' } }))
        expect(container.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Cancelled /))
        expect(screen.getByText('Cancelled by Gagan')).toBeInTheDocument()
        expect(screen.queryByText(/Approved by/)).not.toBeInTheDocument()
        expect(screen.getByText('Unassigned')).toBeInTheDocument()
    })

    it('files it under the day it finished, on the reader’s own calendar', () => {
        const now = new Date(2026, 11, 10, 9, 0)
        expect(finishedDay(new Date(2026, 11, 10, 0, 5).toISOString(), now)).toBe('Today')
        expect(finishedDay(new Date(2026, 11, 9, 23, 55).toISOString(), now)).toBe('Yesterday')
        expect(finishedDay(new Date(2026, 11, 1, 12, 0).toISOString(), now)).toBe(new Date(2026, 11, 1, 12, 0).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }))
        expect(finishedDay(new Date(2025, 11, 1, 12, 0).toISOString(), now)).toMatch(/2025/)
    })
})
