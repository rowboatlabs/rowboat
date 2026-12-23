import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <div data-testid="raw">{body}</div> }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn(), useAgentCapabilities: () => new Map([['A1', { stop: true }]]) }))
vi.mock('@/lib/spaces-access', () => ({ useSpaceAccess: () => ({ writable: true }), canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

import { SpaceInvocationsProvider } from './invocation-lines'
import { HuddleDoneLine, HuddleMoreLine, HuddleTaskCard } from './huddle-task-card'
import { huddleMoreBody } from '@/lib/huddle-post'
import { oldHuddleTasksBody as huddleTasksBody } from '@/lib/huddle-old-tasks.fixture'
import { HUDDLE_CARRY_ON } from '@/lib/huddle-tasks'

afterEach(cleanup)

const body = huddleTasksBody({ id: 'A1', name: 'Atlas' }, [
    { kind: 'pr', title: 'Scroll the settings page', detail: 'Under 700px.', quote: 'make it scroll', asked: true },
    { kind: 'pr', title: 'Throttle the observer', detail: '', quote: '', asked: true },
    { kind: 'issue', title: 'Dark mode logo', detail: '', quote: '', asked: true },
])
const message = { id: 'M1', spaceId: 'S1', threadRoot: 'R1', offset: 2, author: { memberId: 'G', actingMode: 'direct' }, body, postedAt: '2026-12-01T10:24:00Z' } as unknown as spaces.Message
const says = (offset: number, text: string, extra: object = {}) => ({ id: `r${offset}`, spaceId: 'S1', threadRoot: 'R1', offset, author: { memberId: 'A1', actingMode: 'direct' }, body: text, postedAt: '2026-12-01T10:41:00Z', ...extra }) as unknown as spaces.Message
const run = (state: string, extra: object = {}) => ({ id: 'I1', agentId: 'A1', state, conversation: { spaceId: 'S1', threadRootId: 'R1' }, trigger: { messageId: 'M1', authorId: 'G', body }, createdAt: '2026-12-01T10:24:01Z', updatedAt: '2026-12-01T10:24:01Z', ...extra }) as unknown as spaces.Invocation

const invoke = vi.fn(async (channel: string) => {
    if (channel === 'spaces:decideApproval') return { approval: { ...approval, state: 'allowed', updatedAt: '2026-12-01T11:00:00Z' } }
    if (channel === 'spaces:cancelInvocation') return { invocation: run('cancelled') }
    return { message: { id: 'N1' }, invocations: [] }
})
const approval = { id: 'P1', agentId: 'A1', conversation: { spaceId: 'S1', threadRootId: 'R1' }, title: 'Run a command', detail: 'git push', choices: ['allow_once', 'allow_always', 'deny'], state: 'open', updatedAt: '2026-12-01T10:30:00Z' }

beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

const show = (replies: spaces.Message[], runs: spaces.Invocation[]) => render(
    <SpaceInvocationsProvider byMessage={new Map([['M1', runs]])} orgId="O1" selfId="G" isAdmin={false}>
        <HuddleTaskCard orgId="O1" message={message} replies={replies} memberNames={new Map([['A1', 'Atlas']])} />
    </SpaceInvocationsProvider>,
)
const first = says(3, 'Done: 1. Scroll the settings page\nhttps://github.com/o/r/pull/1460')
const rows = () => screen.getAllByTestId('huddle-task-status')

describe('a huddle’s task card', () => {
    it('shows the task it is on and what it is doing, and stops it', async () => {
        show([first], [run('working', { activity: 'is editing src/thread-pane.tsx' })])
        expect(screen.getByRole('heading', { name: 'Throttle the observer' })).toBeInTheDocument()
        expect(screen.getByText('Atlas is on 2 of 3')).toBeInTheDocument()
        expect(screen.getByText('Editing thread-pane.tsx')).toBeInTheDocument()
        expect(screen.getByRole('img', { name: '1 of 3 done' })).toBeInTheDocument()
        expect(screen.getByRole('link', { name: 'PR #1460' })).toHaveAttribute('href', 'https://github.com/o/r/pull/1460')
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:cancelInvocation', { orgId: 'O1', invocationId: 'I1' }))
    })

    it('opens a task onto what was said about it', () => {
        show([], [])
        fireEvent.click(screen.getByRole('button', { name: 'Scroll the settings page' }))
        expect(screen.getByText('“make it scroll”')).toBeInTheDocument()
        expect(screen.getByText('Under 700px.')).toBeInTheDocument()
        // Nothing was said about this one.
        expect(screen.getByRole('button', { name: 'Dark mode logo' })).toBeDisabled()
    })

    it('asks for the OK it is waiting for, and decides it', async () => {
        show([first, says(4, 'x', { approval })], [run('waiting', { activity: 'needs approval' })])
        expect(screen.getByRole('heading', { name: 'Atlas needs your OK' })).toBeInTheDocument()
        expect(screen.getByText('git push')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:decideApproval', { orgId: 'O1', spaceId: 'S1', approvalId: 'P1', decision: 'allow_once' }))
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull())
    })

    it('leaves a super agent’s request to its own card, and says when it only needs an answer', () => {
        show([says(4, 'x', { approval: { ...approval, action: { kind: 'delete_agent', agentId: 'A9' } } })], [run('waiting')])
        expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
        cleanup()
        show([], [run('waiting', { activity: 'asks which page' })])
        expect(screen.getByRole('heading', { name: 'Atlas needs you' })).toBeInTheDocument()
    })

    it('waits for an agent that has not picked them up, and can be cancelled', () => {
        show([], [run('pending')])
        expect(screen.getByRole('heading', { name: 'Waiting for Atlas' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    })

    it('says when all are done', () => {
        show([first, says(4, 'Done: 2. Throttle the observer'), says(5, 'Done: 3. Dark mode logo https://github.com/o/r/issues/9')], [run('done')])
        expect(screen.getByRole('heading', { name: 'All three done' })).toBeInTheDocument()
        expect(screen.getByText('2 pull requests, 1 issue')).toBeInTheDocument()
        expect(rows().every((r) => r.dataset.done === 'true')).toBe(true)
        expect(screen.queryByRole('button', { name: /Carry on|Try again/ })).toBeNull()
    })

    it('says why it failed, and hands back only what is left', async () => {
        show([first], [run('failed', { error: 'out of credits' })])
        expect(screen.getByRole('heading', { name: 'Atlas couldn’t finish' })).toBeInTheDocument()
        expect(screen.getByText('out of credits')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:postMessage', expect.objectContaining({ orgId: 'O1', spaceId: 'S1', threadRoot: 'R1', body: expect.stringContaining('2. Throttle the observer') })))
        const posted = (invoke.mock.calls.find((c) => c[0] === 'spaces:postMessage') as unknown as [string, { body: string }])[1].body
        expect(posted).not.toContain('Scroll the settings page')
        expect(posted.startsWith('[@Atlas](#member:A1)')).toBe(true)
    })

    it('offers to carry on when it was stopped or ended early', () => {
        show([first], [run('cancelled')])
        expect(screen.getByRole('heading', { name: 'Stopped' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Carry on' })).toBeInTheDocument()
        cleanup()
        // A finished run is no longer listed.
        show([first], [])
        expect(screen.getByRole('heading', { name: '2 left' })).toBeInTheDocument()
    })

    it('does not claim a task while it only answers a question, and takes up the tasks again when told to carry on', () => {
        const ask = run('working', { id: 'I2', createdAt: '2026-12-01T11:00:00Z', trigger: { messageId: 'M9', authorId: 'G', body: 'does it cover billing?' } })
        show([first], [run('cancelled'), ask])
        expect(screen.getByText('Atlas is working')).toBeInTheDocument()
        expect(screen.queryByText(/is on 2 of 3/)).toBeNull()
        cleanup()
        show([first], [run('failed'), run('working', { id: 'I3', createdAt: '2026-12-01T11:00:00Z', trigger: { messageId: 'M9', authorId: 'G', body: `@Atlas ${HUDDLE_CARRY_ON}:` } })])
        expect(screen.getByText('Atlas is on 2 of 3')).toBeInTheDocument()
    })

    it('shows the message the agent got from its menu', async () => {
        show([], [])
        expect(screen.queryByTestId('raw')).toBeNull()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Task options' }), { key: 'Enter' })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Show the message Atlas got' }))
        expect(screen.getByTestId('raw')).toHaveTextContent('here are the tasks from our huddle')
    })

    it('adds a task in the thread, numbered after the rest', async () => {
        show([first], [run('done')])
        const input = screen.getByRole('textbox', { name: 'Add a task for Atlas' })
        expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
        fireEvent.change(input, { target: { value: 'Check the icons' } })
        fireEvent.click(screen.getByRole('button', { name: 'Kind: PR' }))
        fireEvent.click(screen.getByRole('button', { name: 'Add' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:postMessage', { orgId: 'O1', spaceId: 'S1', threadRoot: 'R1', body: huddleMoreBody({ id: 'A1', name: 'Atlas' }, { n: 4, kind: 'issue', title: 'Check the icons' }) }))
        await waitFor(() => expect(input).toHaveValue(''))
    })

    it('counts a task added later, and reopens a finished list for it', () => {
        const added = says(6, huddleMoreBody({ id: 'A1', name: 'Atlas' }, { n: 4, kind: 'pr', title: 'Check the icons' }), { author: { memberId: 'G' } })
        show([first, says(4, 'Done: 2. x'), says(5, 'Done: 3. x'), added], [run('working', { id: 'I4', createdAt: '2026-12-01T12:00:00Z', trigger: { messageId: 'r6', authorId: 'G', body: added.body } })])
        expect(rows()).toHaveLength(4)
        expect(screen.getByText('Atlas is on 4 of 4')).toBeInTheDocument()
        cleanup()
        const onOpen = vi.fn()
        render(<HuddleMoreLine message={added} title="Check the icons" name="You" onOpen={onOpen} />)
        fireEvent.click(screen.getByRole('button', { name: /You added Check the icons/ }))
        expect(onOpen).toHaveBeenCalled()
    })

    it('puts a done reply on one line that opens it', () => {
        const onOpen = vi.fn()
        render(<HuddleDoneLine message={first} titles={['Scroll the settings page']} name="Atlas" onOpen={onOpen} />)
        fireEvent.click(screen.getByRole('button', { name: /Atlas finished Scroll the settings page/ }))
        expect(onOpen).toHaveBeenCalled()
    })
})
