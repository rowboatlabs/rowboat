import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { MyThreadsView } from './my-threads-view'

// The app's read marks, controllable: a mark noted here is what the store would hold after reading.
type Mark = { following: boolean; readOffset: number; lastReplyOffset: number; unreadReplies: number | null; unreadMentions: number }
const reads = vi.hoisted(() => ({ marks: new Map<string, unknown>(), listeners: new Set<() => void>(), version: 0 }))
vi.mock('@/lib/spaces-read-state', async (orig) => {
    const { useSyncExternalStore } = await import('react')
    return {
        ...(await orig<typeof import('@/lib/spaces-read-state')>()),
        getThreadReadState: (_org: string, spaceId: string, root: string) => reads.marks.get(`${spaceId}/${root}`),
        useReadStateVersion: () => useSyncExternalStore((l) => { reads.listeners.add(l); return () => reads.listeners.delete(l) }, () => reads.version),
    }
})
const resetReadState = () => { reads.marks.clear(); reads.version = 0 }
const noteThreadReadState = (_org: string, spaceId: string, root: string, mark: Mark) => {
    reads.marks.set(`${spaceId}/${root}`, mark)
    reads.version++
    for (const l of reads.listeners) l()
}

// Your threads across the server (2026-11-05): All / Sessions / Named over
// Harbor's list, Archived fetched when shown, End session on a session's menu.

const listing = (id: string, opts: { session?: string; topic?: string; status?: spaces.ThreadStatus; space?: string; unread?: number; author?: string; repliers?: string[] } = {}): spaces.ThreadListing => ({
    spaceId: opts.space === 'Design' ? 'design' : 'main',
    spaceName: opts.space ?? 'Main',
    spaceKind: 'shared',
    root: {
        id, spaceId: 'main', author: { memberId: opts.author ?? 'me', actingMode: 'direct' }, body: `${id} body`, postedAt: '2026-11-05T10:00:00Z', offset: 1,
        replyCount: 2, replyAuthors: opts.repliers ?? [], reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false,
        ...(opts.session ? { session: { title: opts.session } } : {}),
    } as spaces.Message,
    ...(opts.topic ? { topic: { id: `t-${id}`, spaceId: 'main', rootMessageId: id, title: opts.topic, archived: false } as spaces.Topic } : {}),
    status: opts.status ?? 'idle',
    unreadReplies: opts.unread ?? 0,
    unreadMentions: 0,
    lastActivityAt: '2026-11-05T10:00:00Z',
})

let live: spaces.ThreadListing[] = []
vi.mock('@/lib/spaces-my-threads', async (orig) => ({
    ...(await orig<typeof import('@/lib/spaces-my-threads')>()),
    useMyThreads: () => ({ threads: live, loaded: true }),
    refreshMyThreads: vi.fn(async () => {}),
}))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceNames: () => new Map([['dm-harsh', 'Harsh'], ['dm-gagan', 'Gagan']]) }))
vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => [{ id: 'me', displayName: 'Arjun' }, { id: 'harsh', displayName: 'Harsh' }, { id: 'gagan', displayName: 'Gagan' }] }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

const invoke = vi.fn(async (channel: string): Promise<unknown> => channel === 'spaces:myThreads' ? { threads: [listing('old', { session: 'old work' })] } : {})
beforeEach(() => { Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } }) })
afterEach(() => { cleanup(); vi.clearAllMocks(); window.localStorage.clear() })

const org = { id: 'org', memberId: 'me', address: 'spaces.example.com', spaces: [{ id: 'main' }, { id: 'design' }] } as unknown as OrgWithSpaces

function mount() {
    const onOpenThread = vi.fn()
    render(<MyThreadsView org={org} onOpenThread={onOpenThread} />)
    return onOpenThread
}

describe('your threads', () => {
    beforeEach(() => {
        live = [
            listing('s1', { session: 'fix thread nav', status: 'needs_you', unread: 1 }),
            listing('p1', { repliers: ['harsh'] }),
            listing('d1', { topic: 'Pricing page', space: 'Design', status: 'working', author: 'gagan' }),
        ]
    })

    it('lists every thread you are in, with its space and where it stands, and opens one', () => {
        const onOpenThread = mount()
        expect(screen.getByRole('button', { name: /^fix thread nav Main · Arjun · 2 replies .*· Needs you/ })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^p1 body Main/ })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^Pricing page Design .*Working/ })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /^Pricing page/ }))
        expect(onOpenThread).toHaveBeenCalledWith('design', 'd1')
    })

    it('narrows to sessions and to named threads', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Sessions' }))
        expect(screen.getByRole('button', { name: /^fix thread nav/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^p1 body/ })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Named' }))
        expect(screen.getByRole('button', { name: /^Pricing page/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^fix thread nav/ })).toBeNull()
    })

    it('ends a session from its menu', async () => {
        mount()
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Options for fix thread nav' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'End session' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:archiveThread', { orgId: 'org', spaceId: 'main', rootMessageId: 's1', archived: true }))
    })

    it('has the space tab\'s filters: By me, people, and spaces', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'By me' }))
        expect(screen.queryByRole('button', { name: /^Pricing page/ })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'All' }))

        fireEvent.pointerDown(screen.getByRole('button', { name: 'Filter by participant' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Harsh/ }))
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        expect(await screen.findByRole('button', { name: /^p1 body/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^fix thread nav/ })).toBeNull()
        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Participants: Harsh' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Everyone/ }))
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

        fireEvent.pointerDown(await screen.findByRole('button', { name: 'Filter by space' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Design/ }))
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        expect(await screen.findByRole('button', { name: /^Pricing page/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^p1 body/ })).toBeNull()
    })

    it('names a DM for the other person, in its row and in the space filter', async () => {
        const dm = (id: string, spaceId: string) => ({ ...listing(id), spaceId, spaceName: 'Direct message', spaceKind: 'direct' as const })
        live = [dm('h1', 'dm-harsh'), dm('g1', 'dm-gagan')]
        mount()
        expect(screen.getByRole('button', { name: /^h1 body Harsh · Arjun/ })).toBeInTheDocument()
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Filter by space' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /Gagan/ }))
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
        expect(await screen.findByRole('button', { name: 'Spaces: Gagan' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^h1 body/ })).toBeNull()
        expect(screen.queryByText('Direct message')).toBeNull()
    })

    it('renames a session from its menu, as the space tab does', async () => {
        mount()
        fireEvent.pointerDown(screen.getByRole('button', { name: 'Options for fix thread nav' }), { button: 0, ctrlKey: false })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }))
        const input = await screen.findByRole('textbox', { name: 'Session title' })
        fireEvent.change(input, { target: { value: 'fix the rail' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setSession', { orgId: 'org', spaceId: 'main', rootMessageId: 's1', session: { title: 'fix the rail' } }))
    })

    it('fetches the archived ones when shown', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Archived' }))
        expect(await screen.findByRole('button', { name: /^old work/ })).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:myThreads', { orgId: 'org', archived: true })
    })
})

// Unread only (2026-12-13, spaces-ux plans/threads-unread-filter.md).
describe('unread only', () => {
    beforeEach(() => {
        resetReadState()
        live = [
            listing('n1', { session: 'needs me', status: 'needs_you' }),
            listing('u1', { session: 'has replies', unread: 2 }),
            listing('r1', { session: 'all read' }),
        ]
    })
    const toggle = () => screen.getByRole('button', { name: /^Unread only/ })

    it('shows only threads that need you or have unread replies, says how many, and remembers the choice', () => {
        mount()
        expect(toggle()).toHaveAttribute('aria-pressed', 'false')
        expect(toggle()).toHaveTextContent('Unread only · 2')
        fireEvent.click(toggle())
        expect(toggle()).toHaveAttribute('aria-pressed', 'true')
        expect(screen.getByRole('button', { name: /^needs me/ })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^has replies/ })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^all read/ })).not.toBeInTheDocument()
        expect(window.localStorage.getItem('spaces:my-threads-unread:org')).toBe('1')
        cleanup()
        mount()
        expect(toggle()).toHaveAttribute('aria-pressed', 'true')
        expect(screen.queryByRole('button', { name: /^all read/ })).not.toBeInTheDocument()
    })

    it('says all caught up when nothing is unread, with a way back to every thread', () => {
        live = [listing('r1', { session: 'all read' })]
        mount()
        expect(toggle()).toHaveTextContent(/^Unread only$/)
        fireEvent.click(toggle())
        expect(screen.getByText('All caught up')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Show all threads' }))
        expect(screen.getByRole('button', { name: /^all read/ })).toBeInTheDocument()
        expect(toggle()).toHaveAttribute('aria-pressed', 'false')
    })

    it('drops a thread the moment the app marks it read, and keeps one you opened from the list', () => {
        live = [
            listing('u1', { session: 'has replies', unread: 2 }),
            listing('u2', { session: 'opened one', unread: 1 }),
        ]
        const onOpenThread = mount()
        fireEvent.click(toggle())
        fireEvent.click(screen.getByRole('button', { name: /^opened one/ }))
        expect(onOpenThread).toHaveBeenCalledWith('main', 'u2')
        act(() => {
            noteThreadReadState('org', 'main', 'u1', { following: true, readOffset: 9, lastReplyOffset: 9, unreadReplies: 0, unreadMentions: 0 })
            noteThreadReadState('org', 'main', 'u2', { following: true, readOffset: 9, lastReplyOffset: 9, unreadReplies: 0, unreadMentions: 0 })
        })
        expect(screen.queryByRole('button', { name: /^has replies/ })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: /^opened one/ })).toBeInTheDocument()
    })
})
