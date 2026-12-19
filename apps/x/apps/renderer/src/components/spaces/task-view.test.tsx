import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

const live = vi.hoisted(() => ({ onFrame: null as ((frame: unknown) => void) | null }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceLive: (_org: string, _space: string, onFrame: (frame: unknown) => void) => { live.onFrame = onFrame } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
// The composer and the markdown renderer are the stream's own, with their own tests: here a box that sends, and the text.
vi.mock('@/components/spaces/composer', () => ({
    Composer: ({ onSend, placeholder }: { onSend: (body: string) => Promise<unknown>; placeholder: string }) => (
        <form onSubmit={(e) => { e.preventDefault(); void onSend(new FormData(e.currentTarget).get('body') as string) }}><input name="body" aria-label={placeholder} /><button type="submit">Send</button></form>
    ),
}))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <p>{body}</p> }))

import { resetChartStore } from '@/lib/spaces-chart'
import { noteTasks, resetTaskStore } from '@/lib/spaces-tasks'
import { SpaceMembersProvider } from './member-text'
import { later, members, names, space, task } from './task-fixtures.test-util'
import { TaskView } from './task-view'

// One task, opened from its card (2026-12-01): its fields, the actions Harbor has rules for, and a link to its thread (2026-12-17).

let stored: spaces.Task
let children: spaces.TaskRefInfo[]
let refusal: string | null
/** The org chart, for a task that follows a position (2026-12-01). */
let chart: spaces.Chart
// Harbor stamps each change later than the last.
let clock = 30
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>): Promise<unknown> => {
    if (channel === 'spaces:getTask') return { task: stored, refs: [], children }
    if (channel === 'spaces:getChart') return chart
    if (refusal) throw new Error(refusal)
    if (channel === 'spaces:updateTask') {
        const { orgId: _o, spaceId: _s, taskId: _t, note: _n, ...patch } = args
        const next = { ...stored, updatedAt: later(clock++) } as Record<string, unknown>
        for (const [key, value] of Object.entries(patch)) { if (value === null) delete next[key]; else next[key] = value }
        stored = next as spaces.Task
        return { task: stored }
    }
    if (channel === 'spaces:takeTask') { stored = { ...stored, assignee: 'arjun', status: 'in_progress', updatedAt: later(clock++) }; return { task: stored, taken: true } }
    if (channel === 'spaces:postMessage') return { message: { id: 'M2', threadRoot: 'ROOT' } }
    if (channel === 'spaces:createTask') return { task: task({ id: 'T9', title: String(args.title), parent: args.parent as spaces.TaskRef, createdAt: later(31) }) }
    throw new Error(`unexpected ${channel}`)
})
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

const onBack = vi.fn()
const onOpenTask = vi.fn()
const onOpenThread = vi.fn()
function mount(of: spaces.Task, props: Partial<Parameters<typeof TaskView>[0]> = {}) {
    stored = of
    // The store holds the space's tasks, as it does once the tab has read them.
    noteTasks('org', [of, task({ id: 'T2', title: 'Draft the note' })])
    return render(
        <SpaceMembersProvider members={names}>
            <TaskView orgId="org" space={space} spaceLabel="#launch" members={members} selfMemberId="arjun" writable taskId={of.id} tasks={[of, task({ id: 'T2', title: 'Draft the note' })]}
                onBack={onBack} onOpenTask={onOpenTask} onOpenThread={onOpenThread} {...props} />
        </SpaceMembersProvider>,
    )
}
const button = (name: string) => screen.queryByRole('button', { name })

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    children = []
    refusal = null
    chart = { positions: [], teams: [] }
    resetChartStore()
    invoke.mockClear()
    onBack.mockClear()
    onOpenTask.mockClear()
    onOpenThread.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('the task view', () => {
    it('shows the task: title, status, description, outputs as links, what came of it and who asked', async () => {
        mount(task({ status: 'done', description: 'Covers the new protocol', result: 'Published', assignee: 'gagan', outputs: [{ title: 'PR #12', url: 'https://example.com/pr/12' }], updatedBy: { memberId: 'gagan', actingMode: 'direct' }, updatedAt: later(5) }))
        expect(screen.getByLabelText('Title')).toHaveValue('Ship the launch')
        expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('Done')
        expect(screen.getByText('Covers the new protocol')).toBeInTheDocument()
        expect(within(screen.getByRole('region', { name: 'What came of it' })).getByText('Published')).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'PR #12' })).toHaveAttribute('href', 'https://example.com/pr/12')
        expect(screen.getByText(/Asked by Arjun on .* last changed by Gagan/)).toBeInTheDocument()
        await waitFor(() => expect(sent('spaces:getTask')).toEqual([{ orgId: 'org', spaceId: 'S1', taskId: task().id }]))
    })

    it('names the position a task follows beside its assignee, and says an unassigned one waits for the next holder (2026-12-01)', async () => {
        const by = { memberId: 'arjun', actingMode: 'direct' as const }
        chart = {
            teams: [{ id: 'T1', headId: 'P1', name: 'launch', spaceId: 'S1', spaceName: 'launch', visibility: 'open', archived: false, autonomous: true, liveTasks: 1, createdBy: by, createdAt: later(0) }],
            positions: [{ id: 'P1', title: 'Release Engineer', holder: 'gagan', teamId: 'T1', spaceId: 'S1', liveTasks: 1, createdBy: by, createdAt: later(0) }],
        }
        const { unmount } = mount(task({ assignee: 'gagan', position: 'P1' }))
        const field = () => screen.getByText('Assignee', { selector: 'dt' }).nextElementSibling as HTMLElement
        expect(await within(field()).findByText('Release Engineer')).toBeInTheDocument()
        unmount()
        // The position was emptied: the task waits with it.
        mount(task({ position: 'P1', updatedAt: later(5) }))
        expect(within(field()).getByText('Waits for the next Release Engineer')).toBeInTheDocument()
        cleanup()
        // A task that follows no position says nothing more than who has it.
        mount(task({ assignee: 'gagan', updatedAt: later(6) }))
        expect(field().querySelector('[data-task-position]')).toBeNull()
    })

    it('offers each member the moves Harbor will accept from them', () => {
        // No one has it: anyone takes it, and with no reviewer anyone finishes it.
        const { unmount } = mount(task())
        // Two moves as buttons, the next ones; the rest behind ⋯ (2026-12-13).
        expect(['Take', 'Mark done'].map((n) => !!button(n))).toEqual([true, true])
        expect([button('Approve'), button('Send back'), button('Reopen'), button('Send for review')]).toEqual([null, null, null, null])
        fireEvent.pointerDown(screen.getByRole('button', { name: 'More task actions' }), { button: 0, ctrlKey: false })
        expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Send for review', 'Hand on…', 'Mark blocked…', 'Cancel task…'])
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
        unmount()
        resetTaskStore()
        // In review, to its reviewer: approve it or send it back.
        mount(task({ status: 'in_review', assignee: 'gagan', reviewer: 'arjun' }))
        expect([!!button('Approve'), !!button('Send back')]).toEqual([true, true])
        expect([button('Take'), button('Mark done'), button('Send for review')]).toEqual([null, null, null])
    })

    it('shows the member doing the work no way to approve it', () => {
        mount(task({ status: 'in_review', assignee: 'arjun', reviewer: 'gagan' }))
        expect([button('Approve'), button('Send back'), button('Mark done')]).toEqual([null, null, null])
        expect(screen.getByRole('button', { name: 'Reviewer' })).toBeEnabled()
    })

    it('lets only the reviewer, the member who opened the task or an admin change a named reviewer', () => {
        const others = task({ assignee: 'arjun', reviewer: 'gagan', createdBy: { memberId: 'gagan', actingMode: 'direct' } })
        const { unmount } = mount(others)
        expect(screen.getByRole('button', { name: 'Reviewer' })).toBeDisabled()
        expect(screen.getByText(/Changed by the reviewer/)).toBeInTheDocument()
        unmount()
        resetTaskStore()
        mount(others, { selfIsAdmin: true })
        expect(screen.getByRole('button', { name: 'Reviewer' })).toBeEnabled()
    })

    it('reopens a finished task: in progress when a member still has it, open when no one does', async () => {
        const { unmount } = mount(task({ status: 'done', result: 'Shipped', assignee: 'gagan' }))
        expect(button('Hand on')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
        await waitFor(() => expect(sent('spaces:updateTask')).toEqual([expect.objectContaining({ status: 'in_progress' })]))
        unmount()
        invoke.mockClear()
        resetTaskStore()
        mount(task({ status: 'cancelled' }))
        fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
        await waitFor(() => expect(sent('spaces:updateTask')).toEqual([expect.objectContaining({ status: 'open' })]))
    })

    it('takes the task, and then shows it as the reader’s', async () => {
        mount(task())
        fireEvent.click(screen.getByRole('button', { name: 'Take' }))
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('In progress'))
        expect(button('Take')).toBeNull()
        expect(screen.getByRole('button', { name: 'Assignee' })).toHaveTextContent('Arjun')
    })

    it('saves a new title when the field is left, and nothing when it has not changed', async () => {
        mount(task())
        const title = screen.getByLabelText('Title')
        fireEvent.change(title, { target: { value: 'Ship the launch' } })
        fireEvent.blur(title)
        fireEvent.change(title, { target: { value: '  Ship 1.3  ' } })
        fireEvent.blur(title)
        await waitFor(() => expect(sent('spaces:updateTask')).toEqual([expect.objectContaining({ title: 'Ship 1.3' })]))
        expect(title).toHaveValue('Ship 1.3')
    })

    it('edits the description, and clears it with null', async () => {
        mount(task({ description: 'Old words' }))
        fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
        fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'New words' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await screen.findByRole('button', { name: 'Edit' })
        expect(screen.getByText('New words')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
        fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: '  ' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ description: null }))
    })

    it('names an assignee and a reviewer, clears the due date, and sets what it is part of and waits on', async () => {
        mount(task({ due: '2026-12-10' }))
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        fireEvent.click(screen.getByRole('option', { name: /Release Bot/ }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ assignee: 'bot' }))
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        fireEvent.click(screen.getByRole('option', { name: 'Unassigned' }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ assignee: null }))
        fireEvent.click(screen.getByRole('button', { name: 'Clear the due date' }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ due: null }))
        fireEvent.click(within(screen.getByRole('group', { name: 'Part of' })).getByRole('button', { name: 'Pick a task' }))
        fireEvent.click(screen.getByRole('option', { name: /Draft the note/ }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ parent: { spaceId: 'S1', taskId: 'T2' } }))
        fireEvent.click(within(screen.getByRole('group', { name: 'Waits on' })).getByRole('button', { name: 'Add a task' }))
        // The task itself is not offered: a task cannot name itself.
        expect(screen.queryByRole('option', { name: /Ship the launch/ })).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('option', { name: /Draft the note/ }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ waitsOn: [{ spaceId: 'S1', taskId: 'T2' }] }))
        // It now waits on a live task, and says so; the named task is a link to it.
        expect(await screen.findByText('Waits on: Draft the note')).toBeInTheDocument()
        fireEvent.click(within(screen.getByRole('group', { name: 'Waits on' })).getByRole('button', { name: 'Draft the note' }))
        expect(onOpenTask).toHaveBeenCalledWith({ spaceId: 'S1', taskId: 'T2' })
    })

    it('adds an output as a titled link, refuses one that is not a link, and takes one off', async () => {
        mount(task({ outputs: [{ title: 'Old doc', url: 'https://example.com/old' }] }))
        fireEvent.click(screen.getByRole('button', { name: 'Add a link' }))
        fireEvent.change(screen.getByLabelText('Output title'), { target: { value: 'PR #12' } })
        fireEvent.change(screen.getByLabelText('Output link'), { target: { value: 'example.com/pr/12' } })
        fireEvent.submit(screen.getByLabelText('Output link').closest('form')!)
        expect(await screen.findByRole('alert')).toHaveTextContent('An output is a link')
        expect(sent('spaces:updateTask')).toEqual([])
        fireEvent.change(screen.getByLabelText('Output link'), { target: { value: 'https://example.com/pr/12' } })
        fireEvent.submit(screen.getByLabelText('Output link').closest('form')!)
        expect(await screen.findByRole('link', { name: 'PR #12' })).toBeInTheDocument()
        expect(sent('spaces:updateTask').at(-1)).toMatchObject({ outputs: [{ title: 'Old doc', url: 'https://example.com/old' }, { title: 'PR #12', url: 'https://example.com/pr/12' }] })
        fireEvent.click(screen.getByRole('button', { name: 'Remove Old doc' }))
        await waitFor(() => expect(sent('spaces:updateTask').at(-1)).toMatchObject({ outputs: [{ title: 'PR #12', url: 'https://example.com/pr/12' }] }))
    })

    it('lists the tasks that are part of it, opens one, and reads them again when one changes', async () => {
        children = [{ spaceId: 'S1', taskId: 'T7', title: 'Write the intro', status: 'in_progress' }, { spaceId: 'S9', taskId: 'T8' }]
        mount(task())
        const parts = await screen.findByRole('list', { name: 'Tasks that are part of this' })
        expect(parts).toHaveTextContent('Write the intro')
        expect(parts).toHaveTextContent('In progress')
        expect(parts).toHaveTextContent('A task you can’t see')
        fireEvent.click(within(parts).getByRole('button', { name: 'Write the intro' }))
        expect(onOpenTask).toHaveBeenCalledWith(children[0])

        children = [{ spaceId: 'S1', taskId: 'T7', title: 'Write the intro', status: 'done' }]
        act(() => live.onFrame?.({ kind: 'event', spaceId: 'S1', event: { type: 'task', task: task({ id: 'T7', parent: { spaceId: 'S1', taskId: task().id } }), action: 'updated' } }))
        await waitFor(() => expect(screen.getByRole('list', { name: 'Tasks that are part of this' })).toHaveTextContent('Done'))
        // A task that has nothing to do with this one asks nothing.
        const reads = sent('spaces:getTask').length
        act(() => live.onFrame?.({ kind: 'event', spaceId: 'S1', event: { type: 'task', task: task({ id: 'T99' }), action: 'updated' } }))
        expect(sent('spaces:getTask')).toHaveLength(reads)
    })

    it('adds a task that is part of this one', async () => {
        mount(task())
        fireEvent.click(within(screen.getByRole('region', { name: 'Tasks that are part of this' })).getByRole('button', { name: 'Add a task' }))
        fireEvent.change(within(screen.getByRole('dialog')).getByLabelText('Title'), { target: { value: 'Write the intro' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(sent('spaces:createTask')).toEqual([{ orgId: 'org', spaceId: 'S1', title: 'Write the intro', parent: { spaceId: 'S1', taskId: task().id } }]))
    })

    it('shows Harbor’s refusal as it came back', async () => {
        refusal = "only a task's reviewer, the member who opened it, or an admin can change its reviewer"
        mount(task({ reviewer: 'arjun' }))
        fireEvent.click(screen.getByRole('button', { name: 'Reviewer' }))
        fireEvent.click(screen.getByRole('option', { name: /Gagan/ }))
        expect(await screen.findByRole('alert')).toHaveTextContent("only a task's reviewer, the member who opened it, or an admin can change its reviewer")
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('links to the task’s thread instead of drawing it, and opens it in the thread view (2026-12-17)', () => {
        const root = { id: 'ROOT', spaceId: 'S1', author: { memberId: 'gagan', actingMode: 'direct' }, body: 'Can someone ship the launch?\nDetails below', postedAt: later(1), offset: 1,
            replyCount: 3, lastReplyAt: new Date().toISOString(), replyAuthors: [], reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false } as unknown as spaces.Message
        mount(task({ threadRoot: 'ROOT' }), { threadRootMessage: (id) => (id === 'ROOT' ? root : undefined) })
        const link = screen.getByRole('button', { name: /Open thread/ })
        // A preview of the thread, not the thread: its opening line, its replies and when it last moved.
        expect(link).toHaveTextContent('Can someone ship the launch?')
        expect(link).not.toHaveTextContent('Details below')
        expect(link).toHaveTextContent('3 replies · just now')
        expect(screen.queryByLabelText('Write about this task…')).not.toBeInTheDocument()
        fireEvent.click(link)
        expect(onOpenThread).toHaveBeenCalledWith('ROOT')
    })

    it('still links to a thread the stream has not loaded, and names one started with the task', () => {
        const { unmount } = mount(task({ threadRoot: 'ROOT' }))
        expect(screen.getByRole('button', { name: /Open thread/ })).toHaveTextContent('The task’s thread')
        unmount()
        const card = { id: 'ROOT', spaceId: 'S1', author: { memberId: 'arjun', actingMode: 'direct' }, body: 'Ship the launch', postedAt: later(1), offset: 1, replyCount: 1,
            task: task(), replyAuthors: [], reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false } as unknown as spaces.Message
        mount(task({ threadRoot: 'ROOT', updatedAt: later(2) }), { threadRootMessage: () => card })
        expect(screen.getByRole('button', { name: /Open thread/ })).toHaveTextContent(/Started with this task.*1 reply/)
    })

    it('posts the first message about a task with no thread to the task, not to a thread root, and the link to the thread appears', async () => {
        mount(task())
        expect(screen.getByText(/No thread yet/)).toBeInTheDocument()
        fireEvent.change(screen.getByLabelText('Write about this task…'), { target: { value: 'Kicking this off' } })
        fireEvent.click(screen.getByRole('button', { name: 'Send' }))
        fireEvent.click(await screen.findByRole('button', { name: /Open thread/ }))
        expect(onOpenThread).toHaveBeenCalledWith('ROOT')
        expect(sent('spaces:postMessage')).toEqual([{ orgId: 'org', spaceId: 'S1', taskId: task().id, body: 'Kicking this off' }])
    })

    it('gives a reader the task and no way to change it', () => {
        mount(task({ assignee: 'gagan', description: 'Read me' }), { writable: false })
        expect(screen.getByRole('heading', { name: 'Ship the launch' })).toBeInTheDocument()
        expect(screen.queryByLabelText('Title')).not.toBeInTheDocument()
        expect([button('Hand on'), button('Mark blocked'), button('Edit'), button('Add a link')]).toEqual([null, null, null, null])
        expect(screen.getByText('No thread yet.')).toBeInTheDocument()
    })

    it('says so for a task that is not there, with the way back', async () => {
        stored = task()
        invoke.mockRejectedValueOnce(new Error('no such task'))
        render(<TaskView orgId="org" space={space} spaceLabel="#launch" members={members} selfMemberId="arjun" writable taskId="GONE" tasks={[]} onBack={onBack} onOpenTask={onOpenTask} onOpenThread={onOpenThread} />)
        expect(await screen.findByRole('alert')).toHaveTextContent('This task is not here, or you cannot read it')
        fireEvent.click(screen.getByRole('button', { name: 'All tasks' }))
        expect(onBack).toHaveBeenCalled()
    })
})
