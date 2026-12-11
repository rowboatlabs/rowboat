import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

// Spaces' one search (2026-12-10, "search" in rowboat): the org's search with
// a selector for the space on screen, the spaces and people a query names, and
// the filter grammar it teaches (2026-11-06) — the filters on focus, a
// filter's values while it is half-typed.

const roster: spaces.Member[] = [
    { id: 'me1', displayName: 'Ramnique Singh', role: 'admin', kind: 'human' },
    { id: 'harsh', displayName: 'Harsh Verma', role: 'member', kind: 'human' },
    { id: 'arjun', displayName: 'Arjun Maheswaran', role: 'member', kind: 'human' },
] as spaces.Member[]

vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => roster, usePeopleOnline: () => new Set(['harsh']) }))
vi.mock('@/hooks/use-spaces', () => ({ refreshSpacesOrgs: vi.fn(async () => {}) }))
vi.mock('@/hooks/use-space-chat', () => ({ STREAM_READ_KEY: 'stream', useSpacesUnreadCounts: () => new Map() }))
// The avatar reads profiles, photos and presence from stores of its own; here it is its name.
vi.mock('./atoms', () => ({ MemberAvatar: ({ name }: { name: string }) => <span data-testid="avatar" data-name={name} /> }))
vi.mock('@/lib/spaces-jump', () => ({ requestJump: vi.fn() }))
vi.mock('@/lib/spaces-visits', () => ({ spaceVisitedAt: () => null }))
vi.mock('@/hooks/use-debounce', () => ({ useDebounce: <T,>(v: T) => v }))

const space = (id: string, name: string, extra: Partial<spaces.Space> = {}) =>
    ({ id, name, createdAt: '2026-11-01T00:00:00.000Z', kind: 'shared', visibility: 'open', archived: false, ...extra }) as spaces.Space
const org = {
    id: 'org-1',
    name: 'Acme',
    memberId: 'me1',
    address: 'acme.test',
    spaces: [space('S1', 'general'), space('S2', 'design', { visibility: 'private' })],
    directs: [space('D1', 'dm', { kind: 'direct', participants: ['me1', 'harsh'] } as Partial<spaces.Space>)],
    directLabels: { D1: 'Harsh Verma' },
} as unknown as OrgWithSpaces

const EMPTY: spaces.SearchResults = { messages: [], topics: [], assets: [], threads: [], truncated: { messages: false, topics: false, assets: false, threads: false } }
const hit = (spaceId: string, id: string, snippet: string): spaces.MessageSearchHit => ({
    spaceId,
    messageId: id,
    threadRootId: id,
    author: { memberId: 'harsh', actingMode: 'direct' },
    snippet,
    postedAt: '2026-11-06T10:00:00.000Z',
    offset: 1,
})
/** A thread of one: a lone message with no replies and no name. */
const lone = (h: spaces.MessageSearchHit, extra: Partial<spaces.ThreadSearchHit> = {}): spaces.ThreadSearchHit => ({
    spaceId: h.spaceId, threadRootId: h.threadRootId, titleMatch: false, rootText: h.snippet, replyCount: 0, matches: 1, hit: h, at: h.postedAt, ...extra,
})
const invoke = vi.fn(async (_channel: string, _args: Record<string, unknown>): Promise<spaces.SearchResults> => EMPTY)

import { SearchRow, serverQueryOf, SpacesSearchBar } from './spaces-search-bar'

beforeEach(() => {
    invoke.mockClear()
    localStorage.clear()
    // jsdom has no layout: the selected row scrolls itself into view.
    Element.prototype.scrollIntoView = () => {}
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})
afterEach(cleanup)

const onOpen = vi.fn()
const mount = (props: { spaceId?: string; active?: boolean } = {}) => {
    onOpen.mockClear()
    const openRef: { current: (() => void) | null } = { current: null }
    render(<SpacesSearchBar org={org} spaceId={'spaceId' in props ? props.spaceId : 'S1'} active={props.active ?? true} onOpen={onOpen} openRef={openRef} />)
    // The sidebar's row opens the dialog through openRef (2026-12-11).
    act(() => openRef.current?.())
    const input = screen.getByRole('textbox', { name: 'Search' })
    fireEvent.focus(input)
    return input as HTMLInputElement
}
const lastAsk = () => invoke.mock.calls.at(-1)

describe('SpacesSearchBar', () => {
    it('searches the org by default, and Tab switches to the space on screen', async () => {
        const input = mount()
        expect(input).toHaveAttribute('placeholder', 'Search Acme')
        expect(screen.getByRole('button', { name: /Search all of Acme/ })).toHaveAttribute('aria-pressed', 'true')
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', q: 'budget', kinds: ['threads', 'assets'], limit: 5 }]))

        fireEvent.keyDown(input, { key: 'Tab' })
        expect(screen.getByRole('button', { name: /Search #general for budget/ })).toHaveAttribute('aria-pressed', 'true')
        expect(input).toHaveAttribute('placeholder', 'Search #general')
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', spaceId: 'S1', q: 'budget', kinds: ['threads', 'assets'], limit: 5 }]))
    })

    it('offers no scope rows when no space is open: the org is the one search', () => {
        mount({ spaceId: undefined })
        expect(screen.queryByRole('button', { name: /Search all of Acme/ })).toBeNull()
    })

    it('in:# picks a space to search, and Backspace on an empty bar widens again', async () => {
        const input = mount()
        fireEvent.change(input, { target: { value: 'in:#des' } })
        expect(screen.getByText('Search in')).toBeTruthy()
        expect(screen.getByText('design')).toBeTruthy()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(input.value).toBe('')
        expect(input).toHaveAttribute('placeholder', 'Search #design')
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', spaceId: 'S2', q: 'budget', kinds: ['threads', 'assets'], limit: 5 }]))
        fireEvent.change(input, { target: { value: '' } })
        fireEvent.keyDown(input, { key: 'Backspace' })
        expect(input).toHaveAttribute('placeholder', 'Search Acme')
    })

    it('labels hits with their space and opens them there', async () => {
        invoke.mockResolvedValue({ ...EMPTY, threads: [lone(hit('S2', 'm1', 'the budget draft'))] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(screen.getByText('#design')).toBeTruthy())
        fireEvent.click(screen.getByText(/draft/))
        expect(onOpen).toHaveBeenCalledWith('S2', { kind: 'general' })
        invoke.mockResolvedValue(EMPTY)
    })

    // Conversations (2026-12-11): one card per thread, named, with how many more matched.
    it('shows a thread once, named, with the rest of its matches counted', async () => {
        const reply = { ...hit('S1', 'm9', 'the budget for Q3'), threadRootId: 'r1' }
        invoke.mockResolvedValue({ ...EMPTY, threads: [
            lone(reply, { threadRootId: 'r1', rootText: 'Planning the offsite\nmore', replyCount: 6, matches: 4 }),
            { spaceId: 'S2', threadRootId: 'r2', title: 'Budget review', titleMatch: true, replyCount: 2, matches: 0, at: '2026-11-06T10:00:00.000Z' },
        ] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        expect(await screen.findByText('+3 more in this thread')).toBeTruthy()
        expect(screen.getByText(/in Planning the offsite/)).toBeTruthy()
        expect(screen.getByText('2 replies', { exact: false })).toBeTruthy()
        fireEvent.click(screen.getByText('Review', { exact: false }))
        expect(onOpen).toHaveBeenCalledWith('S2', { kind: 'thread', rootMessageId: 'r2' })
        invoke.mockResolvedValue(EMPTY)
    })

    it('shows a lone message as itself, with no thread around it', async () => {
        invoke.mockResolvedValue({ ...EMPTY, threads: [lone(hit('S1', 'm1', 'a budget question'))] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        await screen.findByText(/question/)
        expect(screen.queryByText(/ in /)).toBeNull()
        expect(screen.queryByText(/more in this thread/)).toBeNull()
        invoke.mockResolvedValue(EMPTY)
    })

    it('offers the spaces and people a query names, above the hits', () => {
        const input = mount()
        fireEvent.change(input, { target: { value: 'des' } })
        expect(screen.getByText('Go to')).toBeTruthy()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(onOpen).toHaveBeenCalledWith('S2', undefined)
    })

    it('offers the filters as chips on focus, and picking one types it', () => {
        const input = mount()
        expect(screen.getByRole('button', { name: 'from:' })).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: 'has:link' }))
        expect(input.value).toBe('has:link ')
    })

    it('keeps the query that found an opened hit among the recent searches', async () => {
        invoke.mockResolvedValue({ ...EMPTY, threads: [lone(hit('S2', 'm1', 'the budget draft'))] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        fireEvent.click(await screen.findByText(/draft/))
        invoke.mockResolvedValue(EMPTY)
        cleanup()
        mount()
        expect(screen.getByText('Recent searches')).toBeTruthy()
        fireEvent.click(screen.getByText('budget'))
        expect((screen.getByRole('textbox', { name: 'Search' }) as HTMLInputElement).value).toBe('budget')
    })

    it("offers a half-typed from:'s people from the whole org, and completes on Enter", () => {
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget from:ar' } })
        expect(screen.getByText('Arjun Maheswaran')).toBeTruthy()
        expect(screen.queryByText('Harsh Verma')).toBeNull()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(input.value).toBe('budget from:arjun ')
    })

    it('sends filters as typed, and a filter alone is a search', async () => {
        invoke.mockResolvedValueOnce({ ...EMPTY, threads: [lone(hit('S1', 'm1', 'see https://example.com'))] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'from:me has:link ' } })
        await waitFor(() => expect(screen.getByText(/example\.com/)).toBeTruthy())
        expect(invoke).toHaveBeenCalledWith('spaces:searchOrg', { orgId: 'org-1', q: 'from:me has:link', kinds: ['threads', 'assets'], limit: 20 })
    })

    it('leaves a half-typed filter, and in:#, out of the search', () => {
        expect(serverQueryOf('budget has:li')).toBe('budget')
        expect(serverQueryOf('budget in:#design plans')).toBe('budget plans')
        expect(serverQueryOf('budget in:launch')).toBe('budget in:launch')
    })

    it('Show more widens one section to the org cap', async () => {
        invoke.mockResolvedValueOnce({ ...EMPTY, threads: [lone(hit('S1', 'm1', 'budget one'))], truncated: { ...EMPTY.truncated, threads: true } })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        fireEvent.click(await screen.findByText('Show more messages'))
        await waitFor(() =>
            expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', q: 'budget', kinds: ['threads'], limit: 50 }]),
        )
    })

    it('⌘K opens it while Spaces is on screen, and leaves it to the palette otherwise', () => {
        render(<SpacesSearchBar org={org} spaceId="S1" active={false} onOpen={onOpen} />)
        fireEvent.keyDown(window, { key: 'k', metaKey: true })
        expect(screen.queryByRole('textbox', { name: 'Search' })).toBeNull()
        cleanup()
        render(<SpacesSearchBar org={org} spaceId="S1" active onOpen={onOpen} />)
        expect(screen.queryByRole('textbox', { name: 'Search' })).toBeNull()
        fireEvent.keyDown(window, { key: 'k', metaKey: true })
        expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search' }))
    })

    // The web keeps search in the sidebar (2026-12-11, "search" in rowboat): the row opens the
    // field and its results in a dialog over the page, and leaving the field closes it.
    it('opens into a dialog, and closes when the field loses focus', () => {
        const input = mount()
        expect(screen.getByRole('dialog', { name: 'Search' })).toContainElement(input)
        expect(document.activeElement).toBe(input)
        fireEvent.blur(input)
        expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull()
    })

    it('SearchRow opens the search it is given', () => {
        const open = vi.fn()
        render(<SearchRow onOpen={open} />)
        fireEvent.click(screen.getByRole('button', { name: 'Search' }))
        expect(open).toHaveBeenCalled()
    })
})
