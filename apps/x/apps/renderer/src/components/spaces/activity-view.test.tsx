import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// Activity is the org's query, folded into conversations (2026-12-17): the
// view asks spaces:getActivity once per unread setting, names rows from the
// page's own names, files each under a tab, and a row opens the message it is
// about. lib/spaces-activity-conversations.test.ts pins the fold itself.

vi.mock('@/components/spaces/atoms', () => ({
    MemberAvatar: ({ name }: { name: string }) => <span data-testid="avatar">{name}</span>,
    Segmented: ({ value, options, onChange }: { value: string; options: Array<{ value: string; label: string }>; onChange: (v: string) => void }) => (
        <div>{options.map((o) => <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>
    ),
}))
vi.mock('@/components/spaces/message-row', () => ({ DayDivider: ({ label }: { label: string }) => <div>{label}</div> }))

import { RecentActivity } from './recent-activity'
import { ActivityView } from './activity-view'
import { actorLabel, excerptOf, reasonLabel } from '@/lib/spaces-activity'
import { resetActivityCache } from '@/lib/spaces-activity-cache'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

const org = { id: 'org-1', name: 'Rowboat Labs', memberId: 'ramnique', spaces: [], directs: [] } as unknown as OrgWithSpaces
const now = new Date().toISOString()
const msg = (id: string, body: string, author = 'harsh', threadRoot?: string): spaces.Message =>
    ({ id, spaceId: 'road', author: { memberId: author, actingMode: 'direct' }, body, postedAt: now, offset: 5, replyCount: 0, reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false, ...(threadRoot ? { threadRoot } : {}) }) as unknown as spaces.Message

const page: spaces.SpacesActivityPage = {
    items: [
        { id: 'm:1', kind: 'mention', spaceId: 'road', spaceKind: 'shared', spaceName: 'Roadboard', message: msg('1', 'hey [@Ramnique](#member:ramnique) look'), actors: [{ memberId: 'harsh', actingMode: 'direct' }], at: now, unread: true },
        { id: 'm:2', kind: 'reply', spaceId: 'road', spaceKind: 'shared', spaceName: 'Roadboard', threadRootId: 'root', message: { ...msg('2', 'done', 'arjun', 'root'), author: { memberId: 'arjun', actingMode: 'agent', agentName: 'Rowboat' } }, actors: [{ memberId: 'arjun', actingMode: 'agent', agentName: 'Rowboat' }], at: now, unread: false },
        { id: 'r:3:👍', kind: 'reaction', spaceId: 'road', spaceKind: 'shared', spaceName: 'Roadboard', message: msg('3', 'my **plan**', 'ramnique'), actors: [{ memberId: 'harsh', actingMode: 'direct' }, { memberId: 'arjun', actingMode: 'direct' }], emoji: '👍', at: now, unread: true },
        { id: 'm:4', kind: 'dm', spaceId: 'dm-harsh', spaceKind: 'direct', spaceName: 'dm', message: msg('4', 'got a minute?'), actors: [{ memberId: 'harsh', actingMode: 'direct' }], at: now, unread: false },
    ],
    seenAt: null,
    names: { ramnique: 'Ramnique', harsh: 'Harsh', arjun: 'Arjun' },
}

// `listener` is the latest subscriber (what RecentActivity's tests watch);
// `all` holds every live one, including the Activity cache's per-org listener.
const feed = vi.hoisted(() => ({ listener: null as ((event: spaces.SpacesBusEvent) => void) | null, all: new Set<(event: spaces.SpacesBusEvent) => void>() }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: spaces.SpacesBusEvent) => void) => {
    feed.listener = listener
    feed.all.add(listener)
    return () => { feed.listener = null; feed.all.delete(listener) }
} }))

const invoke = vi.fn()
beforeEach(() => {
    resetActivityCache()
    invoke.mockReset()
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:getActivity') return page
        if (channel === 'spaces:markActivitySeen') return { seenAt: now }
        if (channel === 'spaces:myThreads') return { threads: [] }
        if (channel === 'spaces:listOrgMembers') return { members: [] }
        throw new Error(`unexpected ${channel}`)
    })
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})
// The page keeps its filters in storage: a test that picks one must not narrow the next.
afterEach(() => { cleanup(); window.localStorage.clear() })

describe('labels', () => {
    const names = new Map([['harsh', 'Harsh'], ['arjun', 'Arjun']])
    it('name actors, agents as their person’s Rowboat, and fold crowds', () => {
        expect(actorLabel([{ memberId: 'harsh', actingMode: 'direct' }], names)).toBe('Harsh')
        expect(actorLabel([{ memberId: 'arjun', actingMode: 'agent' }], names)).toBe("Arjun's Rowboat")
        expect(actorLabel([{ memberId: 'harsh', actingMode: 'direct' }, { memberId: 'arjun', actingMode: 'direct' }], names)).toBe('Harsh and Arjun')
        expect(actorLabel([{ memberId: 'a', actingMode: 'direct' }, { memberId: 'b', actingMode: 'direct' }, { memberId: 'c', actingMode: 'direct' }, { memberId: 'd', actingMode: 'direct' }], names)).toBe('a, b and 2 others')
    })
    it('say what happened and where', () => {
        expect(reasonLabel(page.items[0]!)).toBe('mentioned you in #Roadboard')
        expect(reasonLabel(page.items[1]!)).toBe('replied in a thread in #Roadboard')
        expect(reasonLabel(page.items[2]!)).toBe('reacted 👍 to your message in #Roadboard')
        expect(reasonLabel(page.items[3]!)).toBe('messaged you')
    })
    it('excerpts flatten mentions and markdown', () => {
        expect(excerptOf('hey [@R](#member:ramnique) see [the doc](https://x) **now**', new Map([['ramnique', 'Ramnique']]))).toBe('hey @Ramnique see the doc now')
    })
})

/** A tab of the filter, not a row that carries the same word. */
const tab = (name: RegExp) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name })

describe('ActivityView', () => {
    it('renders a row per conversation and opens the message a row is about', async () => {
        const onOpenMessage = vi.fn()
        render(<ActivityView org={org} onOpenMessage={onOpenMessage} />)
        await screen.findByText('hey @Ramnique look')
        expect(invoke).toHaveBeenCalledWith('spaces:getActivity', { orgId: 'org-1', limit: 100 })
        expect(screen.getAllByRole('listitem')).toHaveLength(4)
        expect(screen.getByText("Arjun's Rowboat replied")).toBeTruthy()
        expect(screen.getByText('👍 Harsh and Arjun on your message')).toBeTruthy()
        expect(screen.getByText('my plan')).toBeTruthy()
        // A row's button is its title; this thread is not one of yours and its root is not on the page, so it has no name.
        fireEvent.click(screen.getByRole('button', { name: 'Thread' }))
        expect(onOpenMessage).toHaveBeenCalledWith({ orgId: 'org-1', spaceId: 'road', rail: { kind: 'thread', rootMessageId: 'root' }, messageId: '2' })
        fireEvent.click(screen.getByRole('button', { name: 'Direct message' }))
        expect(onOpenMessage).toHaveBeenLastCalledWith({ orgId: 'org-1', spaceId: 'dm-harsh', rail: { kind: 'general' }, messageId: '4' })
        // Listing Activity isn't viewing the original message's reactions.
        expect(invoke).not.toHaveBeenCalledWith('spaces:markActivitySeen', expect.anything())
    })

    it('folds a thread’s events into one row that reads in place', async () => {
        const thread = (id: string, body: string, author: string, unread: boolean): spaces.SpacesActivityItem =>
            ({ id: `m:${id}`, kind: 'reply', spaceId: 'road', spaceKind: 'shared', spaceName: 'Roadboard', threadRootId: 'root', message: msg(id, body, author, 'root'), actors: [{ memberId: author, actingMode: 'direct' }], at: now, unread })
        invoke.mockImplementation(async (channel: string) => {
            if (channel === 'spaces:getActivity') return { ...page, items: [thread('9', 'the newest', 'arjun', true), thread('8', 'the middle', 'harsh', true), thread('7', 'the oldest unread', 'arjun', true)] }
            if (channel === 'spaces:myThreads') return { threads: [] }
            return { members: [] }
        })
        const onOpenMessage = vi.fn()
        render(<ActivityView org={org} onOpenMessage={onOpenMessage} />)
        await screen.findByText('the newest')
        expect(screen.getAllByRole('listitem')).toHaveLength(1)
        expect(screen.getByText('3 new replies')).toBeTruthy()
        expect(screen.queryByText('the middle')).toBeNull()
        // The row opens the first message you haven't read, not the newest.
        fireEvent.click(screen.getByRole('button', { name: 'Thread' }))
        expect(onOpenMessage).toHaveBeenCalledWith(expect.objectContaining({ messageId: '7' }))
        fireEvent.click(screen.getByRole('button', { name: 'Show the messages here' }))
        expect(screen.getByText('the middle')).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Open thread' })).toBeTruthy()
    })

    it('pills file what is loaded and ask the org nothing; Unread asks again', async () => {
        render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
        await screen.findByText('hey @Ramnique look')
        const calls = () => invoke.mock.calls.filter(([channel]) => channel === 'spaces:getActivity').length
        expect(calls()).toBe(1)
        // An unread mention needs you; a person's agent with the last word is an agent's update.
        fireEvent.click(tab(/Needs you/))
        expect(screen.getByText('hey @Ramnique look')).toBeTruthy()
        expect(screen.queryByText('done')).toBeNull()
        fireEvent.click(tab(/Agent updates/))
        expect(screen.getByText('done')).toBeTruthy()
        expect(screen.queryByText('hey @Ramnique look')).toBeNull()
        expect(calls()).toBe(1)
        // 2026-12-18: "Unread only" was a switch; it is a pill, and FYI went.
        expect(within(screen.getByRole('group', { name: 'Show' })).queryByRole('button', { name: /FYI/ })).toBeNull()
        fireEvent.click(tab(/Unread/))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getActivity', { orgId: 'org-1', unread: true, limit: 100 }))
        expect(screen.getByText('hey @Ramnique look')).toBeTruthy()
        expect(screen.queryByText('got a minute?')).toBeNull()
    })

    // One list (2026-12-18, Arjun in rowboat): the Threads page's threads are rows here, with its menu and filters.
    describe('your threads', () => {
        const listing = (id: string, over: { session?: string; topic?: string; author?: string; unread?: number; replies?: number } = {}): spaces.ThreadListing => ({
            spaceId: 'road', spaceName: 'Roadboard', spaceKind: 'shared',
            root: { ...msg(id, `${id} body`, over.author ?? 'ramnique'), replyCount: over.replies ?? 2, replyAuthors: ['harsh'], ...(over.session ? { session: { title: over.session } } : {}) },
            ...(over.topic ? { topic: { id: `t-${id}`, title: over.topic, archived: false } } : {}),
            status: 'idle', unreadReplies: over.unread ?? 0, unreadMentions: 0, lastActivityAt: now,
        }) as unknown as spaces.ThreadListing
        beforeEach(() => {
            invoke.mockImplementation(async (channel: string, args: { archived?: boolean }) => {
                if (channel === 'spaces:getActivity') return page
                if (channel === 'spaces:myThreads') return { threads: args.archived ? [listing('old', { session: 'old work' })] : [listing('s1', { session: 'fix thread nav', unread: 1 }), listing('d1', { topic: 'Pricing page', author: 'harsh' })] }
                if (channel === 'spaces:listOrgMembers') return { members: [] }
                return {}
            })
        })

        it('are rows among the rest, and one with nothing in Activity opens at its root', async () => {
            const onOpenMessage = vi.fn()
            render(<ActivityView org={org} onOpenMessage={onOpenMessage} />)
            await screen.findByRole('button', { name: 'fix thread nav' })
            // The four conversations Activity holds, and the two threads it has nothing on.
            expect(screen.getAllByRole('listitem')).toHaveLength(6)
            expect(screen.getByText('1 new reply')).toBeTruthy()
            fireEvent.click(screen.getByRole('button', { name: 'Pricing page' }))
            expect(onOpenMessage).toHaveBeenCalledWith({ orgId: 'org-1', spaceId: 'road', rail: { kind: 'thread', rootMessageId: 'd1' }, messageId: 'd1' })
        })

        it('end a session from its menu, and list what is archived', async () => {
            render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
            fireEvent.pointerDown(await screen.findByRole('button', { name: 'Options for fix thread nav' }), { button: 0, ctrlKey: false })
            fireEvent.click(await screen.findByRole('menuitem', { name: 'End session' }))
            await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:archiveThread', { orgId: 'org-1', spaceId: 'road', rootMessageId: 's1', archived: true }))
            fireEvent.click(tab(/Archived/))
            expect(await screen.findByRole('button', { name: 'old work' })).toBeTruthy()
            expect(screen.queryByRole('button', { name: 'fix thread nav' })).toBeNull()
        })

        it('narrow by kind from the Filter menu, which a DM and a lone message have none of', async () => {
            render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
            await screen.findByRole('button', { name: 'fix thread nav' })
            fireEvent.pointerDown(screen.getByRole('button', { name: 'Filter' }), { button: 0, ctrlKey: false })
            fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Sessions' }))
            await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(1))
            expect(screen.getByRole('button', { name: 'fix thread nav' })).toBeTruthy()
            expect(screen.getByRole('button', { name: 'Filter, 1 on' })).toBeTruthy()
        })
    })

    it('a hidden view never marks seen', async () => {
        render(<ActivityView org={org} active={false} onOpenMessage={vi.fn()} />)
        await screen.findByText('hey @Ramnique look')
        expect(invoke).not.toHaveBeenCalledWith('spaces:markActivitySeen', expect.anything())
    })

    // 2026-10-21: the view unmounts whenever a channel opens; coming back
    // paints the last page and keeps the filter, with no refetch.
    it('coming back paints the cached page and filter without refetching', async () => {
        const calls = () => invoke.mock.calls.filter(([channel]) => channel === 'spaces:getActivity').length
        const first = render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
        await screen.findByText('hey @Ramnique look')
        fireEvent.click(tab(/Needs you/))
        first.unmount()
        render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
        expect(screen.getByText('hey @Ramnique look')).toBeTruthy()
        expect(screen.queryByText('Loading…')).toBeNull()
        expect(tab(/Needs you/).getAttribute('aria-pressed')).toBe('true')
        await act(async () => {})
        expect(calls()).toBe(1)
    })

    it('refetches on return only when something changed while away', async () => {
        const calls = () => invoke.mock.calls.filter(([channel]) => channel === 'spaces:getActivity').length
        const first = render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
        await screen.findByText('hey @Ramnique look')
        first.unmount()
        act(() => { for (const listener of feed.all) listener({ orgId: org.id, frame: { kind: 'notify' } } as spaces.SpacesBusEvent) })
        render(<ActivityView org={org} onOpenMessage={vi.fn()} />)
        expect(screen.getByText('hey @Ramnique look')).toBeTruthy()
        await waitFor(() => expect(calls()).toBe(2))
    })
})


describe('RecentActivity', () => {
    it('shows the same events, opens DM and discussion messages, and leaves seen state alone', async () => {
        const onOpenMessage = vi.fn()
        const onOpenActivity = vi.fn()
        render(<RecentActivity orgId={org.id} onOpenMessage={onOpenMessage} onOpenActivity={onOpenActivity} />)
        await screen.findByText('hey @Ramnique look')
        expect(invoke).toHaveBeenCalledWith('spaces:getActivity', { orgId: org.id, limit: 45 })
        fireEvent.click(screen.getByText('done'))
        expect(onOpenMessage).toHaveBeenCalledWith({ orgId: org.id, spaceId: 'road', rail: { kind: 'thread', rootMessageId: 'root' }, messageId: '2' })
        fireEvent.click(screen.getByText('got a minute?'))
        expect(onOpenMessage).toHaveBeenLastCalledWith({ orgId: org.id, spaceId: 'dm-harsh', rail: { kind: 'general' }, messageId: '4' })
        fireEvent.click(screen.getByRole('button', { name: 'View all activity' }))
        expect(onOpenActivity).toHaveBeenCalledWith(org.id)
        expect(invoke.mock.calls.every(([channel]) => channel === 'spaces:getActivity')).toBe(true)
    })

    it('keeps the newest 45 events in server order', async () => {
        invoke.mockResolvedValue({ ...page, items: Array.from({ length: 50 }, (_, i) => ({
            ...page.items[0], id: `event-${i}`, message: msg(`msg-${i}`, `Event ${i}`),
        })) })
        render(<RecentActivity orgId={org.id} onOpenMessage={vi.fn()} />)
        await screen.findByText('Event 0')
        expect(screen.getAllByRole('listitem')).toHaveLength(45)
        expect(screen.getAllByRole('listitem')[44].textContent).toContain('Event 44')
        expect(screen.queryByText('Event 45')).toBeNull()
    })

    it('ignores stale requests after switching orgs or hiding the view', async () => {
        let resolveOld!: (value: spaces.SpacesActivityPage) => void
        invoke.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
        const view = render(<RecentActivity orgId={org.id} onOpenMessage={vi.fn()} />)
        view.rerender(<RecentActivity orgId="other" onOpenMessage={vi.fn()} />)
        await screen.findByText('done')
        await act(async () => resolveOld({ ...page, items: [] }))
        expect(screen.getByText('done')).toBeTruthy()
        view.rerender(<RecentActivity orgId="other" active={false} onOpenMessage={vi.fn()} />)
        expect(feed.listener).toBeNull()
        // Only this view's own loads: an earlier test's late roster or threads
        // call can land here on a slow runner (2026-12-18, #1760's CI).
        expect(invoke.mock.calls.filter(([channel]) => channel === 'spaces:getActivity')).toHaveLength(2)
    })

    it('coalesces live events for this org and cleans up pending refreshes', async () => {
        vi.useFakeTimers()
        try {
            const view = render(<RecentActivity orgId={org.id} onOpenMessage={vi.fn()} />)
            await act(async () => {})
            const notify = (orgId: string) => feed.listener?.({ orgId, frame: { kind: 'notify' } } as spaces.SpacesBusEvent)
            act(() => { notify('other'); vi.advanceTimersByTime(1000) })
            expect(invoke).toHaveBeenCalledTimes(1)
            act(() => { notify(org.id); notify(org.id) })
            await act(async () => { vi.advanceTimersByTime(1000) })
            expect(invoke).toHaveBeenCalledTimes(2)
            act(() => notify(org.id))
            view.unmount()
            await act(async () => { vi.advanceTimersByTime(1000) })
            expect(invoke).toHaveBeenCalledTimes(2)
        } finally { vi.useRealTimers() }
    })
})
