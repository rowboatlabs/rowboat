import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ServerSpaceNavigation } from './spaces-sidebar-section'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { SidebarProvider } from '@/components/kit/sidebar'
import { forgetOrg } from '@/lib/spaces-read-state'
import { applyMemberPresence } from '@/hooks/use-space-members'
import { resetChartStore } from '@/lib/spaces-chart'
import { railRowShown, resetRailUnreadOnly } from '@/lib/spaces-rail-filter'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

// The sidebar (spec §10, 2026-11-09, sections since the evening's design
// pass): New space leads, Activity and Threads above, then Spaces, Agents
// (highlighted, five at most then View all) and People (2026-12-01: Spaces first), each newest first with its own +; your link at the foot.

const { org, other, topics, activity, permissions, stream, forced } = vi.hoisted(() => ({
    // Badges a test sets outright, ahead of the read state (unread only, 2026-12-18).
    forced: new Map<string, { unread: number; forYou: number }>(),
    stream: { messages: [] as unknown[], threadRoots: new Map<string, unknown>() },
    org: {
        id: 'server', name: 'Our server', memberId: 'me', directLabels: {},
        spaces: [{ id: 'main', name: 'main', createdAt: '2026-09-01' }, { id: 'founders', name: 'founders', createdAt: '2026-09-02' }],
        directs: [{ id: 'dm0', name: 'Person 0', createdAt: '2026-09-03', participants: ['me', 'p0'] }, { id: 'dm1', name: 'Person 1', createdAt: '2026-09-04', participants: ['me', 'p1'] }, { id: 'bot', name: 'Claude', createdAt: '2026-09-05', participants: ['me', 'claude'] }],
    },
    other: {
        id: 'other', name: 'Other server', memberId: 'me', directLabels: {},
        spaces: [{ id: 'welcome', name: 'welcome', createdAt: '2026-09-01' }], directs: [],
    },
    topics: [{ id: 'archived', rootMessageId: 'archived', title: 'Archived discussion', lastActivityAt: '2026-09-05', archived: true }, ...Array.from({ length: 4 }, (_, i) => ({ id: `topic${i}`, rootMessageId: `root${i}`, title: `Discussion ${i}`, lastActivityAt: `2026-09-0${i + 1}` }))],
    activity: {} as Record<string, string>,
    permissions: { role: 'admin' },
}))
vi.mock('@/hooks/use-spaces', () => ({ useSpacesOrgs: vi.fn(() => ({ orgs: [org], loading: false, refresh: vi.fn() })), useSpaceFeed: () => ({ topics, loaded: true }), useSpaceNames: () => new Map(), openSelfDirect: vi.fn() }))
// The unread map is the ONE thing both surfaces read; here it is built from the
// real org-owned read state, so a mark moving in the store must move both.
vi.mock('@/hooks/use-space-chat', async () => {
    const read = await vi.importActual<typeof import('@/lib/spaces-read-state')>('@/lib/spaces-read-state')
    return {
        prefetchStream: vi.fn(),
        useStream: () => stream,
        spaceLastActivityAt: (_orgId: string, spaceId: string) => activity[spaceId] ?? null,
        useSpacesUnreadCounts: () => {
            read.useReadStateVersion()
            const counts = new Map<string, ReturnType<typeof read.spaceBadge>>()
            for (const server of [org, other]) {
                for (const space of server.spaces) counts.set(`${server.id}/${space.id}`, forced.get(space.id) ?? read.spaceBadge(server.id, space.id, false))
                for (const dm of server.directs) counts.set(`${server.id}/${dm.id}`, forced.get(dm.id) ?? read.spaceBadge(server.id, dm.id, true))
            }
            // A forced badge counts for a space the fixture org doesn't list (a test's own org).
            for (const [id, badge] of forced) counts.set(`${org.id}/${id}`, badge)
            return counts
        },
    }
})
vi.mock('@/hooks/use-space-members', async importOriginal => ({
    ...await importOriginal<typeof import('@/hooks/use-space-members')>(),
    prefetchMembers: vi.fn(), useSelfDisplayName: () => 'Me',
    useSpaceMembers: () => [{ id: 'me', role: permissions.role }],
    useOrgRoster: () => [{ id: 'me', kind: 'human', displayName: 'Me', role: permissions.role }, { id: 'p0', displayName: 'Person 0', kind: 'human' }, { id: 'p1', displayName: 'Person 1', kind: 'human' }, { id: 'claude', displayName: 'Claude', kind: 'agent', ownerId: 'me', agentKind: 'claude-code' }],
}))
vi.mock('@/components/spaces-view', () => ({}))
vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: ({ name, online }: { name: string; online?: boolean }) => <span data-testid={`avatar-${name}`} data-online={online} />, MemberStatus: () => null, AgentBadge: () => null }))
vi.mock('@/components/spaces/new-direct-dialog', () => ({ NewDirectDialog: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="New message" /> : null }))
vi.mock('@/components/spaces/personal-link-dialog', () => ({ PersonalLinkDialog: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="Your link" /> : null }))
vi.mock('@/components/spaces/remove-server-dialog', () => ({ RemoveServerDialog: () => null }))
vi.mock('@/lib/spaces-direct', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/spaces-direct')>(),
    directAvatarId: (dm: { participants: string[] }) => dm.participants[1], isSelfDirect: () => false, isSelfDirectUnsupported: () => false,
    markSelfDirectUnsupported: vi.fn(), selfDirectFailureMessage: () => '', selfDirectRefused: () => false,
    spaceDisplayName: (_org: unknown, dm: { name: string }) => dm.name,
}))
beforeEach(() => {
    permissions.role = 'admin'
    applyMemberPresence(org.id, 'p0', true)
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    vi.stubGlobal('ipc', { on: vi.fn(() => () => {}), invoke: vi.fn(async () => ({ threads: [], spaces: [] })) })
})
afterEach(() => {
    cleanup()
    resetChartStore()
    sessionStorage.clear()
    localStorage.clear()
    forgetOrg(org.id)
    forgetOrg(other.id)
    vi.mocked(useSpacesOrgs).mockImplementation(() => ({ orgs: [org] as unknown as OrgWithSpaces[], loading: false, refresh: vi.fn() }))
    vi.unstubAllGlobals()
    forced.clear()
    resetRailUnreadOnly()
})

const nav = (props: Partial<Parameters<typeof ServerSpaceNavigation>[0]> = {}) =>
    render(<SidebarProvider><ServerSpaceNavigation org={org as unknown as OrgWithSpaces} spaceId="main" onOpenSpace={vi.fn()} showDiscussions={false} {...props} /></SidebarProvider>)
// A section's rows: a group row also carries its ⋯ options button, a header its +.
const names = (section: string) => within(screen.getByRole('region', { name: section })).getAllByRole('button')
    .filter((b) => { const label = b.getAttribute('aria-label') ?? ''; return !label.startsWith('Options for') && !label.startsWith('View all') })
    .map((b) => b.textContent?.replace(/you$|opening…$/, '').replace(/^(Agents)\d+$/, '$1').trim())


describe('the chat list', () => {
    it('hides Slack import from ordinary members creating a space', () => {
        permissions.role = 'member'
        nav()
        fireEvent.click(screen.getAllByRole('button', { name: 'New space' })[0])
        expect(screen.queryByRole('button', { name: 'Import from Slack' })).toBeNull()
    })

    it('splits chats into Spaces, Agents and People, each newest activity first, the self row last among people', () => {
        activity.dm1 = '2026-10-03'
        activity.founders = '2026-10-02'
        activity.main = '2026-10-01'
        nav({ onOpenAgents: vi.fn() })
        expect(names('Agents')).toEqual(['Claude', 'Add an agent'])
        expect(names('Spaces')).toEqual(['founders', 'main', 'New space'])
        expect(names('People')).toEqual(['Person 1', 'Person 0', 'Me', 'New message'])
        expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Spaces', 'Agents', 'People'])
    })

    it('lists five agents, newest first, keeps the open one, and ends with View all', () => {
        const bots = Array.from({ length: 7 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, createdAt: `2026-09-1${i}`, participants: ['me', `b${i}`] }))
        const many = { ...org, directs: bots, directKinds: Object.fromEntries(bots.map((b) => [b.id, 'agent'])) }
        vi.mocked(useSpacesOrgs).mockImplementation(() => ({ orgs: [many] as unknown as OrgWithSpaces[], loading: false, refresh: vi.fn() }))
        const openAgents = vi.fn()
        render(<SidebarProvider><ServerSpaceNavigation org={many as unknown as OrgWithSpaces} spaceId="main" onOpenSpace={vi.fn()} onOpenAgents={openAgents} showDiscussions={false} /></SidebarProvider>)
        expect(names('Agents')).toEqual(['Bot 6', 'Bot 5', 'Bot 4', 'Bot 3', 'Bot 2', 'Add an agent'])
        const rows = within(screen.getByRole('region', { name: 'Agents' })).getAllByRole('button')
        expect(rows.at(-1)).toHaveAccessibleName('View all agents')
        fireEvent.click(rows.at(-1)!)
        expect(openAgents).toHaveBeenCalledWith(org.id)
        cleanup()
        render(<SidebarProvider><ServerSpaceNavigation org={many as unknown as OrgWithSpaces} spaceId="bot0" onOpenSpace={vi.fn()} onOpenAgents={openAgents} showDiscussions={false} /></SidebarProvider>)
        expect(names('Agents')).toContain('Bot 0')
    })

    it.each(['deactivated', 'removed'])('keeps a %s agent missing from contacts under Agents', (status) => {
        const gone = { id: 'gone-dm', name: `Old agent (${status})`, createdAt: '2026-11-12', participants: ['me', 'gone-agent'] }
        nav({ org: { ...org, directs: [...org.directs, gone], directKinds: { [gone.id]: 'agent' } } as unknown as OrgWithSpaces })
        expect(names('Agents')).toContain(gone.name)
        expect(names('People')).not.toContain(gone.name)
    })

    it('leads with Activity and Threads, then the Agents section, and pins your link to the foot (2026-12-07: no New space button)', () => {
        const openActivity = vi.fn()
        const openAgents = vi.fn()
        nav({ onOpenActivity: openActivity, onOpenAgents: openAgents, onOpenThreads: vi.fn() })
        const order = ['Activity', 'Threads', 'View all agents', 'Invite people'].map((name) => screen.getAllByRole('button', { name })[0])
        for (let i = 1; i < order.length; i++) expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        // New space and New message are their sections' last rows, once each; the button above and its "…" went.
        expect(screen.getAllByRole('button', { name: /New space/ })).toHaveLength(1)
        expect(screen.queryByRole('button', { name: 'Spaces options' })).toBeNull()
        expect(screen.getByRole('region', { name: 'Spaces' })).toContainElement(screen.getByRole('button', { name: /New space/ }))
        fireEvent.click(order[0])
        expect(openActivity).toHaveBeenCalledWith(org.id)
        fireEvent.click(order[2])
        expect(openAgents).toHaveBeenCalledWith(org.id)
        fireEvent.click(screen.getByRole('button', { name: 'Add an agent' }))
        expect(openAgents).toHaveBeenCalledTimes(2)
    })

    it('puts Browse on the Spaces heading, always shown (2026-12-07)', () => {
        const openBrowse = vi.fn()
        nav({ onOpenBrowse: openBrowse })
        const browse = within(screen.getByRole('region', { name: 'Spaces' })).getByRole('button', { name: 'Browse spaces' })
        expect(browse).toHaveAttribute('data-always')
        fireEvent.click(browse)
        expect(openBrowse).toHaveBeenCalledWith(org.id)
    })

    it('lists the open space\'s five most active threads under it, and its Threads page (2026-12-07)', () => {
        stream.messages = [
            { id: 'hot', body: 'Hot plain thread\nmore', replyCount: 2, lastReplyAt: '2026-09-09T00:00:00.000Z', postedAt: '2026-09-08T00:00:00.000Z', author: { memberId: 'p0', actingMode: 'direct' } },
            { id: 'lonely', body: 'No replies', replyCount: 0, postedAt: '2026-09-09T00:00:00.000Z', author: { memberId: 'p0', actingMode: 'direct' } },
        ]
        // A renamed session shows its title, not its first line (2026-12-08).
        stream.threadRoots = new Map([['sess', { id: 'sess', body: 'Session: the long original ask', session: { title: 'sessions vs threads' }, replyCount: 1, lastReplyAt: '2026-09-10T00:00:00.000Z', postedAt: '2026-09-01T00:00:00.000Z', author: { memberId: 'p0', actingMode: 'direct' } }]])
        const openThread = vi.fn()
        const openAll = vi.fn()
        try {
            nav({ onOpenThread: openThread, onOpenSpaceThreads: openAll })
            const tree = () => [...document.querySelectorAll('.spaces-thread-tree button')].map((b) => b.textContent)
            // A plain root counts once it has replies; the archived discussion and a root without replies don't.
            expect(tree()).toEqual(['sessions vs threads', 'Hot plain thread', 'Discussion 3', 'Discussion 2', 'Discussion 1', 'All threads'])
            // Only the open space has a tree.
            expect(document.querySelectorAll('.spaces-thread-tree')).toHaveLength(1)
            fireEvent.click(screen.getByRole('button', { name: 'Discussion 2' }))
            expect(openThread).toHaveBeenCalledWith('main', 'root2')
            fireEvent.click(screen.getByRole('button', { name: 'All threads' }))
            expect(openAll).toHaveBeenCalledWith('main')
            cleanup()
            // The thread in the main pane is the lit row, and its space steps back.
            nav({ onOpenThread: openThread, selectedThreadId: 'root1' })
            expect(screen.getByRole('button', { name: 'Discussion 1' })).toHaveAttribute('aria-current', 'page')
            expect(screen.getByRole('button', { name: 'main' })).not.toHaveAttribute('data-active', 'true')
        } finally {
            stream.messages = []
            stream.threadRoots = new Map()
        }
    })

    it('has no My tasks or Org chart rows (2026-12-07): those views open from their cards', () => {
        nav({ onOpenActivity: vi.fn(), onOpenThreads: vi.fn() })
        expect(screen.queryByRole('button', { name: /My tasks/ })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Org chart' })).toBeNull()
    })

    it('makes a space regular or autonomous, and an autonomous one is not made without its DRI (2026-12-02)', () => {
        nav()
        fireEvent.click(screen.getAllByRole('button', { name: /^New space$/ })[0])
        const dialog = screen.getByRole('dialog', { name: 'Create a space' })
        expect(within(dialog).getByRole('radio', { name: /^Regular/ })).toBeChecked()
        fireEvent.change(within(dialog).getByPlaceholderText('Space name'), { target: { value: 'growth' } })
        fireEvent.click(within(dialog).getByRole('radio', { name: /^Autonomous/ }))
        expect(within(dialog).getByRole('button', { name: 'DRI' })).toBeInTheDocument()
        expect(within(dialog).getByLabelText('Charter')).toBeInTheDocument()
        // An admin's default DRI is the space's own agent, turned on with the space (2026-12-02).
        expect(within(dialog).getByRole('button', { name: 'DRI' })).toHaveTextContent('This space’s own agent')
        expect(within(dialog).getByRole('button', { name: 'Create autonomous space' })).toBeEnabled()
        cleanup()
        // Anyone else picks a team agent: nothing is picked for them.
        permissions.role = 'member'
        nav()
        fireEvent.click(screen.getAllByRole('button', { name: /^New space$/ })[0])
        const theirs = screen.getByRole('dialog', { name: 'Create a space' })
        fireEvent.change(within(theirs).getByPlaceholderText('Space name'), { target: { value: 'growth' } })
        fireEvent.click(within(theirs).getByRole('radio', { name: /^Autonomous/ }))
        expect(within(theirs).getByRole('button', { name: 'Create autonomous space' })).toBeDisabled()
    })

    it('opens the new-chat sheet on the screen the click meant: New space on the space form, New message on the picker', () => {
        nav()
        fireEvent.click(screen.getAllByRole('button', { name: /^New space$/ })[0])
        expect(screen.getByRole('dialog', { name: 'Create a space' })).toBeVisible()
        cleanup()
        nav()
        fireEvent.click(screen.getByRole('button', { name: 'New message' }))
        expect(screen.getByRole('dialog', { name: 'New message' })).toBeVisible()
    })
    it('folds archived spaces under one row at the foot of Spaces', () => {
        const withArchived = { ...org, spaces: [...org.spaces, { id: 'old', name: 'old', createdAt: '2026-08-01', archived: true }] }
        render(<SidebarProvider><ServerSpaceNavigation org={withArchived as unknown as OrgWithSpaces} spaceId="main"
            onOpenSpace={vi.fn()} showDiscussions={false} /></SidebarProvider>)
        const archived = screen.getByRole('button', { name: 'Archived (1)' })
        expect(archived).toHaveAttribute('aria-expanded', 'false')
        expect(screen.getByText('old').closest('[data-open]')).toHaveAttribute('inert')
        fireEvent.click(archived)
        expect(archived).toHaveAttribute('aria-expanded', 'true')
        expect(screen.getByText('old').closest('[data-open]')).not.toHaveAttribute('inert')
    })
    it('opens rename from the row\'s options button as well as the context menu', () => {
        render(<SidebarProvider><ServerSpaceNavigation org={org as unknown as OrgWithSpaces} spaceId="main"
            onOpenSpace={vi.fn()} showDiscussions={false} /></SidebarProvider>)
        fireEvent.keyDown(screen.getByRole('button', { name: 'Options for founders' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Rename space' }))
        expect(screen.getByDisplayValue('founders')).toBeInTheDocument()
    })

    it('opens settings for the selected space from its options menu', () => {
        const onOpenSettings = vi.fn()
        nav({ onOpenSettings })
        fireEvent.keyDown(screen.getByRole('button', { name: 'Options for founders' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Space settings' }))
        expect(onOpenSettings).toHaveBeenCalledTimes(1)
        expect(onOpenSettings.mock.calls[0][0]).toBe(org.id)
        expect(onOpenSettings.mock.calls[0][1]).toBe(org.spaces.find(s => s.name === 'founders')!.id)
    })

    it('hides settings from a non-admin in the target space', () => {
        permissions.role = 'member'
        nav({ onOpenSettings: vi.fn() })
        fireEvent.keyDown(screen.getByRole('button', { name: 'Options for founders' }), { key: 'Enter' })
        expect(screen.queryByRole('menuitem', { name: 'Space settings' })).not.toBeInTheDocument()
    })

    it('nests and expands discussions under a group', () => {
        const onOpenDiscussion = vi.fn()
        nav({ showDiscussions: true, onOpenDiscussion, activeDiscussionCount: 0, renderActiveDiscussions: () => null })
        const founders = screen.getByText('founders').closest('li')!
        expect(within(founders).queryByText('Discussion 3')).toBeNull()
        fireEvent.click(screen.getByLabelText('Expand #founders'))
        fireEvent.click(within(founders).getByText('View all'))
        fireEvent.click(within(founders).getByText('Discussion 0'))
        expect(onOpenDiscussion).toHaveBeenCalledWith('founders', { kind: 'thread', rootMessageId: 'root0' })
        expect(screen.queryByText('Archived discussion')).toBeNull()
    })

    it('marks the online participant of a direct message', () => {
        nav()
        expect(screen.getByTestId('avatar-Person 0')).toHaveAttribute('data-online', 'true')
        expect(screen.getByTestId('avatar-Person 1')).toHaveAttribute('data-online', 'false')
    })
})

it('updates the People sidebar when live online status changes', () => {
    nav()
    for (const online of [true, false, true]) {
        act(() => applyMemberPresence(org.id, 'p0', online))
        expect(screen.getByTestId('avatar-Person 0')).toHaveAttribute('data-online', String(online))
    }
})

// Unread only on the rail (2026-12-18, spaces-ux plans/spaces-rail-unread-filter.md).
describe('unread only', () => {
    const toggle = () => screen.getByRole('button', { name: /^Unread only/ })

    it('shows a row with something unread, or the open one, and everything when off', () => {
        expect(railRowShown({ unread: 0, forYou: 0 }, false, false)).toBe(true)
        expect(railRowShown({ unread: 3, forYou: 0 }, false, true)).toBe(true)
        expect(railRowShown({ unread: 1, forYou: 1 }, false, true)).toBe(true)
        expect(railRowShown({ unread: 0, forYou: 0 }, true, true)).toBe(true)
        expect(railRowShown({ unread: 0, forYou: 0 }, false, true)).toBe(false)
    })

    it('keeps only unread spaces and chats, and the open space, with the section actions out of the way', () => {
        forced.set('founders', { unread: 2, forYou: 0 })
        forced.set('dm1', { unread: 1, forYou: 1 })
        nav({ onOpenAgents: vi.fn() })
        expect(toggle()).toHaveAttribute('aria-pressed', 'false')
        expect(toggle()).toHaveTextContent('Unread only2')
        fireEvent.click(toggle())
        expect(toggle()).toHaveAttribute('aria-pressed', 'true')
        // A row's text ends with its badge's figure.
        expect(names('Spaces')).toEqual(['founders2', 'main'])
        expect(names('People')).toEqual(['Person 11'])
        expect(screen.queryByRole('region', { name: 'Agents' })).toBeNull()
        expect(localStorage.getItem(`spaces:railUnreadOnly:${org.id}`)).toBe('1')
        fireEvent.click(toggle())
        expect(names('Spaces')).toEqual(['founders2', 'main', 'New space'])
    })

    it('says all caught up when nothing but the open space is left out, and Show all turns it off', () => {
        localStorage.setItem(`spaces:railUnreadOnly:${org.id}`, '1')
        nav({ spaceId: 'nowhere' })
        expect(screen.getByRole('status')).toHaveTextContent('All caught up')
        fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
        expect(toggle()).toHaveAttribute('aria-pressed', 'false')
        expect(names('Spaces')).toContain('main')
    })

    it('lists every unread agent chat, not just the newest five', () => {
        const bots = Array.from({ length: 7 }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, createdAt: `2026-09-1${i}`, participants: ['me', `b${i}`] }))
        const many = { ...org, directs: bots, directKinds: Object.fromEntries(bots.map((b) => [b.id, 'agent'])) }
        vi.mocked(useSpacesOrgs).mockImplementation(() => ({ orgs: [many] as unknown as OrgWithSpaces[], loading: false, refresh: vi.fn() }))
        localStorage.setItem(`spaces:railUnreadOnly:${org.id}`, '1')
        render(<SidebarProvider><ServerSpaceNavigation org={many as unknown as OrgWithSpaces} spaceId="main" onOpenSpace={vi.fn()} onOpenAgents={vi.fn()} showDiscussions={false} /></SidebarProvider>)
        // No unread agent chat: the section goes.
        expect(screen.queryByRole('region', { name: 'Agents' })).toBeNull()
        cleanup()
        resetRailUnreadOnly()
        localStorage.setItem(`spaces:railUnreadOnly:${org.id}`, '1')
        // The oldest agent chat, past the newest five, gets a reply.
        // (The mock reads `forced` per render, so set it before rendering.)
        forced.set('bot0', { unread: 1, forYou: 1 })
        render(<SidebarProvider><ServerSpaceNavigation org={many as unknown as OrgWithSpaces} spaceId="main" onOpenSpace={vi.fn()} onOpenAgents={vi.fn()} showDiscussions={false} /></SidebarProvider>)
        expect(names('Agents')).toEqual(['Bot 01'])
    })
})
