import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { resetTaskStore } from '@/lib/spaces-tasks'
import { MessageTaskDialog } from './message-task-dialog'
import { members, names, task } from './task-fixtures.test-util'

// Create task from a message (2026-12-30).

let listed: spaces.Task[]
let failures: number
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>): Promise<unknown> => {
    if (channel === 'spaces:listTasks') return { tasks: listed, refs: [] }
    if (channel === 'spaces:createTask') {
        if (failures-- > 0) throw new Error('The server took too long')
        return { task: task({ id: 'T9', title: String(args.title) }) }
    }
    throw new Error(`unexpected ${channel}`)
})
const onOpenTask = vi.fn()
const onClose = vi.fn()
const nova = { id: 'nova', displayName: 'Nova', kind: 'agent', role: 'member' } as spaces.Member
const mount = (body: string, here = members) => render(
    <MessageTaskDialog orgId="org" spaceId="S1" spaceLabel="#launch" message={{ id: 'M1', body } as spaces.Message} members={here} roster={[...members, nova]} names={new Map([...names, ['nova', 'Nova']])}
        selfMemberId="arjun" onOpenTask={onOpenTask} onClose={onClose} />)
const created = () => invoke.mock.calls.filter(([channel]) => channel === 'spaces:createTask').map(([, args]) => args)

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    vi.clearAllMocks()
    listed = []
    failures = 0
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('a task from a message', () => {
    it('opens with the agent and the words, and links back to the message', async () => {
        mount('[@Release Bot](#member:bot) cut the release')
        expect(screen.getByLabelText('Title')).toHaveValue('cut the release')
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        expect(created()).toEqual([expect.objectContaining({ title: 'cut the release', assignee: 'bot', source: 'M1', key: expect.any(String) })])
    })

    it('keeps the draft when a save fails, and sends it again under the same key', async () => {
        failures = 1
        mount('[@Release Bot](#member:bot) cut the release')
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('took too long')
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(onClose).toHaveBeenCalled())
        const [first, second] = created()
        expect(second).toEqual(first)
        // Another dialog is another draft.
        cleanup()
        mount('[@Release Bot](#member:bot) cut the release')
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(created()).toHaveLength(3))
        expect(created()[2]!.key).not.toBe(first!.key)
    })

    it('asks who it is for when the message mentions two agents', () => {
        mount('[@Release Bot](#member:bot) [@Nova](#member:nova) who can take this?', [...members, nova])
        expect(screen.getByText(/mentions Release Bot and Nova/)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: 'Assignee' }))
        fireEvent.click(screen.getByRole('option', { name: /Nova/ }))
        expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled()
    })

    it('says when the agent has left, and waits for another choice', () => {
        mount('[@Nova](#member:nova) check this')
        expect(screen.getByText(/Nova is no longer in this space/)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled()
    })

    it('shows the task the message already has, and still allows another', async () => {
        listed = [task({ id: 'T1', title: 'Cut 1.3', source: 'M1' }), task({ id: 'T2', title: 'Unrelated' })]
        mount('[@Release Bot](#member:bot) cut the release')
        fireEvent.click(await screen.findByRole('button', { name: 'Cut 1.3' }))
        expect(onOpenTask).toHaveBeenCalledWith('T1')
        expect(screen.getByText(/already has a task/)).not.toHaveTextContent('Unrelated')
        expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled()
    })
})
