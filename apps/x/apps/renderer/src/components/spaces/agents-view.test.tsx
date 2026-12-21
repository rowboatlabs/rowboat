import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { TooltipProvider } from '@/components/kit/tooltip'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { AgentsView } from './agents-view'

afterEach(cleanup)

const person = (id: string, displayName: string, role: 'admin' | 'member' = 'member') => ({ id, displayName, role, kind: 'human' }) as spaces.Member
const agent = (id: string, displayName: string, ownerId: string | undefined, agentKind: string, agentConnection: string, extra: Partial<spaces.Member> = {}) =>
    ({ id, displayName, role: 'member', kind: 'agent', ...(ownerId ? { ownerId } : {}), agentKind, agentConnection, ...extra }) as spaces.Member

let roster: spaces.Member[]
let online: string[] = []
let spaceMembers: Record<string, spaces.Member[]>
// Create agent (2026-10-26): the kinds this org's Harbor creates on Rowboat's own account; none = the card reads New agent.
let managedKinds: string[] = []
// Ro's switch (2026-11-03: off by default): these tests have it on unless they say.
let jevEnabled = true
const invoke = vi.fn(async (channel: string, args: Record<string, string>) => {
    switch (channel) {
        case 'spaces:listOrgMembers': return { members: roster, online }
        case 'spaces:listMembers': return { members: spaceMembers[args.spaceId!] ?? [] }
        case 'spaces:listAgents': return { agents: roster.filter((m) => m.kind === 'agent' && m.ownerId === 'me').map((a) => ({ agent: a, keys: [] })) }
        case 'spaces:getAgentCapabilities': return { capabilities: { stop: false, options: [] }, defaults: {} }
        case 'spaces:managedAgentKinds': return { kinds: managedKinds }
        case 'spaces:getOrgSettings': return { settings: { invitePolicy: 'members', jevEnabled } }
        case 'spaces:createSpace': return { space: { id: 'NEW', name: args.name, kind: 'shared', visibility: 'private', autonomous: true, agentId: 'new-agent', dri: 'new-agent' } }
        case 'spaces:setReportsTo': return { space: { id: args.spaceId, reportsTo: { spaceId: args.reportsTo } } }
        case 'spaces:listSpaces': return { spaces: [] }
        case 'spaces:renameAgent':
            roster = roster.map((m) => (m.id === args.agentId ? { ...m, displayName: args.displayName! } : m))
            return { agent: roster.find((m) => m.id === args.agentId) }
    }
    throw new Error(`unexpected ${channel}`)
})

// A fresh org id per test: rosters are cached per org for the session.
let n = 0
let org: OrgWithSpaces
const orgWith = (memberId = 'me') => ({
    id: `org-${++n}`,
    name: 'Rowboat Labs',
    baseUrl: 'https://rowboat.example',
    spaces: [{ id: 'S1', name: 'general' }, { id: 'S2', name: 'eng' }],
    directs: [],
    memberId,
}) as unknown as OrgWithSpaces

const hermes = agent('hermes', 'Herald', 'me', 'hermes', 'plugin')
const scout = agent('scout', 'Scout', 'harsh', 'claude-code', 'replicas')
const ro = agent('ro', 'Ro', undefined, 'jev', 'builtin')
const gone = agent('gone', 'Gone', 'harsh', 'custom', 'contract', { removedAt: '2026-10-19T10:00:00Z' })

beforeEach(() => {
    invoke.mockClear()
    managedKinds = []
    jevEnabled = true
    window.localStorage.clear()
    roster = [person('me', 'Ramnique'), person('harsh', 'Harsh'), hermes, scout, ro, gone]
    spaceMembers = { S1: [person('me', 'Ramnique'), hermes, scout], S2: [hermes] }
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    org = orgWith()
})

// The page opens on the chart since 2026-12-19; these are the list's tests, so they start from someone who picked it.
const show = () => { window.localStorage.setItem('spaces.agents.layout', 'list'); return render(<TooltipProvider><AgentsView org={org} onMessageAgent={() => {}} /></TooltipProvider>) }
const group = (name: string) => screen.getByRole('region', { name })
const openMenu = (name: string) => fireEvent.keyDown(screen.getByRole('button', { name: `${name} options` }), { key: 'Enter' })

describe('AgentsView', () => {
    it('counts every active agent and splits them into yours and everyone else’s', async () => {
        show()
        await screen.findByText('Scout')
        expect(screen.getByRole('heading', { name: /Agents/ })).toHaveTextContent('Agents2')
        expect(within(group('Yours')).getByText('Herald')).toBeInTheDocument()
        expect(within(group('Everyone else’s')).getByText('Scout')).toBeInTheDocument()
        expect(within(group('Everyone else’s')).getByText('Harsh')).toBeInTheDocument()
        expect(screen.queryByText('Built in')).toBeNull()
        expect(screen.getByText('Claude Code · via Replicas')).toBeInTheDocument()
        // A removed agent is gone from the page.
        expect(screen.queryByText('Gone')).toBeNull()
    })

    it('leaves out a space connection’s member, which is not an agent anyone asks (harbor spec §8 Space connections, 2026-11-28)', async () => {
        // Harbor makes it an agent owned by whoever connected the app.
        roster = [...roster, agent('conn', 'Linear – Eng', 'me', 'connection', 'composio')]
        spaceMembers = { ...spaceMembers, S1: [...spaceMembers.S1!, roster.at(-1)!] }
        show()
        await screen.findByText('Scout')
        expect(screen.getByRole('heading', { name: /Agents/ })).toHaveTextContent('Agents2')
        expect(screen.queryByText('Linear – Eng')).toBeNull()
    })

    it('marks each card with a people or lock icon, naming Channel or Personal on hover and saying whose a personal one is; a built-in agent has neither (2026-10-27)', async () => {
        roster = roster.map((m) => (m.id === 'scout' ? { ...m, personal: true } : m))
        show()
        await screen.findByText('Scout')
        const card = (name: string) => screen.getByTitle(name).closest('li')!
        // Icons only: the word is on hover (and in the accessible name).
        expect(within(card('Herald')).getByRole('img', { name: /^Channel: Anyone who shares a space with it/ })).toHaveTextContent('')
        expect(within(card('Scout')).getByRole('img', { name: /^Personal: Only Harsh can use it/ })).toHaveTextContent('')
        expect(screen.queryByTitle('Ro')).toBeNull()
    })

    it('says when a local agent’s computer isn’t running it', async () => {
        const mac = agent('mac', 'Ramnique’s Claude Code', 'me', 'claude-code', 'local', { personal: true })
        const box = agent('box', 'Harsh’s Codex', 'harsh', 'codex', 'local', { personal: true })
        roster = [...roster, mac, box]
        online = ['box']
        show()
        await screen.findByText('Ramnique’s Claude Code')
        await waitFor(() => expect(within(group('Yours')).getByText(/Claude Code · local/)).toHaveTextContent('Claude Code · local · Offline'))
        expect(within(group('Everyone else’s')).getByText(/Codex · local/)).toHaveTextContent(/^Codex · local$/)
        // Other agents have no presence: never offline.
        expect(within(group('Yours')).getByText(/^Hermes/)).not.toHaveTextContent('Offline')
        online = []
    })

    it('shows how many of your spaces each agent is in', async () => {
        show()
        await screen.findByText('2 spaces')
        expect(screen.getByText('1 space')).toBeInTheDocument()
    })

    it('Mine shows only your agents', async () => {
        show()
        await screen.findByText('Scout')
        fireEvent.click(screen.getByRole('button', { name: 'Mine' }))
        expect(screen.queryByText('Scout')).toBeNull()
        expect(screen.getByText('Herald')).toBeInTheDocument()
    })

    it('lets the owner rename their agent in place', async () => {
        show()
        await screen.findByText('Herald')
        openMenu('Herald')
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
        const input = await screen.findByLabelText('Agent name')
        fireEvent.change(input, { target: { value: '  Herald   Prime ' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:renameAgent', { orgId: org.id, agentId: 'hermes', displayName: 'Herald Prime' }))
        expect(await screen.findByText('Herald Prime')).toBeInTheDocument()
    })

    it('on someone else’s agent the menu messages it and nothing more, unless you are an admin', async () => {
        show()
        await screen.findByText('Scout')
        // Since 2026-12-19 every card has the menu: it is how an agent is messaged.
        openMenu('Scout')
        expect(await screen.findByRole('menuitem', { name: 'Message' })).toBeInTheDocument()
        expect(screen.queryByRole('menuitem', { name: 'Delete agent' })).toBeNull()
        expect(screen.queryByRole('menuitem', { name: 'Settings' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Open Scout' })).toBeNull()
        cleanup()

        roster = roster.map((m) => (m.id === 'me' ? { ...m, role: 'admin' } : m))
        org = orgWith()
        show()
        await screen.findByRole('button', { name: 'Scout options' })
        openMenu('Scout')
        expect(await screen.findByRole('menuitem', { name: 'Delete agent' })).toBeInTheDocument()
        expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull()
        // Ro is built in: nothing to manage.
        expect(screen.queryByRole('button', { name: 'Ro options' })).toBeNull()
    })

    it('New agent lists the agents; a place leads to its form, and Cancel there closes it', async () => {
        show()
        await screen.findByText('Herald')
        fireEvent.click(screen.getByRole('button', { name: /New agent/ }))
        // Agent first (2026-12-07): opened from here, the list has no Back.
        expect(await screen.findByRole('heading', { name: 'Add an agent' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Claude Code on This computer' }))
        expect(await screen.findByRole('heading', { name: 'Claude Code on this computer' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Back' }))
        fireEvent.click(await screen.findByRole('button', { name: 'Hermes on Your own server' }))
        expect(await screen.findByRole('heading', { name: 'Hermes on your own server' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Hermes on your own server' })).toBeNull())
    })

    it('the card names the ways it offers; Rowboat runs it only when the org’s Harbor creates agents', async () => {
        show()
        expect(await screen.findByText('On this computer or one you already run')).toBeInTheDocument()
        cleanup()
        managedKinds = ['hermes', 'claude-code', 'codex']
        org = orgWith()
        show()
        expect(await screen.findByText('On this computer, run by Rowboat, or one you already run')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /New agent/ }))
        await screen.findByRole('heading', { name: 'Add an agent' })
        await waitFor(() => expect(screen.getAllByRole('button', { name: /on Rowboat cloud$/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['Hermes on Rowboat cloud', 'Claude Code on Rowboat cloud', 'Codex on Rowboat cloud']))
    })

    it('leaves Ro out while an admin has it off (2026-10-30)', async () => {
        jevEnabled = false
        show()
        await screen.findByText('Scout')
        expect(screen.getByRole('heading', { name: /Agents/ })).toHaveTextContent('Agents2')
        expect(screen.queryByText('Ro')).toBeNull()
    })

    // The chart (2026-12-19, agents-chart.tsx): the same agents by the spaces they work in, with a line where a space reports to another.
    describe('as a chart', () => {
        const engAgent = agent('eng-agent', 'Engineering agent', 'me', 'rowboat', 'builtin')
        const socialsAgent = agent('socials-agent', 'Socials agent', 'me', 'rowboat', 'builtin')
        const lost = agent('lost', 'Lost', 'harsh', 'hermes', 'plugin')
        const onOpenSpace = vi.fn()
        const onMessageAgent = vi.fn()
        beforeEach(() => {
            onOpenSpace.mockClear()
            onMessageAgent.mockClear()
            roster = [person('me', 'Ramnique', 'admin'), person('harsh', 'Harsh'), hermes, engAgent, socialsAgent, lost]
            // Socials' agent is in Engineering because Socials reports there.
            spaceMembers = { E: [person('me', 'Ramnique', 'admin'), engAgent, hermes, socialsAgent], S: [socialsAgent], G: [hermes] }
            org = { ...orgWith(), spaces: [
                { id: 'E', name: 'Engineering', kind: 'shared', visibility: 'private', agentId: 'eng-agent' },
                { id: 'S', name: 'Socials', kind: 'shared', visibility: 'open', agentId: 'socials-agent', reportsTo: { spaceId: 'E' } },
                { id: 'G', name: 'general', kind: 'shared', visibility: 'open' },
            ] } as unknown as OrgWithSpaces
        })
        const chart = async () => {
            // The chart is where the page opens (2026-12-19).
            render(<TooltipProvider><AgentsView org={org} onOpenSpace={onOpenSpace} onMessageAgent={onMessageAgent} /></TooltipProvider>)
            await screen.findAllByText('Herald')
            return screen.findByRole('region', { name: 'Reporting lines' })
        }

        it('draws a box per space with its agents, the reporting space under the one it reports to, naming who hears it', async () => {
            const lines = await chart()
            await waitFor(() => expect(within(lines).getByText('Socials')).toBeInTheDocument())
            const boxes = lines.querySelectorAll('[data-slot="agents-chart-box"]')
            expect(boxes).toHaveLength(2)
            // Engineering on top: its own agent runs it and hears Socials; Socials' agent is not a row of it, it is the box below.
            expect(boxes[0]).toHaveTextContent(/^Engineering.*Engineering agentSpace agentRuns this spaceHears Socials.*HeraldHermes.*Also in general/)
            expect(boxes[0]).not.toHaveTextContent('Socials agent')
            expect(boxes[1]).toHaveTextContent(/^Reports to Engineering agentSocials.*Socials agentSpace agentRuns this space ?Add an agent$/)
            expect(boxes[0]!.closest('li')!.contains(boxes[1]!)).toBe(true)
            // A space with agents and no reporting stands on its own, and an agent in none of these spaces is still on the page.
            expect(within(screen.getByRole('region', { name: 'Spaces on their own' })).getByText('general')).toBeInTheDocument()
            expect(within(screen.getByRole('region', { name: 'Not in a space you’re in' })).getByText('Lost')).toBeInTheDocument()
        })

        it('a box opens its space, and a row its agent', async () => {
            const lines = await chart()
            fireEvent.click(await within(lines).findByRole('button', { name: 'Socials' }))
            expect(onOpenSpace).toHaveBeenCalledWith('S')
            fireEvent.click(within(lines).getByRole('button', { name: 'Open Socials agent' }))
            expect(await screen.findByRole('dialog')).toBeInTheDocument()
        })

        it('one agent in several spaces says so on each row, and pointing at one marks the others', async () => {
            await chart()
            const rows = await screen.findAllByRole('button', { name: 'Open Herald' })
            expect(rows).toHaveLength(2)
            expect(rows[0]).toHaveTextContent('Also in general')
            expect(rows[1]).toHaveTextContent('Also in Engineering')
            fireEvent.mouseEnter(rows[0]!)
            expect(rows[1]).toHaveAttribute('data-same', 'true')
            expect(screen.getByRole('button', { name: 'Open Engineering agent' })).toHaveAttribute('data-dim', 'true')
            fireEvent.mouseLeave(rows[0]!)
            expect(rows[1]).not.toHaveAttribute('data-same')
        })

        it('a box shows a few agents until it is opened', async () => {
            const many = Array.from({ length: 9 }, (_, i) => agent(`a${i}`, `Agent ${i}`, 'me', 'hermes', 'plugin'))
            roster = [...roster, ...many]
            spaceMembers = { ...spaceMembers, G: [hermes, ...many] }
            await chart()
            const own = screen.getByRole('region', { name: 'Spaces on their own' })
            await waitFor(() => expect(within(own).getByRole('button', { name: 'Show all 10' })).toBeInTheDocument())
            expect(within(own).getAllByRole('button', { name: /^Open / })).toHaveLength(6)
            fireEvent.click(within(own).getByRole('button', { name: 'Show all 10' }))
            expect(within(own).getAllByRole('button', { name: /^Open / })).toHaveLength(10)
        })

        it('opens on the chart, keeps the view picked last, and offers a new agent or autonomous space behind one button', async () => {
            await chart()
            // One "+" holds both, and an agent's menu has Settings and no way to start a space.
            fireEvent.keyDown(screen.getByRole('button', { name: 'New' }), { key: 'Enter' })
            expect(await screen.findByRole('menuitem', { name: 'New agent' })).toBeInTheDocument()
            expect(screen.getByRole('menuitem', { name: 'New autonomous space' })).toBeInTheDocument()
            fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
            fireEvent.keyDown((await screen.findAllByRole('button', { name: 'Herald options' }))[0]!, { key: 'Enter' })
            expect(await screen.findByRole('menuitem', { name: 'Settings' })).toBeInTheDocument()
            expect(screen.queryByRole('menuitem', { name: /Start a space/ })).toBeNull()
            fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
            fireEvent.click(screen.getByRole('button', { name: 'List' }))
            expect(window.localStorage.getItem('spaces.agents.layout')).toBe('list')
            cleanup()
            render(<TooltipProvider><AgentsView org={org} /></TooltipProvider>)
            expect(await screen.findByRole('region', { name: 'Yours' })).toBeInTheDocument()
        })

        it('a row’s menu messages a team agent, and sends you to its space for a space’s own agent', async () => {
            await chart()
            fireEvent.keyDown((await screen.findAllByRole('button', { name: 'Herald options' }))[0]!, { key: 'Enter' })
            fireEvent.click(await screen.findByRole('menuitem', { name: 'Message' }))
            expect(onMessageAgent).toHaveBeenCalledWith('hermes')
            fireEvent.keyDown(screen.getByRole('button', { name: 'Socials agent options' }), { key: 'Enter' })
            expect(screen.queryByRole('menuitem', { name: 'Message' })).toBeNull()
            fireEvent.click(await screen.findByRole('menuitem', { name: 'Ask it in Socials' }))
            expect(onOpenSpace).toHaveBeenCalledWith('S')
        })

        it('every box takes an agent: the row opens the picker for that space', async () => {
            await chart()
            fireEvent.click(await screen.findByRole('button', { name: 'Add an agent to Socials' }))
            expect(await screen.findByRole('dialog')).toHaveTextContent(/Socials/)
        })

        it('a new autonomous space asks for no DRI, and an admin can have it report to a space from the start (2026-12-20)', async () => {
            await chart()
            fireEvent.keyDown(screen.getByRole('button', { name: 'New' }), { key: 'Enter' })
            fireEvent.click(await screen.findByRole('menuitem', { name: 'New autonomous space' }))
            const dialog = await screen.findByRole('dialog', { name: 'Create a space' })
            // Step 1 is the name alone (2026-12-21, Slack's steps).
            fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'Releases' } })
            fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }))
            expect(within(dialog).getByRole('radio', { name: /^Autonomous/ })).toBeChecked()
            expect(within(dialog).queryByRole('button', { name: 'DRI' })).toBeNull()
            fireEvent.change(within(dialog).getByRole('combobox', { name: 'Reports to' }), { target: { value: 'E' } })
            fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
            await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setReportsTo', { orgId: org.id, spaceId: 'NEW', reportsTo: 'E' }))
            // No DRI is sent: Harbor has the space's own agent run it.
            expect(invoke).toHaveBeenCalledWith('spaces:createSpace', { orgId: org.id, name: 'Releases', visibility: 'private', autonomous: {} })
            // Then who to add, which can wait; the space opens when the flow ends.
            fireEvent.click(await screen.findByRole('button', { name: 'Skip for now' }))
            expect(onOpenSpace).toHaveBeenCalledWith('NEW')
        })

        it('says so when no space reports to another', async () => {
            org = { ...org, spaces: org.spaces.map((s) => ({ ...s, reportsTo: undefined })) } as unknown as OrgWithSpaces
            expect(await chart()).toHaveTextContent('No space reports to another yet')
        })
    })
})
