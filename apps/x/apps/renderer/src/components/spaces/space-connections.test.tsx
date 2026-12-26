import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { SpaceConnectionsPanel } from './space-connections'

// Space settings → Connections (spec §8 Space connections, 2026-11-28) against
// a stand-in for Harbor's routes: what the panel says in each state a space
// can be in, what it sends when an admin connects an app and chooses what it
// posts, and what it shows of what the filter skipped. Since 2026-12-01
// (tools): what agents may do with a connection, an app connected only for
// them to use, and the record of how they used it.

const LINEAR = { slug: 'linear', name: 'Linear', logo: 'https://logos.test/linear.svg' }
// An app with actions and no events: connected for agents to use.
const CAL = { slug: 'cal', name: 'Cal.com' }
const space = { id: 'S1', name: 'eng', createdAt: '2026-11-28T00:00:00.000Z', kind: 'shared', visibility: 'private', isDefault: false, archived: false } as spaces.Space
const connection = (over: Partial<spaces.SpaceConnection> = {}): spaces.SpaceConnection => ({
    id: 'C1', spaceId: 'S1', memberId: 'conn-1', app: LINEAR, name: 'Linear – Eng', status: 'active', triggers: [], filter: true, paused: false, agentAccess: 'off', askBeforeChanges: true,
    createdBy: 'arjun', createdAt: '2026-11-28T00:00:00.000Z', posted: 0, skipped: 0, ...over,
})
const ISSUE = 'LINEAR_ISSUE_CREATED_TRIGGER'
const TYPES: spaces.ConnectionTriggerType[] = [
    {
        slug: ISSUE, name: 'Issue created', description: 'Fires when a new issue is created in a team',
        config: { type: 'object', properties: { team_id: { type: 'string', title: 'Team' }, state: { type: 'string', title: 'State', enum: ['open', 'closed'] } }, required: ['team_id'] },
    },
    { slug: 'LINEAR_COMMENT_EVENT_TRIGGER', name: 'Comment added', description: 'Fires when someone comments on an issue', config: {} },
]

/** What the stand-in Harbor holds, and what it refuses next (by channel, in Harbor's words). */
let server: { connections: spaces.SpaceConnection[]; available: boolean; filterAvailable: boolean }
let refusals: Record<string, string>
let events: spaces.ConnectionEvent[]
let calls: spaces.ConnectionCall[]
/** Whether the catalogue says more apps matched than it sent. */
let truncated: boolean
let links = 0
/** The space's machine (2026-12-17), offered only where a test asks for it. */
let machineOffered: boolean
const MACHINE = { slug: 'rowboat_machine', name: 'Machine' }

type Args = Record<string, unknown> & { connectionId?: string }
const invoke = vi.fn(async (channel: string, args: Args) => {
    if (refusals[channel]) throw new Error(refusals[channel])
    const at = server.connections.findIndex((c) => c.id === args.connectionId)
    switch (channel) {
        case 'spaces:listSpaceConnections': return { ...server, connections: [...server.connections] }
        case 'spaces:listConnectionApps': {
            const all: spaces.ConnectionApp[] = [
                { ...LINEAR, description: 'Issue tracking', triggersCount: 3, toolsCount: 12 },
                { slug: 'github', name: 'GitHub', triggersCount: 1, toolsCount: 1 },
                { ...CAL, triggersCount: 0, toolsCount: 31 },
                ...(machineOffered ? [{ ...MACHINE, triggersCount: 0, toolsCount: 5 }] : []),
            ]
            const needle = typeof args.search === 'string' ? args.search.toLowerCase() : ''
            return { apps: all.filter((a) => a.name.toLowerCase().includes(needle)), available: server.available, ...(truncated ? { truncated } : {}) }
        }
        case 'spaces:listConnectionTriggers': return { triggers: args.app === CAL.slug ? [] : TYPES }
        case 'spaces:listConnectionCalls': return { calls }
        case 'spaces:createSpaceConnection': {
            // Nothing to authorise: Harbor answers the machine already active, with the control plane's "Connected" page.
            if (args.app === MACHINE.slug) {
                const machine = connection({ id: 'C8', app: MACHINE, name: 'Machine', status: 'active', agentAccess: 'write', askBeforeChanges: false })
                server.connections.push(machine)
                return { connection: machine, authorizeUrl: 'https://app.test/auth/connections/ready' }
            }
            const made = connection({ id: 'C9', name: (args.name as string | undefined) ?? 'Linear', status: 'pending' })
            server.connections.push(made)
            return { connection: made, authorizeUrl: 'https://connect.test/link/first' }
        }
        case 'spaces:openConnectionBrowser': return { url: 'https://live.test/browser' }
        case 'spaces:authorizeSpaceConnection': {
            const again: spaces.SpaceConnection = { ...server.connections[at]!, status: 'pending' }
            delete again.problem
            server.connections[at] = again
            // Mail has no authorisation page: Harbor answers a mailto: of its address (2026-12-10).
            if (again.app.slug === 'rowboat_mail') return { connection: again, authorizeUrl: `mailto:${again.address}` }
            return { connection: server.connections[at], authorizeUrl: `https://connect.test/link/again-${++links}` }
        }
        case 'spaces:updateSpaceConnection': {
            const current = server.connections[at]!
            const { triggers, name, filter, paused, agentAccess, askBeforeChanges } = args as { triggers?: spaces.ConnectionTriggerInput[]; name?: string; filter?: boolean; paused?: boolean; agentAccess?: spaces.ConnectionAgentAccess; askBeforeChanges?: boolean }
            server.connections[at] = {
                ...current,
                ...(name !== undefined ? { name } : {}),
                ...(filter !== undefined ? { filter } : {}),
                ...(paused !== undefined ? { paused } : {}),
                ...(agentAccess !== undefined ? { agentAccess } : {}),
                ...(askBeforeChanges !== undefined ? { askBeforeChanges } : {}),
                ...(triggers ? { triggers: triggers.map((t) => ({ slug: t.slug, name: TYPES.find((type) => type.slug === t.slug)!.name, config: t.config })) } : {}),
            }
            return { connection: server.connections[at] }
        }
        case 'spaces:deleteSpaceConnection':
            server.connections = server.connections.filter((c) => c.id !== args.connectionId)
            return {}
        case 'spaces:listConnectionEvents': return { events }
        case 'spaces:listMembers': return { members: [] }
        case 'spaces:listOrgMembers': return { members: [] }
    }
    throw new Error(`unexpected ${channel}`)
})

// A fresh org per test: the connections store is kept per org and space for the session.
let n = 0
let orgId: string
let open: ReturnType<typeof vi.spyOn>
const names = new Map([['arjun', 'Arjun'], ['harsh', 'Harsh'], ['scout', 'Linear Scout']])
const show = (writable = true) => render(<SpaceConnectionsPanel org={{ id: orgId }} space={space} names={names} writable={writable} />)
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)
const row = (name: string) => screen.findByRole('listitem', { name })

beforeEach(() => {
    orgId = `org-${++n}`
    server = { connections: [], available: true, filterAvailable: true }
    refusals = {}
    events = []
    calls = []
    truncated = false
    machineOffered = false
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    open = vi.spyOn(window, 'open').mockReturnValue(null)
    // The filter's switch measures itself, which jsdom cannot.
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
})
afterEach(() => {
    cleanup()
    open.mockRestore()
    vi.unstubAllGlobals()
})

describe('the Connections panel', () => {
    it('says plainly when this server connects no apps, and offers nothing to press', async () => {
        server.available = false
        show()
        expect(await screen.findByText('This server connects no apps to spaces.')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Connect an app' })).not.toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:listSpaceConnections', { orgId, spaceId: 'S1' })
    })

    it('empty: says so and offers Connect an app, which an archived space cannot use', async () => {
        show()
        expect(await screen.findByText('No apps are connected to this space')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Connect an app' })).toBeEnabled()
        cleanup()

        show(false)
        expect(await screen.findByRole('button', { name: 'Connect an app' })).toBeDisabled()
    })

    it('says when the list could not be read, and reads it again on request', async () => {
        refusals['spaces:listSpaceConnections'] = 'not a member of this space'
        show()
        expect(await screen.findByText('Could not load connections')).toBeInTheDocument()
        expect(screen.getByText('not a member of this space')).toBeInTheDocument()

        refusals = {}
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        expect(await screen.findByText('No apps are connected to this space')).toBeInTheDocument()
    })

    it('connects an app: search, pick, name it, then authorise in the browser, and choose what it posts once that lands', async () => {
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect an app' }))
        const dialog = await screen.findByRole('dialog', { name: 'Connect an app' })
        expect(await within(dialog).findByText('Linear')).toBeInTheDocument()
        // What each offers: its kinds of event and, since 2026-12-01, the actions an agent could run.
        expect(within(dialog).getByText('3 kinds of event · 12 actions · Issue tracking')).toBeInTheDocument()
        expect(within(dialog).getByText('1 kind of event · 1 action')).toBeInTheDocument()
        expect(within(dialog).queryByText(/Showing the first/)).not.toBeInTheDocument()

        // The search is the server's.
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search apps' }), { target: { value: 'lin' } })
        await waitFor(() => expect(sent('spaces:listConnectionApps')).toContainEqual({ orgId, search: 'lin' }))
        await waitFor(() => expect(within(dialog).queryByText('GitHub')).not.toBeInTheDocument())

        fireEvent.click(within(dialog).getByRole('button', { name: /Linear/ }))
        const name = await screen.findByRole('textbox', { name: 'Name' })
        expect(name).toHaveValue('Linear')
        fireEvent.change(name, { target: { value: 'Linear – Eng' } })
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))

        await waitFor(() => expect(open).toHaveBeenCalledWith('https://connect.test/link/first', '_blank', 'noopener,noreferrer'))
        expect(sent('spaces:createSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', app: 'linear', name: 'Linear – Eng' }])
        const made = await row('Linear – Eng')
        expect(within(made).getByText('Waiting for you to authorise Linear…')).toBeInTheDocument()
        expect(within(made).getByText('Waiting for authorisation')).toBeInTheDocument()
        // Nothing to choose until the app is authorised.
        expect(screen.queryByRole('form', { name: 'Edit Linear – Eng' })).not.toBeInTheDocument()

        // The person authorises in the browser; the next read finds it active and the editor opens on what it posts.
        server.connections[0] = { ...server.connections[0]!, status: 'active' }
        const editor = await screen.findByRole('form', { name: 'Edit Linear – Eng' }, { timeout: 5000 })
        expect(await within(editor).findByRole('checkbox', { name: 'Issue created' })).not.toBeChecked()
        expect(within(made).queryByText('Waiting for you to authorise Linear…')).not.toBeInTheDocument()
    }, 10_000)

    it('connects the space’s machine with no page to open: it is active at once (2026-12-17)', async () => {
        machineOffered = true
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect an app' }))
        const dialog = await screen.findByRole('dialog', { name: 'Connect an app' })
        fireEvent.click(await within(dialog).findByRole('button', { name: /Machine/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
        await waitFor(() => expect(sent('spaces:createSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', app: 'rowboat_machine', name: 'Machine' }]))
        const made = await row('Machine')
        expect(within(made).queryByText(/Waiting for/)).not.toBeInTheDocument()
        expect(open).not.toHaveBeenCalled()
    })

    it('shows Harbor’s refusal to connect in the dialog, as worded', async () => {
        refusals['spaces:createSpaceConnection'] = 'A connection bills to the Rowboat account of whoever connects it, and you have none here'
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect an app' }))
        fireEvent.click(await screen.findByRole('button', { name: /GitHub/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('A connection bills to the Rowboat account of whoever connects it, and you have none here')
        expect(open).not.toHaveBeenCalled()
    })

    it('pending: waits on the person, keeps asking, and opens the authorisation page again on a fresh address', async () => {
        server.connections = [connection({ status: 'pending' })]
        show()
        const pending = await row('Linear – Eng')
        expect(within(pending).getByText('Waiting for you to authorise Linear…')).toBeInTheDocument()
        // Pause is for a connection that posts.
        expect(within(pending).queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()

        fireEvent.click(within(pending).getByRole('button', { name: 'Open the authorisation page again' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/connect\.test\/link\/again-/), '_blank', 'noopener,noreferrer'))
        expect(sent('spaces:authorizeSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1' }])
        // A browser may block a page opened after a request: the same address is there as a link.
        expect(await within(pending).findByRole('link', { name: /The page did not open/ })).toHaveAttribute('href', open.mock.calls[0]![0])

        // Harbor sends no event when the person finishes: the panel reads the list again until it is no longer pending.
        const reads = sent('spaces:listSpaceConnections').length
        server.connections[0] = { ...server.connections[0]!, status: 'active' }
        expect(await within(pending).findByText('Active', {}, { timeout: 5000 })).toBeInTheDocument()
        expect(sent('spaces:listSpaceConnections').length).toBeGreaterThan(reads)
        // Authorised elsewhere, with nothing chosen yet: the row says what is next.
        expect(within(pending).getByRole('button', { name: 'Choose what it posts' })).toBeInTheDocument()
    }, 10_000)

    it('active: says who connected it, what it posts and how much, and pauses and resumes', async () => {
        server.connections = [connection({
            triggers: [{ slug: ISSUE, name: 'Issue created', config: { team_id: 'ENG' } }, { slug: ISSUE, name: 'Issue created', config: { team_id: 'OPS' } }],
            posted: 3, skipped: 1, lastEventAt: '2026-11-20T10:00:00.000Z',
        })]
        show()
        const active = await row('Linear – Eng')
        expect(within(active).getByText('Active')).toBeInTheDocument()
        expect(within(active).getByText('Linear · Connected by Arjun')).toBeInTheDocument()
        // The same event for two teams is two triggers, named once.
        expect(within(active).getByText('Posts: Issue created')).toBeInTheDocument()
        expect(within(active).getByText(/3 posted, 1 skipped this week/)).toHaveTextContent(/Last event /)
        expect(active.querySelector('img')).toHaveAttribute('src', LINEAR.logo)

        fireEvent.click(within(active).getByRole('button', { name: 'Pause' }))
        expect(await within(active).findByRole('button', { name: 'Resume' })).toBeInTheDocument()
        expect(within(active).getByText('Paused')).toBeInTheDocument()
        expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', paused: true }])

        fireEvent.click(within(active).getByRole('button', { name: 'Resume' }))
        expect(await within(active).findByText('Active')).toBeInTheDocument()
    })

    it('failed: shows what went wrong and reconnects through a fresh authorisation', async () => {
        server.connections = [connection({ status: 'failed', problem: 'Linear’s authorisation expired. Authorise it again to keep posting.', createdBy: 'gone' })]
        show()
        const failed = await row('Linear – Eng')
        expect(within(failed).getByText('Needs reconnecting')).toBeInTheDocument()
        expect(within(failed).getByRole('alert')).toHaveTextContent('Linear’s authorisation expired. Authorise it again to keep posting.')
        expect(within(failed).getByText('Linear · Connected by a former member')).toBeInTheDocument()

        fireEvent.click(within(failed).getByRole('button', { name: 'Reconnect' }))
        await waitFor(() => expect(open).toHaveBeenCalledTimes(1))
        expect(sent('spaces:authorizeSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1' }])
        expect(await within(failed).findByText('Waiting for you to authorise Linear…')).toBeInTheDocument()
    })

    it('disconnects only after a confirmation', async () => {
        server.connections = [connection()]
        show()
        fireEvent.click(within(await row('Linear – Eng')).getByRole('button', { name: 'Disconnect' }))
        const confirm = await screen.findByRole('alertdialog', { name: 'Disconnect Linear – Eng?' })
        expect(confirm).toHaveTextContent('Linear stops posting in eng, agents here can no longer use it, and its authorisation is removed. What it already posted stays.')
        expect(sent('spaces:deleteSpaceConnection')).toEqual([])

        fireEvent.click(within(confirm).getByRole('button', { name: 'Disconnect' }))
        expect(await screen.findByText('No apps are connected to this space')).toBeInTheDocument()
        expect(sent('spaces:deleteSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1' }])
    })
})

describe('choosing what a connection posts', () => {
    const edit = async () => {
        show()
        fireEvent.click(within(await row('Linear – Eng')).getByRole('button', { name: 'Edit' }))
        const editor = await screen.findByRole('form', { name: 'Edit Linear – Eng' })
        await within(editor).findByRole('checkbox', { name: 'Issue created' })
        return editor
    }

    it('lists the app’s triggers with their descriptions and draws each one’s settings from its schema', async () => {
        server.connections = [connection()]
        const editor = await edit()
        expect(sent('spaces:listConnectionTriggers')).toEqual([{ orgId, app: 'linear' }])
        expect(within(editor).getByText('Fires when a new issue is created in a team')).toBeInTheDocument()
        expect(within(editor).getByRole('checkbox', { name: 'Comment added' })).not.toBeChecked()
        // Nothing to fill until a trigger is chosen.
        expect(within(editor).queryByRole('textbox', { name: /Team/ })).not.toBeInTheDocument()

        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Issue created' }))
        expect(within(editor).getByRole('group', { name: 'Issue created settings' })).toBeInTheDocument()
        expect(within(editor).getByRole('textbox', { name: 'Team' })).toHaveValue('')
        expect(within(editor).getByRole('textbox', { name: 'Team' })).toBeRequired()
        // An enum is a choice, and an optional one may be left unset.
        const state = within(editor).getByRole('combobox', { name: 'State' })
        expect(within(state).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not set', 'open', 'closed'])

        // A trigger with no config has no form.
        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Comment added' }))
        expect(within(editor).queryByRole('group', { name: 'Comment added settings' })).not.toBeInTheDocument()
    })

    it('a required setting left empty blocks Save with a message beside it; filled, Save sends the whole set', async () => {
        server.connections = [connection()]
        const editor = await edit()
        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Issue created' }))
        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Comment added' }))
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))
        expect(await within(editor).findByText('Team is required')).toBeInTheDocument()
        expect(within(editor).getByRole('textbox', { name: 'Team' })).toHaveAttribute('aria-invalid', 'true')
        expect(sent('spaces:updateSpaceConnection')).toEqual([])

        fireEvent.change(within(editor).getByRole('textbox', { name: 'Team' }), { target: { value: 'ENG' } })
        expect(within(editor).queryByText('Team is required')).not.toBeInTheDocument()
        fireEvent.change(within(editor).getByRole('combobox', { name: 'State' }), { target: { value: '1' } })
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))

        await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit Linear – Eng' })).not.toBeInTheDocument())
        expect(sent('spaces:updateSpaceConnection')).toEqual([{
            orgId, spaceId: 'S1', connectionId: 'C1',
            triggers: [{ slug: ISSUE, config: { team_id: 'ENG', state: 'closed' } }, { slug: 'LINEAR_COMMENT_EVENT_TRIGGER', config: {} }],
        }])
        expect(within(await row('Linear – Eng')).getByText('Posts: Issue created, Comment added')).toBeInTheDocument()
    })

    it('opens on what the connection already posts, renames it, and unticking a trigger drops it from the set', async () => {
        server.connections = [connection({ triggers: [
            { slug: ISSUE, name: 'Issue created', config: { team_id: 'ENG' } },
            { slug: 'LINEAR_COMMENT_EVENT_TRIGGER', name: 'Comment added', config: {} },
        ] })]
        const editor = await edit()
        expect(within(editor).getByRole('checkbox', { name: 'Issue created' })).toBeChecked()
        expect(within(editor).getByRole('textbox', { name: 'Team' })).toHaveValue('ENG')

        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Comment added' }))
        fireEvent.change(within(editor).getByRole('textbox', { name: 'Name' }), { target: { value: 'Linear issues' } })
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))

        expect(await row('Linear issues')).toBeInTheDocument()
        // The untouched trigger goes back exactly as it was, so Harbor keeps it rather than making it again.
        expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', name: 'Linear issues', triggers: [{ slug: ISSUE, config: { team_id: 'ENG' } }] }])
    })

    it('shows what Harbor refused beside Save, as it worded it, and keeps what was typed', async () => {
        server.connections = [connection()]
        const editor = await edit()
        fireEvent.click(within(editor).getByRole('checkbox', { name: 'Issue created' }))
        fireEvent.change(within(editor).getByRole('textbox', { name: 'Team' }), { target: { value: 'NOPE' } })
        // As the desktop delivers a handler's error: wrapped by its IPC.
        refusals['spaces:updateSpaceConnection'] = "Error invoking remote method 'spaces:updateSpaceConnection': SpacesRequestError: Issue created needs team_id"
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))

        expect(await within(editor).findByText('Issue created needs team_id')).toBeInTheDocument()
        expect(within(editor).getByRole('textbox', { name: 'Team' })).toHaveValue('NOPE')
        expect(within(editor).getByRole('checkbox', { name: 'Issue created' })).toBeChecked()
    })

    it('before the app is authorised there is a name to change and nothing to choose', async () => {
        server.connections = [connection({ status: 'pending' })]
        show()
        fireEvent.click(within(await row('Linear – Eng')).getByRole('button', { name: 'Edit' }))
        const editor = await screen.findByRole('form', { name: 'Edit Linear – Eng' })
        expect(within(editor).getByText('Authorise Linear first, then choose what it posts.')).toBeInTheDocument()
        // The catalogue was read (the row needs to know whether the app posts at all), but nothing of it is offered yet.
        expect(within(editor).queryByRole('checkbox')).not.toBeInTheDocument()

        fireEvent.change(within(editor).getByRole('textbox', { name: 'Name' }), { target: { value: 'Linear – Ops' } })
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))
        expect(await row('Linear – Ops')).toBeInTheDocument()
        // No triggers are sent, which Harbor would refuse before the app is authorised.
        expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', name: 'Linear – Ops' }])
    })

    it('“Only post what matters” is a switch that acts at once and says what turning it on sends', async () => {
        server.connections = [connection()]
        const editor = await edit()
        const filter = within(editor).getByRole('switch', { name: 'Only post what matters to this space' })
        expect(filter).toBeChecked()
        expect(within(editor).getByText(/each event from Linear is sent to Jev.*The events it skips are listed under Skipped events below/)).toBeInTheDocument()

        fireEvent.click(filter)
        await waitFor(() => expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', filter: false }]))
        await waitFor(() => expect(within(editor).getByRole('switch', { name: 'Only post what matters to this space' })).not.toBeChecked())
    })

    it('has no filter switch on a server without Jev', async () => {
        server.filterAvailable = false
        server.connections = [connection()]
        const editor = await edit()
        expect(within(editor).queryByRole('switch')).not.toBeInTheDocument()
        expect(within(editor).queryByText(/Jev/)).not.toBeInTheDocument()
    })
})

describe('skipped events', () => {
    beforeEach(() => {
        server.connections = [connection({ triggers: [{ slug: ISSUE, name: 'Issue created', config: { team_id: 'ENG' } }], skipped: 2 })]
        events = [
            { id: 'e1', trigger: ISSUE, title: 'ENG-12 label changed', url: 'https://linear.app/rowboat/issue/ENG-12', outcome: 'skipped', score: 0.08, receivedAt: '2026-03-14T09:00:00.000Z' },
            // What an app sends as an address is not trusted to be one.
            { id: 'e2', trigger: 'LINEAR_UNKNOWN_TRIGGER', url: 'javascript:alert(1)', outcome: 'skipped', receivedAt: '2026-03-13T09:00:00.000Z' },
        ]
    })

    it('are read when the disclosure opens, each with its trigger, when it came, its score and a link to it', async () => {
        show()
        const skipped = within(await row('Linear – Eng')).getByRole('button', { name: 'Skipped events' })
        expect(skipped).toHaveAttribute('aria-expanded', 'false')
        expect(sent('spaces:listConnectionEvents')).toEqual([])

        fireEvent.click(skipped)
        expect(await screen.findByText('ENG-12 label changed')).toBeInTheDocument()
        expect(sent('spaces:listConnectionEvents')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', outcome: 'skipped' }])
        const [first, second] = within(document.getElementById(skipped.getAttribute('aria-controls')!)!).getAllByRole('listitem')
        expect(first).toHaveTextContent('Issue created')
        expect(first).toHaveTextContent('8% likely to matter')
        expect(first).toHaveTextContent('Mar 14')
        expect(within(first!).getByRole('link', { name: 'Open in Linear' })).toHaveAttribute('href', 'https://linear.app/rowboat/issue/ENG-12')
        // No title: the trigger stands in for it. No score: none is shown. No web address: no link.
        expect(second).toHaveTextContent('LINEAR_UNKNOWN_TRIGGER')
        expect(second).not.toHaveTextContent('likely to matter')
        expect(within(second!).queryByRole('link')).not.toBeInTheDocument()
    })

    it('carry no score on a server without Jev, and say when there are none', async () => {
        server.filterAvailable = false
        show()
        fireEvent.click(within(await row('Linear – Eng')).getByRole('button', { name: 'Skipped events' }))
        expect(await screen.findByText('ENG-12 label changed')).toBeInTheDocument()
        expect(screen.queryByText(/likely to matter/)).not.toBeInTheDocument()
        cleanup()

        events = []
        orgId = `org-${++n}`
        show()
        fireEvent.click(within(await row('Linear – Eng')).getByRole('button', { name: 'Skipped events' }))
        expect(await screen.findByText('Nothing was skipped.')).toBeInTheDocument()
    })
})

// Tools (spec §8 Space connections, tools, 2026-12-01).
describe('what agents may do with a connection', () => {
    const edit = async (name = 'Linear – Eng') => {
        show()
        fireEvent.click(within(await row(name)).getByRole('button', { name: 'Edit' }))
        return screen.findByRole('form', { name: `Edit ${name}` })
    }
    const choice = (editor: HTMLElement, name: string) => within(within(editor).getByRole('radiogroup', { name: 'Agents in this space' })).getByRole('radio', { name })

    it('offers three answers, each with what it means, and says who pays', async () => {
        server.connections = [connection()]
        const editor = await edit()
        const group = within(editor).getByRole('radiogroup', { name: 'Agents in this space' })
        expect(within(group).getAllByRole('radio').map((r) => (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual(['Can’t use it', 'Can read it', 'Can read it, and change it with approval'])
        expect(choice(editor, 'Can’t use it')).toBeChecked()
        expect(within(group).getByText('The connection only posts updates.')).toBeInTheDocument()
        expect(within(group).getByText('Agents here can look things up in Linear as this connection’s account. Anyone who can ask an agent in this space can see what that account can see.')).toBeInTheDocument()
        expect(within(group).getByText('Every change an agent wants to make is put on a card in the thread, and someone here must allow it first.')).toBeInTheDocument()
        expect(within(editor).getByText(/Each use is billed to Arjun, who connected it\./)).toBeInTheDocument()
    })

    it('acts at once, and the row then says what agents can do', async () => {
        server.connections = [connection({ triggers: [{ slug: ISSUE, name: 'Issue created', config: { team_id: 'ENG' } }] })]
        const editor = await edit()
        const listed = await row('Linear – Eng')
        expect(within(listed).getByText('Posts: Issue created')).toBeInTheDocument()

        fireEvent.click(choice(editor, 'Can read it'))
        await waitFor(() => expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', agentAccess: 'read' }]))
        expect(await within(listed).findByText('Posts: Issue created · Agents can read it')).toBeInTheDocument()
        expect(choice(editor, 'Can read it')).toBeChecked()

        fireEvent.click(choice(editor, 'Can read it, and change it with approval'))
        expect(await within(listed).findByText('Posts: Issue created · Agents can read and, with approval, change it')).toBeInTheDocument()
        expect(sent('spaces:updateSpaceConnection')[1]).toEqual({ orgId, spaceId: 'S1', connectionId: 'C1', agentAccess: 'write' })

        fireEvent.click(choice(editor, 'Can’t use it'))
        expect(await within(listed).findByText('Posts: Issue created')).toBeInTheDocument()
    })

    it('with change allowed, offers to stop asking first, and the row says so (2026-12-07)', async () => {
        server.connections = [connection({ agentAccess: 'read' })]
        const editor = await edit()
        expect(within(editor).queryByRole('switch', { name: 'Ask before each change' })).not.toBeInTheDocument()
        fireEvent.click(choice(editor, 'Can read it, and change it with approval'))
        const ask = await within(editor).findByRole('switch', { name: 'Ask before each change' })
        expect(ask).toBeChecked()
        fireEvent.click(ask)
        await waitFor(() => expect(sent('spaces:updateSpaceConnection').at(-1)).toEqual({ orgId, spaceId: 'S1', connectionId: 'C1', askBeforeChanges: false }))
        expect(await within(await row('Linear – Eng')).findByText(/Agents can read and change it without asking/)).toBeInTheDocument()
        expect(within(editor).getByText(/Anyone who can ask an agent here can have it make changes\./)).toBeInTheDocument()
    })

    it('the browser offers to open itself again to log in, while it is active (2026-12-07)', async () => {
        server.connections = [connection({ app: { slug: 'rowboat_browser', name: 'Browser' }, name: 'Browser' })]
        show()
        const listed = await row('Browser')
        fireEvent.click(within(listed).getByRole('button', { name: 'Open browser to log in' }))
        await waitFor(() => expect(sent('spaces:openConnectionBrowser')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1' }]))
        expect(open).toHaveBeenCalledWith('https://live.test/browser', '_blank', 'noopener,noreferrer')
        expect(sent('spaces:authorizeSpaceConnection')).toEqual([])
        cleanup()
        server.connections = [connection()]
        show()
        expect(within(await row('Linear – Eng')).queryByRole('button', { name: 'Open browser to log in' })).not.toBeInTheDocument()
    })

    it('a Mail connection shows the space\'s address, and reconnecting it opens no mail app (2026-12-10)', async () => {
        const address = 'acme+eng@rowboatmail.test'
        server.connections = [connection({ app: { slug: 'rowboat_mail', name: 'Mail' }, name: 'Mail', address, status: 'failed', problem: 'Mail is not authorised (removed).' })]
        show()
        const listed = await row('Mail')
        expect(within(listed).getByText(address)).toBeInTheDocument()
        fireEvent.click(within(listed).getByRole('button', { name: 'Reconnect' }))
        await waitFor(() => expect(sent('spaces:authorizeSpaceConnection')).toHaveLength(1))
        expect(open).not.toHaveBeenCalled()
    })

    it('cannot be turned on before the app is authorised, and says so', async () => {
        server.connections = [connection({ status: 'pending' })]
        const editor = await edit()
        expect(choice(editor, 'Can read it')).toBeDisabled()
        expect(choice(editor, 'Can read it, and change it with approval')).toBeDisabled()
        expect(choice(editor, 'Can’t use it')).toBeChecked()
        expect(within(editor).getByText('Authorise Linear first, then choose what agents can do with it.')).toBeInTheDocument()
    })

    it('can still be turned off on a connection that stopped working', async () => {
        server.connections = [connection({ status: 'failed', problem: 'Linear’s authorisation expired.', agentAccess: 'write' })]
        const editor = await edit()
        expect(choice(editor, 'Can read it')).toBeDisabled()
        fireEvent.click(choice(editor, 'Can’t use it'))
        await waitFor(() => expect(sent('spaces:updateSpaceConnection')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1', agentAccess: 'off' }]))
        await waitFor(() => expect(choice(editor, 'Can’t use it')).toBeChecked())
    })

    it('shows Harbor’s refusal under the choices, as worded, and stays where it was', async () => {
        server.connections = [connection()]
        const editor = await edit()
        refusals['spaces:updateSpaceConnection'] = 'Linear – Eng is not authorised yet: authorise it, then let agents use it'
        fireEvent.click(choice(editor, 'Can read it'))
        expect(await within(editor).findByText('Linear – Eng is not authorised yet: authorise it, then let agents use it')).toBeInTheDocument()
        await waitFor(() => expect(choice(editor, 'Can’t use it')).toBeChecked())
    })

    it('an app that sends no events is connected for agents alone: nothing about posts, in its row or its editor', async () => {
        server.connections = [connection({ id: 'C2', app: CAL, name: 'Cal.com' })]
        show()
        const listed = await row('Cal.com')
        expect(await within(listed).findByText('Agents can’t use it yet')).toBeInTheDocument()
        expect(listed).not.toHaveTextContent(/Posts|posted|skipped|No events yet/)
        expect(within(listed).queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()
        expect(within(listed).queryByRole('button', { name: 'Skipped events' })).not.toBeInTheDocument()
        expect(within(listed).getByRole('button', { name: 'Agent activity' })).toBeInTheDocument()

        // The next step after authorising is what agents may do, not what it posts.
        fireEvent.click(within(listed).getByRole('button', { name: 'Choose what agents can do with it' }))
        const editor = await screen.findByRole('form', { name: 'Edit Cal.com' })
        expect(within(editor).getByText('This app sends no events; it is connected for agents to use.')).toBeInTheDocument()
        expect(within(editor).queryByText('What it posts')).not.toBeInTheDocument()
        expect(within(editor).queryByRole('switch')).not.toBeInTheDocument()
        expect(within(editor).queryByRole('checkbox')).not.toBeInTheDocument()
        // With agents kept out it does nothing, and says so rather than that it posts.
        expect(within(editor).getByText('Cal.com stays connected, and nothing here uses it.')).toBeInTheDocument()
        expect(within(editor).queryByText('The connection only posts updates.')).not.toBeInTheDocument()

        fireEvent.click(choice(editor, 'Can read it'))
        expect(await within(listed).findByText('Agents can read it')).toBeInTheDocument()
        expect(within(listed).queryByRole('button', { name: 'Choose what agents can do with it' })).not.toBeInTheDocument()

        // Renaming it sends no triggers: it has none to choose.
        fireEvent.change(within(editor).getByRole('textbox', { name: 'Name' }), { target: { value: 'Calendar' } })
        fireEvent.click(within(editor).getByRole('button', { name: 'Save' }))
        expect(await row('Calendar')).toBeInTheDocument()
        expect(sent('spaces:updateSpaceConnection').at(-1)).toEqual({ orgId, spaceId: 'S1', connectionId: 'C2', name: 'Calendar' })
    })
})

describe('the picker, with every app that has actions', () => {
    it('says when more apps matched than are shown, and what an app without events is for', async () => {
        truncated = true
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect an app' }))
        const dialog = await screen.findByRole('dialog', { name: 'Connect an app' })
        expect(await within(dialog).findByText('31 actions, no events')).toBeInTheDocument()
        expect(within(dialog).getByText('Showing the first 3. Search to narrow it down.')).toBeInTheDocument()

        // Searching is the server's, and what it finds may all fit.
        truncated = false
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search apps' }), { target: { value: 'cal' } })
        await waitFor(() => expect(sent('spaces:listConnectionApps')).toContainEqual({ orgId, search: 'cal' }))
        await waitFor(() => expect(within(dialog).queryByText(/Showing the first/)).not.toBeInTheDocument())

        fireEvent.click(within(dialog).getByRole('button', { name: /Cal\.com/ }))
        expect(await screen.findByText('It sends no events: it is connected for agents in eng to use.')).toBeInTheDocument()
        expect(screen.getByRole('dialog')).not.toHaveTextContent('Its posts carry this name')
    })
})

describe('agent activity', () => {
    const call = (over: Partial<spaces.ConnectionCall>): spaces.ConnectionCall => ({
        id: 'K1', tool: 'LINEAR_LIST_ISSUES', toolName: 'List issues', readOnly: true, calledBy: 'scout', status: 'done', successful: true, at: '2026-03-14T09:00:00.000Z', ...over,
    })
    const open = async () => {
        show()
        const toggle = within(await row('Linear – Eng')).getByRole('button', { name: 'Agent activity' })
        fireEvent.click(toggle)
        return toggle
    }
    beforeEach(() => { server.connections = [connection({ agentAccess: 'write' })] })

    it('is read when the disclosure opens: the action, whether it read or changed, who called, who asked, who decided, and what came of it', async () => {
        calls = [
            call({ id: 'K1', askedBy: 'arjun' }),
            call({ id: 'K2', tool: 'LINEAR_CREATE_LINEAR_ISSUE', toolName: 'Create issue', readOnly: false, askedBy: 'arjun', decidedBy: 'harsh' }),
            call({ id: 'K3', tool: 'LINEAR_UPDATE_ISSUE', toolName: 'Update issue', readOnly: false, decidedBy: 'harsh', successful: false }),
            call({ id: 'K4', tool: 'LINEAR_DELETE_ISSUE', toolName: 'Delete issue', readOnly: false, askedBy: 'arjun', status: 'pending', successful: undefined }),
            call({ id: 'K5', tool: 'LINEAR_ARCHIVE_PROJECT', toolName: undefined, readOnly: false, calledBy: 'gone', decidedBy: 'harsh', status: 'denied', successful: undefined }),
        ]
        show()
        const toggle = within(await row('Linear – Eng')).getByRole('button', { name: 'Agent activity' })
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(sent('spaces:listConnectionCalls')).toEqual([])

        fireEvent.click(toggle)
        const rows = within(await screen.findByRole('list', { name: 'Agent activity' })).getAllByRole('listitem')
        expect(sent('spaces:listConnectionCalls')).toEqual([{ orgId, spaceId: 'S1', connectionId: 'C1' }])
        expect(rows.map((r) => r.textContent)).toEqual([
            'List issuesReadLinear Scout, asked by ArjunDoneMar 14',
            'Create issueChangeLinear Scout, asked by Arjun, allowed by HarshDoneMar 14',
            // It ran and the app refused it.
            'Update issueChangeLinear Scout, allowed by HarshFailedMar 14',
            'Delete issueChangeLinear Scout, asked by ArjunWaiting for approvalMar 14',
            // No name for the action: its slug. A caller no longer in the org.
            'LINEAR_ARCHIVE_PROJECTChangea former member, denied by HarshDeniedMar 14',
        ])
        expect(toggle).toHaveAttribute('aria-controls', screen.getByRole('list', { name: 'Agent activity' }).parentElement!.id)
    })

    it('says when no agent has used it, and when the list could not be read', async () => {
        await open()
        expect(await screen.findByText('No agent has used Linear through this connection.')).toBeInTheDocument()
        cleanup()

        orgId = `org-${++n}`
        refusals['spaces:listConnectionCalls'] = 'only an org admin can change a space’s connections'
        await open()
        expect(await screen.findByText('only an org admin can change a space’s connections')).toBeInTheDocument()
    })
})

// A person's Home (harbor spec §8 Your Rowboat on the server, 2026-12-25; a
// channel since 2026-12-26): the same panel, in its settings as a channel's
// is, offering what a channel is offered, and worded for their own agent
// where the fact differs.
describe('in a person’s Home (2026-12-26)', () => {
    const home = { ...space, id: 'H1', name: 'Home', home: 'arjun' } as spaces.Space
    const showHome = () => render(<SpaceConnectionsPanel org={{ id: orgId }} space={home} names={names} writable home />)

    it('is Connections, as in a channel: empty it says so, and the picker is the one every space gets', async () => {
        showHome()
        expect(await screen.findByRole('heading', { name: 'Connections' })).toBeInTheDocument()
        expect(screen.getByText(/Your Rowboat can use it too, if you allow that: it reads it wherever you ask it, and changes something only when you ask here in Home\./)).toBeInTheDocument()
        expect(await screen.findByText('No apps are connected yet')).toBeInTheDocument()
        expect(screen.queryByText('No apps are connected to this space')).not.toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Connect an app' }))
        const dialog = await screen.findByRole('dialog', { name: 'Connect an app' })
        expect(within(dialog).getByText('Choose an app to connect to your Home.')).toBeInTheDocument()
        // One list of apps for every space: Home is asked for nothing narrower.
        await waitFor(() => expect(sent('spaces:listConnectionApps')).toContainEqual({ orgId }))
        fireEvent.click(await within(dialog).findByRole('button', { name: /Linear/ }))
        expect(await screen.findByText('Your Rowboat can use it, and the updates you choose are posted in Home.')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
        await waitFor(() => expect(sent('spaces:createSpaceConnection')).toEqual([{ orgId, spaceId: 'H1', app: 'linear', name: 'Linear' }]))
    })

    it('says what their own agent may do with each app, and where a change is made', async () => {
        server.connections = [connection({ spaceId: 'H1', agentAccess: 'write' })]
        showHome()
        const listed = await row('Linear – Eng')
        expect(await within(listed).findByText(/Your Rowboat can read it and, with your OK, change it/)).toBeInTheDocument()
        expect(within(listed).queryByText(/Agents can/)).not.toBeInTheDocument()
        fireEvent.click(within(listed).getByRole('button', { name: 'Edit' }))
        const editor = await screen.findByRole('form', { name: 'Edit Linear – Eng' })
        const group = within(editor).getByRole('radiogroup', { name: 'Your Rowboat' })
        // Reading reaches wherever the agent is asked, a mention of them included: said plainly, since it is held by instructions.
        expect(within(group).getByText('Your Rowboat can look things up in Linear wherever it is asked, also when it answers a mention of you. It is told to use its discretion with your privacy in mind. It changes nothing.')).toBeInTheDocument()
        expect(within(group).getByText('It reads Linear the same way. A change is made only when you ask for it in Home, and waits there on a card until you allow it.')).toBeInTheDocument()
        expect(within(editor).getByText('Each change waits on a card in Home until you allow it.')).toBeInTheDocument()
        expect(within(editor).getByText(/Each use is billed to your Rowboat account\./)).toBeInTheDocument()
    })
})
