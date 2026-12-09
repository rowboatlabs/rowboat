import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { SpaceNavContext } from './space-nav'
import { SpaceTeamView } from './space-team-view'

// The Team map (2026-12-09): what it asks Harbor for, who it draws and who it
// folds away, and what a picked member's card says. Where each face sits is
// the model's (lib/space-team-model.test.ts).

const running = vi.hoisted(() => ({ list: [] as unknown[] }))
vi.mock('@/hooks/use-space-invocations', () => ({ useSpaceInvocations: () => new Map([['M', running.list]]) }))

const member = (id: string, displayName: string, kind: 'human' | 'agent', over: Partial<spaces.Member> = {}): spaces.Member => ({ id, displayName, kind, role: 'member', ...over })
const members = [
    member('arjun', 'Arjun', 'human'), member('ram', 'Ramnique', 'human'), member('prakhar', 'Prakhar', 'human'),
    member('claude', 'Claude Code', 'agent', { ownerId: 'ram', agentKind: 'claude-code', agentConnection: 'replicas' }),
    member('oss-pm', 'oss-pm', 'agent', { ownerId: 'arjun', agentKind: 'hermes' }),
    member('bob', 'Bob', 'agent', { ownerId: 'arjun', personal: true }),
]
const link = (fromId: string, agentId: string, count: number) => ({ fromId, agentId, count, lastAt: '2026-12-09T00:00:00.000Z' })
const team: spaces.SpaceTeam = { since: '2026-11-09T00:00:00.000Z', links: [link('arjun', 'claude', 392), link('ram', 'claude', 221), link('oss-pm', 'claude', 53), link('claude', 'oss-pm', 38), link('arjun', 'oss-pm', 13), link('arjun', 'bob', 2)] }
const space: spaces.Space = { id: 'S1', name: 'rowboat', createdAt: '2026-08-21T00:00:00.000Z', kind: 'shared', visibility: 'private', isDefault: true, archived: false, graph: false, dri: 'oss-pm' }
const work = (state: spaces.Invocation['state'], body: string, over: Partial<spaces.Invocation> = {}): spaces.Invocation => ({
    id: `I-${body}`, agentId: 'claude', conversation: { spaceId: 'S1', threadRootId: 'T9' }, trigger: { messageId: 'M', authorId: 'arjun', body },
    where: { spaceKind: 'shared', spaceName: 'rowboat' }, depth: 0, state, createdAt: '2026-12-09T00:00:00.000Z', updatedAt: '2026-12-09T00:00:00.000Z', ...over,
})

const invoke = vi.fn()
const onOpenThread = vi.fn()
const onOpenDirect = vi.fn()
const view = (refreshTick = 0) => render(<SpaceNavContext.Provider value={{ onOpenDirect } as never}>
    <SpaceTeamView orgId="O1" space={space} members={members} selfId="arjun" refreshTick={refreshTick} onOpenThread={onOpenThread} switcher={null} />
</SpaceNavContext.Provider>)
const face = (name: string) => screen.findByRole('button', { name })

beforeEach(() => {
    running.list = []
    invoke.mockImplementation(async (channel: string) => (channel === 'spaces:getSpaceTeam' ? team : {}))
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke, on: () => () => undefined } })
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers() })

describe('the Team map', () => {
    it('asks for the last 30 days, and again for another span at once', async () => {
        view()
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getSpaceTeam', { orgId: 'O1', spaceId: 'S1', days: 30 }))
        expect(await screen.findByText('719 requests · 3 people · 3 agents')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: '7 days' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getSpaceTeam', { orgId: 'O1', spaceId: 'S1', days: 7 }))
    })

    it('waits for a burst of events to settle before it asks again', async () => {
        vi.useFakeTimers()
        const { rerender } = view()
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        const asks = () => invoke.mock.calls.filter(([channel]) => channel === 'spaces:getSpaceTeam').length
        expect(asks()).toBe(1)
        for (const tick of [1, 2, 3]) rerender(<SpaceNavContext.Provider value={{ onOpenDirect } as never}><SpaceTeamView orgId="O1" space={space} members={members} selfId="arjun" refreshTick={tick} onOpenThread={onOpenThread} switcher={null} /></SpaceNavContext.Provider>)
        await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
        expect(asks()).toBe(1)
        await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
        expect(asks()).toBe(2)
    })

    it('draws who was asked often, with the count on each line, and folds the rest away until asked', async () => {
        view()
        for (const name of ['Arjun', 'Ramnique', 'Claude Code', 'oss-pm']) expect(await face(name)).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Bob' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Prakhar' })).not.toBeInTheDocument()
        expect(screen.getByTitle('Arjun asked Claude Code 392 times')).toHaveTextContent('392')
        expect(screen.getByTitle('oss-pm asked Claude Code 53 times')).toBeInTheDocument()
        expect(screen.queryByTitle('Arjun asked Bob 2 times')).not.toBeInTheDocument()
        // Whose each agent is, and which one runs the space.
        expect(within(await face('Claude Code')).getByText('Ramnique’s')).toBeInTheDocument()
        expect(within(await face('oss-pm')).getByText('Runs this space')).toBeInTheDocument()

        expect(screen.getByText('1 agent and 1 person with fewer than 5 requests are not shown.')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show everyone' }))
        expect(within(await face('Bob')).getByText('Yours · personal')).toBeInTheDocument()
        expect(screen.getByTitle('Arjun asked Bob 2 times')).toBeInTheDocument()
        expect(await face('Prakhar')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
        expect(screen.queryByRole('button', { name: 'Bob' })).not.toBeInTheDocument()
    })

    it('marks an agent that is working, or waiting on someone', async () => {
        running.list = [work('working', 'fix the build')]
        view()
        expect(within(await face('Claude Code')).getByRole('img', { name: 'Working now' })).toBeInTheDocument()
        expect(within(await face('oss-pm')).queryByRole('img')).not.toBeInTheDocument()
        cleanup()
        running.list = [work('waiting', 'push it', { activity: 'Waiting for approval: push to main' })]
        view()
        expect(within(await face('Claude Code')).getByRole('img', { name: 'Waiting on someone' })).toBeInTheDocument()
    })

    it('a picked member\'s card: what it is doing, who it gets work from, who it hands work to, and a way on from each', async () => {
        running.list = [work('working', '[@Claude Code](#member:claude) fix the build', { activity: 'Running tests' })]
        view()
        fireEvent.click(await face('Claude Code'))
        const card = screen.getByLabelText('Claude Code', { selector: '[data-slot="card"]' })
        expect(within(card).getByText('Claude Code · via Replicas · Ramnique’s')).toBeInTheDocument()

        expect(within(card).getByText('Right now')).toBeInTheDocument()
        expect(within(card).getByText('Running tests · asked by Arjun')).toBeInTheDocument()
        fireEvent.click(within(card).getByRole('button', { name: /@Claude Code fix the build/ }))
        expect(onOpenThread).toHaveBeenCalledWith('T9')

        const rows = (title: string) => { const heading = within(card).getByText(title); const out: string[] = []; for (let el = heading.nextElementSibling; el && el.tagName === 'BUTTON' && el.getAttribute('data-slot') === 'row-button'; el = el.nextElementSibling) out.push(el.textContent ?? ''); return out }
        expect(rows('Gets work from').map((t) => t.replace(/^[A-Z]{1,2}(?=[A-Za-z])/, ''))).toEqual([expect.stringContaining('Arjun392'), expect.stringContaining('Ramnique221'), expect.stringContaining('oss-pm53')])
        expect(rows('Hands work to')).toEqual([expect.stringContaining('oss-pm38')])

        fireEvent.click(within(card).getByRole('button', { name: 'Message Claude' }))
        expect(onOpenDirect).toHaveBeenCalledWith('O1', 'claude')

        // A name in the card moves the pick: a person's card says who they ask, and offers no message to yourself.
        fireEvent.click(within(card).getByRole('button', { name: /Arjun.*392/ }))
        const mine = screen.getByLabelText('Arjun', { selector: '[data-slot="card"]' })
        expect(within(mine).getByText('You')).toBeInTheDocument()
        expect(within(mine).getByText('Asks')).toBeInTheDocument()
        // The two requests of Bob are too few for the map, and are in the card all the same.
        expect(within(mine).getByRole('button', { name: /Bob/ })).toHaveTextContent('2')
        expect(within(mine).queryByRole('button', { name: /^Message/ })).not.toBeInTheDocument()
        fireEvent.click(within(mine).getByRole('button', { name: 'Close' }))
        expect(screen.queryByLabelText('Arjun', { selector: '[data-slot="card"]' })).not.toBeInTheDocument()
    })

    it('says so when nobody has asked an agent for anything, when nobody asked often, and when the read failed', async () => {
        invoke.mockImplementation(async () => ({ since: team.since, links: [] }))
        view()
        expect(await screen.findByText('No agent has been asked for anything here')).toBeInTheDocument()
        cleanup()

        invoke.mockImplementation(async () => ({ since: team.since, links: [link('arjun', 'bob', 2)] }))
        view()
        expect(await screen.findByText('Nothing asked often enough to draw')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show everyone' }))
        expect(await face('Bob')).toBeInTheDocument()
        cleanup()

        invoke.mockImplementation(async (channel: string) => { if (channel === 'spaces:getSpaceTeam') throw new Error('not a member of this space'); return {} })
        view()
        expect(await screen.findByText('Could not load the team')).toBeInTheDocument()
        expect(screen.getByText('not a member of this space')).toBeInTheDocument()
    })
})
