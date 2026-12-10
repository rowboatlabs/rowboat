import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => roster }))
vi.mock('@/hooks/use-spaces', () => ({ refreshSpacesOrgs: vi.fn(async () => {}) }))
vi.mock('@/hooks/use-space-chat', () => ({ STREAM_READ_KEY: 'stream' }))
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

const EMPTY: spaces.SearchResults = { messages: [], topics: [], assets: [], truncated: { messages: false, topics: false, assets: false } }
const hit = (spaceId: string, id: string, snippet: string): spaces.MessageSearchHit => ({
    spaceId,
    messageId: id,
    threadRootId: id,
    author: { memberId: 'harsh', actingMode: 'direct' },
    snippet,
    postedAt: '2026-11-06T10:00:00.000Z',
    offset: 1,
})
const invoke = vi.fn(async (_channel: string, _args: Record<string, unknown>): Promise<spaces.SearchResults> => EMPTY)

import { serverQueryOf, SpacesSearchBar } from './spaces-search-bar'

beforeEach(() => {
    invoke.mockClear()
    // jsdom has no layout: the selected row scrolls itself into view.
    Element.prototype.scrollIntoView = () => {}
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})
afterEach(cleanup)

const onOpen = vi.fn()
const mount = (props: { spaceId?: string; active?: boolean } = {}) => {
    onOpen.mockClear()
    render(<SpacesSearchBar org={org} spaceId={'spaceId' in props ? props.spaceId : 'S1'} active={props.active ?? true} onOpen={onOpen} />)
    const input = screen.getByRole('textbox', { name: 'Search' })
    fireEvent.focus(input)
    return input as HTMLInputElement
}
const lastAsk = () => invoke.mock.calls.at(-1)

describe('SpacesSearchBar', () => {
    it('searches the org by default, and Tab switches to the space on screen', async () => {
        const input = mount()
        expect(input).toHaveAttribute('placeholder', 'Search Acme')
        expect(screen.getByRole('button', { name: 'All of Acme' })).toHaveAttribute('aria-pressed', 'true')
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', q: 'budget', limit: 5 }]))

        fireEvent.keyDown(input, { key: 'Tab' })
        expect(screen.getByRole('button', { name: '#general' })).toHaveAttribute('aria-pressed', 'true')
        expect(input).toHaveAttribute('placeholder', 'Search #general')
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', spaceId: 'S1', q: 'budget', limit: 5 }]))
    })

    it('offers only the org when no space is open', () => {
        mount({ spaceId: undefined })
        expect(screen.getByRole('group', { name: 'Search in' }).textContent).toBe('All of Acme')
    })

    it('in:# picks a space to search, and Backspace on an empty bar widens again', async () => {
        const input = mount()
        fireEvent.change(input, { target: { value: 'in:#des' } })
        expect(screen.getByText('#design')).toBeTruthy()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(input.value).toBe('')
        expect(input).toHaveAttribute('placeholder', 'Search #design')
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', spaceId: 'S2', q: 'budget', limit: 5 }]))
        fireEvent.change(input, { target: { value: '' } })
        fireEvent.keyDown(input, { key: 'Backspace' })
        expect(input).toHaveAttribute('placeholder', 'Search Acme')
    })

    it('labels hits with their space and opens them there', async () => {
        invoke.mockResolvedValue({ ...EMPTY, messages: [hit('S2', 'm1', 'the budget draft')] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        await waitFor(() => expect(screen.getByText('#design')).toBeTruthy())
        fireEvent.click(screen.getByText(/draft/))
        expect(onOpen).toHaveBeenCalledWith('S2', { kind: 'general' })
        invoke.mockResolvedValue(EMPTY)
    })

    it('offers the spaces and people a query names, above the hits', () => {
        const input = mount()
        fireEvent.change(input, { target: { value: 'des' } })
        expect(screen.getByText('Go to')).toBeTruthy()
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(onOpen).toHaveBeenCalledWith('S2', undefined)
    })

    it('lists the filters on focus, and picking one types it', () => {
        const input = mount()
        expect(screen.getByText('Messages from a person')).toBeTruthy()
        fireEvent.click(screen.getByText('Messages with a link'))
        expect(input.value).toBe('has:link ')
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
        invoke.mockResolvedValueOnce({ ...EMPTY, messages: [hit('S1', 'm1', 'see https://example.com')] })
        const input = mount()
        fireEvent.change(input, { target: { value: 'from:me has:link ' } })
        await waitFor(() => expect(screen.getByText(/example\.com/)).toBeTruthy())
        expect(invoke).toHaveBeenCalledWith('spaces:searchOrg', { orgId: 'org-1', q: 'from:me has:link', limit: 20 })
    })

    it('leaves a half-typed filter, and in:#, out of the search', () => {
        expect(serverQueryOf('budget has:li')).toBe('budget')
        expect(serverQueryOf('budget in:#design plans')).toBe('budget plans')
        expect(serverQueryOf('budget in:launch')).toBe('budget in:launch')
    })

    it('Show more widens one section to the org cap', async () => {
        invoke.mockResolvedValueOnce({ ...EMPTY, messages: [hit('S1', 'm1', 'budget one')], truncated: { ...EMPTY.truncated, messages: true } })
        const input = mount()
        fireEvent.change(input, { target: { value: 'budget' } })
        fireEvent.click(await screen.findByText('Show more messages'))
        await waitFor(() =>
            expect(lastAsk()).toEqual(['spaces:searchOrg', { orgId: 'org-1', q: 'budget', kinds: ['messages'], limit: 50 }]),
        )
    })

    it('⌘K opens it while Spaces is on screen, and leaves it to the palette otherwise', () => {
        const input = mount({ active: false })
        input.blur()
        fireEvent.keyDown(window, { key: 'k', metaKey: true })
        expect(document.activeElement).not.toBe(input)
        cleanup()
        const live = mount({ active: true })
        live.blur()
        fireEvent.keyDown(window, { key: 'k', metaKey: true })
        expect(document.activeElement).toBe(live)
    })
})
