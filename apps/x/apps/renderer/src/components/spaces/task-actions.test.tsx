import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { toast } from '@/components/kit/toast'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { TaskActionDialog, useTaskMoves, type TaskPromptKind } from './task-actions'
import { later, members, task } from './task-fixtures.test-util'
import { clearToasts, toastsShown } from '@/test/toast'

// The changes to a task that need words, and Harbor's refusals (2026-12-01).

let refusal: string | null
const invoke = vi.fn(async (_channel: string, args: Record<string, unknown>): Promise<unknown> => {
    if (refusal) throw new Error(refusal)
    return { task: task({ ...(args as Partial<spaces.Task>), updatedAt: later(1) }) }
})
const onClose = vi.fn()

function mount(kind: TaskPromptKind, of: spaces.Task = task({ assignee: 'gagan' }), self = 'arjun') {
    return render(<TaskActionDialog orgId="org" prompt={{ kind, task: of }} members={members} selfMemberId={self} onClose={onClose} />)
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const sent = () => invoke.mock.calls.at(-1)?.[1]

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    refusal = null
    invoke.mockClear()
    onClose.mockClear()
    clearToasts()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('the task action dialog', () => {
    it('hands a task on to a member, with the note: neither is optional, and the member who has it is not offered', async () => {
        mount('hand_on')
        const confirm = screen.getByRole('button', { name: 'Hand on' })
        expect(confirm).toBeDisabled()
        type('Note', 'Half done; the retry path is left.')
        expect(confirm).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: 'Hand on to' }))
        expect(screen.queryByRole('option', { name: /Gagan/ })).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('option', { name: /Release Bot/ }))
        fireEvent.click(confirm)
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toEqual({ orgId: 'org', spaceId: 'S1', taskId: task().id, assignee: 'bot', note: 'Half done; the retry path is left.' })
    })

    it('blocks a task only with its reason', async () => {
        mount('block')
        expect(screen.getByRole('button', { name: 'Mark blocked' })).toBeDisabled()
        type('Why is it blocked?', '  Need the prices  ')
        fireEvent.click(screen.getByRole('button', { name: 'Mark blocked' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toMatchObject({ status: 'blocked', blocked: 'Need the prices' })
    })

    it('sends a task for review: a task with no reviewer has to name one first', async () => {
        mount('review')
        expect(screen.getByRole('button', { name: 'Send for review' })).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: 'Reviewer' }))
        fireEvent.click(screen.getByRole('option', { name: /Arjun/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Send for review' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toMatchObject({ status: 'in_review', reviewer: 'arjun' })
        expect(sent()).not.toHaveProperty('note')
    })

    it('sends a task that has a reviewer without asking for one, and carries the note', async () => {
        mount('review', task({ assignee: 'gagan', reviewer: 'arjun' }), 'gagan')
        expect(screen.queryByRole('button', { name: 'Reviewer' })).not.toBeInTheDocument()
        type('Note', 'Ready: see section 3.')
        fireEvent.click(screen.getByRole('button', { name: 'Send for review' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toMatchObject({ status: 'in_review', note: 'Ready: see section 3.' })
        expect(sent()).not.toHaveProperty('reviewer')
    })

    it('is Approve for the reviewer and Mark done for anyone else, and needs what came of it', async () => {
        const reviewed = task({ status: 'in_review', assignee: 'gagan', reviewer: 'arjun' })
        const { unmount } = mount('done', reviewed, 'arjun')
        expect(screen.getByRole('heading', { name: 'Approve' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled()
        type('What came of it?', 'Shipped in 1.3')
        fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toMatchObject({ status: 'done', result: 'Shipped in 1.3' })
        unmount()
        mount('done', task({ status: 'in_progress' }), 'gagan')
        expect(screen.getByRole('heading', { name: 'Mark done' })).toBeInTheDocument()
    })

    it('sends a task back to in progress with the reviewer’s note', async () => {
        mount('send_back', task({ status: 'in_review', assignee: 'gagan', reviewer: 'arjun' }))
        expect(screen.getByRole('button', { name: 'Send back' })).toBeDisabled()
        type('Note', 'The upgrade steps are missing.')
        fireEvent.click(screen.getByRole('button', { name: 'Send back' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toMatchObject({ status: 'in_progress', note: 'The upgrade steps are missing.' })
    })

    it('cancels a task, which is never deleted, with or without a note', async () => {
        mount('cancel')
        expect(screen.getByText(/cancelled, not deleted/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel task' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(sent()).toEqual({ orgId: 'org', spaceId: 'S1', taskId: task().id, status: 'cancelled' })
    })

    it('shows Harbor’s refusal as it came back, and stays open with what was typed', async () => {
        refusal = 'this task has a reviewer: only they can mark it done'
        mount('done', task({ status: 'in_review', reviewer: 'gagan' }), 'arjun')
        type('What came of it?', 'Done, I think')
        fireEvent.click(screen.getByRole('button', { name: 'Mark done' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('this task has a reviewer: only they can mark it done')
        expect(onClose).not.toHaveBeenCalled()
        expect(screen.getByLabelText('What came of it?')).toHaveValue('Done, I think')
    })
})

describe('moving a task to a status', () => {
    function Harness({ of, to, self = 'arjun', onRefused }: { of: spaces.Task; to: spaces.TaskStatus; self?: string; onRefused?: (message: string) => void }) {
        const moves = useTaskMoves({ orgId: 'org', members, selfMemberId: self, ...(onRefused ? { onRefused } : {}) })
        return <><button type="button" onClick={() => moves.moveTo(of, to)}>move</button>{moves.dialog}</>
    }
    const move = () => act(() => { fireEvent.click(screen.getByRole('button', { name: 'move' })) })

    it('writes open and in progress at once', async () => {
        render(<Harness of={task()} to="in_progress" />)
        move()
        await waitFor(() => expect(sent()).toMatchObject({ status: 'in_progress' }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it.each([
        ['blocked', 'Mark blocked'],
        ['in_review', 'Send for review'],
        ['done', 'Mark done'],
        ['cancelled', 'Cancel task'],
    ] as const)('asks for the words %s needs before writing anything', (to, heading) => {
        render(<Harness of={task()} to={to} />)
        move()
        expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalled()
    })

    it('treats the reviewer moving a task out of review as sending it back, which carries a note', () => {
        render(<Harness of={task({ status: 'in_review', reviewer: 'arjun' })} to="in_progress" />)
        move()
        expect(screen.getByRole('heading', { name: 'Send back' })).toBeInTheDocument()
    })

    it('does nothing for the status a task already has', () => {
        render(<Harness of={task()} to="open" />)
        move()
        expect(invoke).not.toHaveBeenCalled()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('hands a refusal of a change written at once to whoever asked, or toasts it', async () => {
        refusal = 'you are not a member of this space'
        const onRefused = vi.fn()
        const { unmount } = render(<Harness of={task()} to="in_progress" onRefused={onRefused} />)
        move()
        await waitFor(() => expect(onRefused).toHaveBeenCalledWith('you are not a member of this space'))
        expect(toastsShown()).toEqual([])
        unmount()
        render(<Harness of={task()} to="in_progress" />)
        move()
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('you are not a member of this space'))
    })
})
