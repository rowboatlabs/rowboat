import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/toast', () => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

import { HuddleDialog } from './huddle-dialog'

afterEach(cleanup)

// Huddles phase 1 (2026-11-24, docs/huddles.md): paste a standup, review what
// the extractor picked up, and hand the approved tasks to your own agent in a
// Session thread.

const me = { id: 'gagan', displayName: 'Gagan', kind: 'human' } as spaces.Member
const atlas = { id: 'AGENT1', displayName: 'Atlas', kind: 'agent', ownerId: 'gagan' } as spaces.Member
const theirs = { id: 'AGENT2', displayName: 'Scout', kind: 'agent', ownerId: 'arjun' } as spaces.Member

const extract = {
    summary: { done: ['Shipped the refresh fix'], broken: ['Thread pane flickers'], asked: [] },
    tasks: [
        { kind: 'pr', title: 'Stop the flicker', detail: 'Throttle the observer.', quote: 'it flickers', asked: false },
        { kind: 'issue', title: 'Android icons are wrong', detail: '', quote: 'file an issue', asked: true },
    ],
}

const posts: Array<Record<string, unknown>> = []
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>) => {
    if (channel === 'spaces:extractHuddle') return extract
    if (channel === 'spaces:postMessage') {
        posts.push(args)
        const id = args.threadRoot ? 'REPLY1' : 'ROOT1'
        return { message: { id, offset: posts.length }, invocations: [] }
    }
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    posts.length = 0
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

const renderDialog = (members: spaces.Member[], onPosted = vi.fn(), onClose = vi.fn()) => {
    render(<HuddleDialog orgId="org-1" selfMemberId="gagan" spaceId="S1" members={members} roots={[]} names={new Map()} onPosted={onPosted} onClose={onClose} />)
    return { onPosted, onClose }
}

describe('HuddleDialog', () => {
    it('offers only your own agents', () => {
        renderDialog([me, atlas, theirs])
        const picker = screen.getByRole('combobox')
        expect(picker).toHaveTextContent('Atlas')
        expect(picker).not.toHaveTextContent('Scout')
    })

    it('says to add an agent when none of yours is in the space', () => {
        renderDialog([me, theirs])
        expect(screen.getByText(/Add one of your agents/)).toBeInTheDocument()
    })

    it('picks up tasks, lets you edit and untick them, and hands the approved ones to the agent in a session', async () => {
        const { onPosted, onClose } = renderDialog([me, atlas])
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'I shipped the fix. It flickers.' } })
        fireEvent.click(screen.getByRole('button', { name: 'Pick up tasks' }))

        await waitFor(() => expect(screen.getAllByTestId('huddle-task')).toHaveLength(2))
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas', transcript: 'I shipped the fix. It flickers.' })
        expect(screen.getByText('Shipped the refresh fix')).toBeInTheDocument()

        fireEvent.change(screen.getByRole('textbox', { name: 'Task 1 title' }), { target: { value: 'Stop the thread pane flicker' } })
        fireEvent.click(screen.getByRole('checkbox', { name: 'Approve task 2' }))
        fireEvent.click(screen.getByRole('button', { name: 'Approve 1 task' }))

        await waitFor(() => expect(onPosted).toHaveBeenCalledWith('ROOT1'))
        expect(onClose).toHaveBeenCalled()
        expect(posts).toHaveLength(2)
        expect(posts[0]).toMatchObject({ orgId: 'org-1', spaceId: 'S1', session: { title: expect.stringMatching(/^Huddle with Atlas · /) } })
        expect(posts[0]!.body).toContain('**Still broken**\n- Thread pane flickers')
        expect(posts[1]).toMatchObject({ threadRoot: 'ROOT1' })
        const tasksBody = posts[1]!.body as string
        expect(tasksBody.startsWith('[@Atlas](#member:AGENT1)')).toBe(true)
        expect(tasksBody).toContain('1. **PR:** Stop the thread pane flicker')
        expect(tasksBody).not.toContain('Android')
    })

    it('posts the summary alone without mentioning the agent', async () => {
        const { onPosted } = renderDialog([me, atlas])
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'standup' } })
        fireEvent.click(screen.getByRole('button', { name: 'Pick up tasks' }))
        await waitFor(() => expect(screen.getByRole('button', { name: 'Post summary only' })).toBeInTheDocument())
        fireEvent.click(screen.getByRole('button', { name: 'Post summary only' }))
        await waitFor(() => expect(onPosted).toHaveBeenCalledWith('ROOT1'))
        expect(posts).toHaveLength(1)
        expect(posts[0]!.body).not.toContain('#member:')
    })

    it('adds a task the extractor missed', async () => {
        renderDialog([me, atlas])
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'standup' } })
        fireEvent.click(screen.getByRole('button', { name: 'Pick up tasks' }))
        await waitFor(() => expect(screen.getAllByTestId('huddle-task')).toHaveLength(2))
        const add = screen.getByRole('textbox', { name: 'Add a task' })
        fireEvent.change(add, { target: { value: 'Add the Mobile line to the PR template' } })
        fireEvent.keyDown(add, { key: 'Enter' })
        expect(screen.getAllByTestId('huddle-task')).toHaveLength(3)
        expect(screen.getByRole('button', { name: 'Approve 3 tasks' })).toBeInTheDocument()
    })
})
