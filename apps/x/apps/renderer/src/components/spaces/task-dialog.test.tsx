import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import type { TaskDraft } from '@/lib/spaces-tasks'
import { NewTaskDialog } from './task-dialog'
import { members, task } from './task-fixtures.test-util'

// Opening a task (2026-12-01).

const onCreate = vi.fn(async (_draft: TaskDraft) => {})
const onClose = vi.fn()
const other = task({ id: 'T2', title: 'Draft the note' })
const epic = task({ id: 'T3', title: 'Ship 1.3' })

function mount(initial?: Partial<TaskDraft>, refs: spaces.TaskRefInfo[] = []) {
    return render(<NewTaskDialog orgId="org" spaceLabel="#launch" members={members} selfMemberId="arjun" tasks={[other, epic]} refs={refs}
        {...(initial ? { initial } : {})} onClose={onClose} onCreate={onCreate} />)
}
const pick = (label: string, name: RegExp) => {
    fireEvent.click(screen.getByRole('button', { name: label }))
    fireEvent.click(screen.getByRole('option', { name }))
}

afterEach(cleanup)
beforeEach(() => { onCreate.mockClear(); onCreate.mockImplementation(async () => {}); onClose.mockClear() })

describe('the new task dialog', () => {
    it('needs only a title, and sends only what was filled in', async () => {
        mount()
        expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: '  Fix the flaky test ' } })
        expect(screen.getByText(/any member can take it/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(onCreate).toHaveBeenCalledWith({ title: 'Fix the flaky test', key: expect.any(String) })
    })

    it('sends every field: description, assignee, reviewer, due date, the task it is part of and the ones it waits on', async () => {
        mount()
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Cut the release' } })
        fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Tag, build, publish.' } })
        pick('Assignee', /Release Bot/)
        pick('Reviewer', /Arjun/)
        fireEvent.change(screen.getByLabelText('Due'), { target: { value: '2026-12-10' } })
        pick('Pick a task', /Ship 1.3/)
        pick('Add a task', /Draft the note/)
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(onCreate).toHaveBeenCalledWith({
            title: 'Cut the release', description: 'Tag, build, publish.', assignee: 'bot', reviewer: 'arjun', due: '2026-12-10',
            parent: { spaceId: 'S1', taskId: 'T3' }, waitsOn: [{ spaceId: 'S1', taskId: 'T2' }], key: expect.any(String),
        })
    })

    it('says who will be told before saving, and nothing about a task for yourself', () => {
        mount()
        pick('Assignee', /Gagan/)
        expect(screen.getByText('Gagan will get a message in #launch about this task.')).toBeInTheDocument()
        pick('Assignee', /Arjun/)
        expect(screen.queryByText(/will get a message/)).not.toBeInTheDocument()
        expect(screen.queryByText(/any member can take it/)).not.toBeInTheDocument()
    })

    it('opens already part of a task when added from that task', async () => {
        mount({ parent: { spaceId: 'S1', taskId: 'T3' } }, [{ spaceId: 'S1', taskId: 'T3', title: 'Ship 1.3', status: 'open' }])
        expect(screen.getByRole('group', { name: 'Part of' })).toHaveTextContent('Ship 1.3')
        // One parent: with it named, there is nothing more to pick.
        expect(screen.queryByRole('button', { name: 'Pick a task' })).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Remove Ship 1.3' }))
        expect(screen.getByRole('button', { name: 'Pick a task' })).toBeInTheDocument()
    })

    it('stays open with what was typed when Harbor refuses, and shows what it said', async () => {
        onCreate.mockRejectedValueOnce(new Error('gagan is not a member of this space'))
        mount()
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Cut the release' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('gagan is not a member of this space')
        expect(onClose).not.toHaveBeenCalled()
        expect(screen.getByLabelText('Title')).toHaveValue('Cut the release')
    })
})
