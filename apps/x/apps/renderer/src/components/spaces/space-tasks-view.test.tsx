import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceLive: () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
// The task view has its own tests; here it only has to be what opens.
vi.mock('./task-view', () => ({ TaskView: ({ taskId, onBack }: { taskId: string; onBack: () => void }) => <div data-testid="task-view">{taskId}<button type="button" onClick={onBack}>back</button></div> }))

import { toast } from '@/components/kit/toast'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { SpaceMembersProvider } from './member-text'
import { SpaceTasksView } from './space-tasks-view'
import { later, members, names, space, task } from './task-fixtures.test-util'
import { clearToasts } from '@/test/toast'

// The Tasks tab (2026-12-01): what it reads, draws and writes.

const open = task({ id: 'T1', title: 'Fix the flaky test', createdAt: later(1) })
const mine = task({ id: 'T2', title: 'Update the pricing page', status: 'blocked', blocked: 'Need the prices', assignee: 'arjun', createdAt: later(2) })
const theirs = task({ id: 'T3', title: 'Write the guide', status: 'in_progress', assignee: 'gagan', waitsOn: [{ spaceId: 'S1', taskId: 'T1' }], createdAt: later(3) })
const review = task({ id: 'T4', title: 'Audit the emails', status: 'in_review', assignee: 'bot', reviewer: 'arjun', createdAt: later(4) })
const done = task({ id: 'T5', title: 'Pick a date', status: 'done', result: 'Dec 12', createdAt: later(5), updatedAt: later(6) })
const cancelled = task({ id: 'T6', title: 'Print flyers', status: 'cancelled', createdAt: later(0), updatedAt: later(9) })

let listed: spaces.Task[]
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>): Promise<unknown> => {
    if (channel === 'spaces:listTasks') return { tasks: listed, refs: [] }
    if (channel === 'spaces:takeTask') return { task: { ...listed.find((t) => t.id === args.taskId)!, assignee: 'arjun', status: 'in_progress', updatedAt: later(20) }, taken: true }
    if (channel === 'spaces:updateTask') return { task: { ...listed.find((t) => t.id === args.taskId)!, status: args.status, updatedAt: later(21) } }
    if (channel === 'spaces:createTask') return { task: task({ id: 'T9', title: String(args.title), ...(args.assignee ? { assignee: String(args.assignee) } : {}), createdAt: later(30) }), ...(args.assignee ? { message: { id: 'M1' } } : {}) }
    throw new Error(`unexpected ${channel}`)
})

const onOpenTask = vi.fn()
function mount(props: Partial<Parameters<typeof SpaceTasksView>[0]> = {}) {
    return render(
        <SpaceMembersProvider members={names}>
            <SpaceTasksView orgId="org" space={space} spaceLabel="#launch" members={members} selfMemberId="arjun" writable
                onOpenTask={onOpenTask} onOpenTaskIn={() => {}} renderThread={() => null} {...props} />
        </SpaceMembersProvider>,
    )
}
const column = (name: string) => screen.getByRole('region', { name })
const titles = (within_: HTMLElement) => within(within_).queryAllByRole('button').map((b) => b.textContent).filter((t) => t !== 'Take')

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    localStorage.clear()
    listed = [cancelled, done, review, theirs, mine, open]
    invoke.mockClear()
    onOpenTask.mockClear()
    clearToasts()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('the Tasks tab', () => {
    it('reads the space’s tasks and draws them in columns by status, done and cancelled together, most recent first', async () => {
        mount()
        expect(invoke).toHaveBeenCalledWith('spaces:listTasks', { orgId: 'org', spaceId: 'S1' })
        await waitFor(() => expect(titles(column('Open'))).toEqual(['Fix the flaky test']))
        expect(titles(column('In progress'))).toEqual(['Write the guide'])
        expect(titles(column('Blocked'))).toEqual(['Update the pricing page'])
        expect(titles(column('In review'))).toEqual(['Audit the emails'])
        expect(titles(column('Done'))).toEqual(['Print flyers', 'Pick a date'])
        // The why line (2026-12-13): the reason alone, since the column already says it is blocked.
        expect(column('Blocked')).toHaveTextContent('Need the prices')
        expect(column('In progress')).toHaveTextContent('Waits on: Fix the flaky test')
    })

    it('never calls a view a board: they are Columns, List and Done', async () => {
        const { container } = mount()
        await screen.findByRole('region', { name: 'Open' })
        expect(screen.getByRole('button', { name: 'Columns' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'List' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
        expect(container.textContent).not.toMatch(/board/i)
    })

    it('keeps the view chosen on the device; the List groups by status, what needs a decision first, with Done folded', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Open' })
        fireEvent.click(screen.getByRole('button', { name: 'List' }))
        expect(localStorage.getItem('rowboat:spaces:tasks-view')).toBe('list')
        unmount()
        mount()
        expect(await screen.findByRole('list', { name: 'In review tasks' })).toBeInTheDocument()
        expect(screen.getAllByRole('region').slice(1).map((r) => r.getAttribute('aria-label'))).toEqual(['In review', 'In progress', 'Blocked', 'Open', 'Done'])
        // Done is folded until opened, and stays as it was left.
        expect(screen.queryByRole('list', { name: 'Done tasks' })).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /^Done\s*2$/ }))
        expect(within(screen.getByRole('list', { name: 'Done tasks' })).getAllByRole('listitem')).toHaveLength(2)
        fireEvent.click(screen.getByRole('button', { name: /^In review/ }))
        expect(screen.queryByRole('list', { name: 'In review tasks' })).not.toBeInTheDocument()
        expect(JSON.parse(localStorage.getItem('rowboat:spaces:tasks-folded')!)).toEqual({ done: false, in_review: true })
    })

    it('changes a status from a row’s glyph, through the same path as a drop', async () => {
        localStorage.setItem('rowboat:spaces:tasks-view', 'list')
        mount()
        const row = within(await screen.findByRole('list', { name: 'Open tasks' })).getByRole('listitem')
        fireEvent.pointerDown(within(row).getByRole('button', { name: 'Status: Open' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'In progress' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateTask', { orgId: 'org', spaceId: 'S1', taskId: 'T1', status: 'in_progress' }))
    })

    it('shows only what is yours to do or to review under Mine, and remembers it', async () => {
        const { unmount } = mount()
        await waitFor(() => expect(titles(column('Open'))).toEqual(['Fix the flaky test']))
        fireEvent.click(screen.getByRole('button', { name: 'Mine' }))
        expect(screen.getByRole('button', { name: 'Mine' })).toHaveAttribute('aria-pressed', 'true')
        expect(titles(column('Open'))).toEqual([])
        expect(titles(column('Blocked'))).toEqual(['Update the pricing page'])
        expect(titles(column('In review'))).toEqual(['Audit the emails'])
        expect(screen.getByRole('heading', { name: /^Tasks/ })).toHaveTextContent(/^Tasks\s*2$/)
        unmount()
        mount()
        expect(await screen.findByRole('button', { name: 'Mine' })).toHaveAttribute('aria-pressed', 'true')
    })

    it('has a Done view: what was finished or cancelled, most recent first, with what came of it, kept on the device like the others', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Open' })
        fireEvent.click(screen.getByRole('button', { name: 'Done' }))
        // Both finished today, on any clock the test runs on: one day, two entries.
        const entries = screen.getAllByRole('listitem').filter((li) => li.hasAttribute('data-task'))
        expect(entries.map((li) => within(li).getAllByRole('button')[0]!.textContent)).toEqual(['Print flyers', 'Pick a date'])
        expect(entries[1]).toHaveTextContent('Dec 12')
        expect(entries[0]).toHaveTextContent(/Cancelled/)
        expect(entries[1]!.querySelector('time')).toHaveAttribute('title', expect.stringMatching(/^Finished /))
        // Its number is how many are finished, and the live tasks are not in it.
        // The count is the page title's, beside it (2026-12-10, the tab is a Page).
        expect(screen.getByRole('heading', { name: /^Tasks/ })).toHaveTextContent(/^Tasks\s*2$/)
        expect(screen.queryByText('Fix the flaky test')).not.toBeInTheDocument()
        fireEvent.click(within(entries[1]!).getByRole('button', { name: 'Pick a date' }))
        expect(onOpenTask).toHaveBeenCalledWith('T5')
        expect(localStorage.getItem('rowboat:spaces:tasks-view')).toBe('done')
        unmount()
        // A space with nothing finished.
        resetTaskStore()
        listed = [open]
        mount()
        expect(await screen.findByText(/Nothing is finished here yet/)).toBeInTheDocument()
    })

    it('takes a task no one has from its card, and the card moves', async () => {
        mount()
        await waitFor(() => expect(titles(column('Open'))).toEqual(['Fix the flaky test']))
        fireEvent.click(within(column('Open')).getByRole('button', { name: 'Take' }))
        await waitFor(() => expect(titles(column('In progress'))).toContain('Fix the flaky test'))
        expect(invoke).toHaveBeenCalledWith('spaces:takeTask', { orgId: 'org', spaceId: 'S1', taskId: 'T1' })
        expect(within(column('In progress')).queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
    })

    it('opens a task from its card in a sheet beside the columns, which stay, and closes it with Escape', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Open' })
        fireEvent.click(screen.getByRole('button', { name: 'Write the guide' }))
        expect(onOpenTask).toHaveBeenCalledWith('T3')
        unmount()
        mount({ taskId: 'T3' })
        expect(within(screen.getByRole('complementary', { name: 'Write the guide' })).getByTestId('task-view')).toHaveTextContent('T3')
        expect(screen.getByRole('region', { name: 'Open' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Write the guide' }).closest('article')).toHaveAttribute('data-selected', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'back' }))
        expect(onOpenTask).toHaveBeenLastCalledWith()
        onOpenTask.mockClear()
        fireEvent.keyDown(document.body, { key: 'Escape' })
        expect(onOpenTask).toHaveBeenCalledWith()
    })

    it('creates a task and says when Harbor posted its card', async () => {
        mount()
        await screen.findByRole('region', { name: 'Open' })
        fireEvent.click(screen.getByRole('button', { name: 'New task' }))
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Book the venue' } })
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        fireEvent.click(screen.getByRole('option', { name: /Gagan/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Task created · posted in #launch'))
        expect(invoke).toHaveBeenCalledWith('spaces:createTask', { orgId: 'org', spaceId: 'S1', title: 'Book the venue', assignee: 'gagan' })
        expect(titles(column('Open'))).toEqual(['Book the venue', 'Fix the flaky test'])
    })

    it('moves a card dropped on a column: at once where the status needs no words, through its dialog where it does', async () => {
        mount()
        await waitFor(() => expect(titles(column('Open'))).toEqual(['Fix the flaky test']))
        const card = screen.getByRole('button', { name: 'Fix the flaky test' }).closest('article')!
        const dataTransfer = { setData: vi.fn(), effectAllowed: '' }
        fireEvent.dragStart(card, { dataTransfer })
        fireEvent.dragOver(column('In progress'), { dataTransfer })
        expect(column('In progress')).toHaveAttribute('data-drop', 'true')
        fireEvent.drop(column('In progress'), { dataTransfer })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateTask', { orgId: 'org', spaceId: 'S1', taskId: 'T1', status: 'in_progress' }))

        fireEvent.dragStart(screen.getByRole('button', { name: 'Write the guide' }).closest('article')!, { dataTransfer })
        fireEvent.drop(column('Blocked'), { dataTransfer })
        expect(screen.getByRole('heading', { name: 'Mark blocked' })).toBeInTheDocument()
        expect(invoke.mock.calls.filter(([channel]) => channel === 'spaces:updateTask')).toHaveLength(1)
    })

    it('gives a reader no way to write: no New task, no Take, nothing to drag', async () => {
        mount({ writable: false })
        await waitFor(() => expect(titles(column('Open'))).toEqual(['Fix the flaky test']))
        expect(screen.queryByRole('button', { name: 'New task' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Take' })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Fix the flaky test' }).closest('article')).toHaveAttribute('draggable', 'false')
    })

    it('says what a task is in a space that has none', async () => {
        listed = []
        mount()
        expect(await screen.findByText('No tasks in #launch yet')).toBeInTheDocument()
    })

    it('says so when the tasks cannot be read', async () => {
        invoke.mockRejectedValueOnce(new Error('this space is private'))
        mount()
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('this space is private'))
    })
})
