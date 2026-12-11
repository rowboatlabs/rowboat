import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { SpaceContentTabs } from './space-content-tabs'
import { SpaceGraphView } from './space-graph-view'

// The canvas is force-graph's and needs a real 2D context, so it is a stand-in
// that takes every call; these tests cover what the view says before there is
// a graph to draw, what surrounds the canvas once there is, and where the tab
// is offered.
vi.mock('force-graph', () => ({
    default: class {
        constructor() {
            const fg: unknown = new Proxy(() => undefined, { get: (_target, key) => (key === 'graphData' ? (data?: unknown) => (data === undefined ? { nodes: [], links: [] } : fg) : key === 'zoom' ? () => 1 : () => fg) })
            return fg as object
        }
    },
}))
// The Team map opens first and has its own tests (space-team-view.test.tsx); here it has nothing to draw.
vi.mock('@/hooks/use-space-invocations', () => ({ useSpaceInvocations: () => new Map() }))
vi.mock('@/lib/spaces-my-threads', async (actual) => ({
    ...(await actual<typeof import('@/lib/spaces-my-threads')>()),
    useMyThreads: () => ({ loaded: true, threads: [] }),
}))
// The header's Tasks tab counts the tasks waiting on you (2026-12-10, PR #1613); its count is tested in spaces-my-tasks.test.ts.
vi.mock('@/lib/spaces-my-tasks', async (actual) => ({
    ...(await actual<typeof import('@/lib/spaces-my-tasks')>()),
    useWaitingOnYou: () => 0,
}))
vi.mock('@/lib/spaces-read-state', () => ({ streamBadge: () => ({ unread: 0, forYou: 0 }), useReadStateVersion: () => 0 }))

const space = (graph: boolean): spaces.Space => ({ id: 'S1', name: 'Engineering', createdAt: '2026-11-12T00:00:00.000Z', kind: 'shared', visibility: 'private', isDefault: false, archived: false, graph })
const answer = (status: spaces.SpaceGraph['status'], pending = 0): spaces.SpaceGraph => ({ status, now: '2026-11-12T00:00:00.000Z', pending, threads: [], entities: [], edges: [] })
const invoke = vi.fn()
/** What Harbor answers: the graph asked for (or its failure), and a team nobody has asked anything of. */
const serve = (graph: spaces.SpaceGraph | Error) => invoke.mockImplementation(async (channel: string) => {
    if (channel === 'spaces:getSpaceTeam') return { since: '2026-10-13T00:00:00.000Z', links: [] }
    if (graph instanceof Error) throw graph
    return graph
})
/** The tab opens on Team; these tests are about the other map. */
const openTopics = async () => fireEvent.click(await screen.findByRole('button', { name: 'Topics' }))
const view = async (admin: boolean, onOpenSettings = vi.fn()) => { render(<SpaceGraphView orgId="O1" space={space(true)} members={[]} selfId="M1" admin={admin} refreshTick={0} onOpenThread={vi.fn()} onOpenSettings={onOpenSettings} />); await openTopics() }

const day = (n: number) => new Date(Date.parse('2026-11-12T00:00:00.000Z') - n * 86_400_000).toISOString()
const thread = (id: string, title: string, kind: spaces.GraphThreadKind = 'feature'): spaces.GraphThread => ({ rootMessageId: id, title, startedAt: day(2), lastAt: day(1), messageCount: 4, kind, kindProbability: 0.9, resolved: 0.2, decision: 0.2, importance: 2 })
const edge = (rootMessageId: string, entityId: string): spaces.GraphEdge => ({ rootMessageId, entityId, relation: 'subject', probability: 0.9, strength: 0.9, events: [{ at: day(1), share: 1 }] })
const ready: spaces.SpaceGraph = {
    status: 'ready', now: '2026-11-12T00:00:00.000Z', pending: 0,
    threads: [thread('T1', 'import slack'), thread('T2', 'slack import identity', 'decision')],
    entities: [
        { id: 'topic:slack import', kind: 'topic', label: 'Slack import', category: 'feature', aliases: [] },
        { id: 'member:M1', kind: 'member', label: 'Harsh', memberId: 'M1', aliases: [] },
        { id: 'member:A1', kind: 'member', label: 'Codex', memberId: 'A1', aliases: [] },
        { id: 'reference:acme/app#1381', kind: 'reference', label: '#1381', url: 'https://github.com/acme/app/pull/1381', aliases: [] },
    ],
    edges: [edge('T1', 'topic:slack import'), edge('T1', 'member:M1'), edge('T1', 'member:A1'), edge('T2', 'topic:slack import'), edge('T2', 'member:M1'), edge('T2', 'reference:acme/app#1381')],
}
const member = (id: string, displayName: string, kind: 'human' | 'agent'): spaces.Member => ({ id, displayName, kind, role: 'member' })
const map = async (onOpenThread = vi.fn()) => { render(<SpaceGraphView orgId="O1" space={space(true)} members={[member('M1', 'Harsh', 'human'), member('A1', 'Codex', 'agent')]} selfId="M1" admin={false} refreshTick={0} onOpenThread={onOpenThread} onOpenSettings={vi.fn()} />); await openTopics() }

beforeEach(() => { Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } }) })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('the space graph view', () => {
    it('asks for this space\'s graph', async () => {
        serve(answer('off'))
        await view(false)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getSpaceGraph', { orgId: 'O1', spaceId: 'S1' }))
    })

    it('off: tells a member who can turn it on, and gives an admin the way there', async () => {
        serve(answer('off'))
        await view(false)
        expect(await screen.findByText('The graph is off for this space')).toBeInTheDocument()
        expect(screen.getByText('An admin of this space can turn it on in Space settings.')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Open Space settings' })).not.toBeInTheDocument()
        cleanup()

        const onOpenSettings = vi.fn()
        await view(true, onOpenSettings)
        // An admin is told what turning it on sends before they are sent to the switch.
        expect(await screen.findByText(/sends this space’s messages to Jev/)).toBeInTheDocument()
        screen.getByRole('button', { name: 'Open Space settings' }).click()
        expect(onOpenSettings).toHaveBeenCalled()
    })

    it('says when the server has no Jev, when it is still building, and when the read failed', async () => {
        serve(answer('unavailable'))
        await view(true)
        expect(await screen.findByText('The graph is not available on this server')).toBeInTheDocument()
        cleanup()

        serve(answer('building', 12))
        await view(true)
        expect(await screen.findByText('Building the graph')).toBeInTheDocument()
        expect(screen.getByText(/12 threads to read/)).toBeInTheDocument()
        cleanup()

        serve(new Error('not a member of this space'))
        await view(true)
        expect(await screen.findByText('Could not load the graph')).toBeInTheDocument()
        expect(screen.getByText('not a member of this space')).toBeInTheDocument()
    })
})

describe('the map', () => {
    it('is one canvas with a legend, a search field and no other controls', async () => {
        serve(ready)
        await map()
        const legend = await screen.findByLabelText('Show only')
        expect(within(legend).getAllByRole('button').map((b) => b.textContent)).toEqual(['Topics', 'People', 'Agents', 'PRs and issues'])
        expect(screen.getByRole('combobox', { name: 'Search the graph…' })).toBeInTheDocument()
        expect(screen.queryByRole('slider')).not.toBeInTheDocument()
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
        // The legend is the one filter: a row shows only its type, and again shows everything.
        const topics = within(legend).getByRole('button', { name: 'Topics' })
        fireEvent.click(topics)
        expect(topics).toHaveAttribute('aria-pressed', 'true')
        fireEvent.click(topics)
        expect(topics).toHaveAttribute('aria-pressed', 'false')
    })

    it('search picks a thing, and its card lists who works on it, its pull requests and its threads, each of which opens', async () => {
        serve(ready)
        const onOpenThread = vi.fn()
        await map(onOpenThread)
        const search = await screen.findByRole('combobox', { name: 'Search the graph…' })
        // The field keeps focus: the arrow keys walk the results and Enter picks.
        fireEvent.change(search, { target: { value: 'c' } })
        const options = () => within(screen.getByRole('listbox', { name: 'Search results' })).getAllByRole('option')
        expect(options().map((o) => o.textContent)).toEqual(['CodexAgent', 'Slack importTopic'])
        fireEvent.keyDown(search, { key: 'ArrowDown' })
        expect(options()[1]).toHaveAttribute('aria-selected', 'true')
        fireEvent.keyDown(search, { key: 'Enter' })
        expect(search).toHaveValue('')

        const card = screen.getByLabelText('Slack import')
        expect(within(card).getByText(/Topic · feature · 2 threads/)).toBeInTheDocument()
        expect(within(card).getByText('Who works on it')).toBeInTheDocument()
        fireEvent.click(within(card).getByRole('button', { name: /import slack/ }))
        expect(onOpenThread).toHaveBeenCalledWith('T1')

        // A name in a card moves the pick there.
        fireEvent.click(within(card).getByRole('button', { name: 'Harsh' }))
        const person = screen.getByLabelText('Harsh')
        expect(within(person).getByText('Works on')).toBeInTheDocument()
        expect(within(person).getByText('Recent threads')).toBeInTheDocument()
        fireEvent.click(within(person).getByRole('button', { name: '#1381' }))
        expect(within(screen.getByLabelText('#1381')).getByRole('link', { name: 'Open on GitHub' })).toHaveAttribute('href', 'https://github.com/acme/app/pull/1381')
        fireEvent.click(within(screen.getByLabelText('#1381')).getByRole('button', { name: 'Close' }))
        expect(screen.queryByLabelText('#1381')).not.toBeInTheDocument()
    })

    it('says so when a search finds nothing', async () => {
        serve(ready)
        await map()
        fireEvent.change(await screen.findByRole('combobox', { name: 'Search the graph…' }), { target: { value: 'billing' } })
        expect(screen.getByText('Nothing in the graph by that name.')).toBeInTheDocument()
    })
})

describe('the Graph tab', () => {
    const tabs = (direct: boolean) => render(<SpaceContentTabs orgId="O1" spaceId="S1" direct={direct} entries={[]} unreadAssetIds={new Set()} selection={{ kind: 'general' }} onSelect={vi.fn()} />)

    it('is in every shared space, graph on or not, and in no DM', () => {
        tabs(false)
        expect(screen.getByRole('button', { name: /Graph/ })).toBeInTheDocument()
        cleanup()
        tabs(true)
        expect(screen.queryByRole('button', { name: /Graph/ })).not.toBeInTheDocument()
    })

    it('opens on Team, and Topics is one click away', async () => {
        serve(answer('off'))
        render(<SpaceGraphView orgId="O1" space={space(false)} members={[]} selfId="M1" admin={false} refreshTick={0} onOpenThread={vi.fn()} onOpenSettings={vi.fn()} />)
        expect(await screen.findByRole('button', { name: 'Team' })).toHaveAttribute('aria-pressed', 'true')
        expect(await screen.findByText('No agent has been asked for anything here')).toBeInTheDocument()
        // The knowledge graph is not asked for until its map is opened.
        expect(invoke).not.toHaveBeenCalledWith('spaces:getSpaceGraph', expect.anything())
        await openTopics()
        expect(await screen.findByText('The graph is off for this space')).toBeInTheDocument()
    })
})
