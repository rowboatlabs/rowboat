import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The feed store folds live events in place (2026-12-08): a reply stream in
// a topic moves the rail with no fetch at all, a file change fetches only the
// history, and an event that lands mid-fetch fetches the topics once more.

type Listener = (event: unknown) => void
const feed = vi.hoisted(() => ({ listeners: new Set<Listener>() }))
vi.mock('@/lib/spaces-feed', () => ({
    subscribeSpacesFeed: (listener: Listener) => {
        feed.listeners.add(listener)
        return () => feed.listeners.delete(listener)
    },
}))
vi.mock('@/lib/spaces-read-state', () => ({
    loadUnread: async () => {},
    dropSpaceReadState: vi.fn(),
    getSpaceReadState: () => undefined,
}))

const emit = (event: unknown) => {
    for (const l of feed.listeners) l(event)
}
const by = { memberId: 'm1', actingMode: 'direct' }
const root = (id: string, offset: number, postedAt: string) => ({
    id, spaceId: 's1', offset, postedAt, body: 'x', author: by, replyCount: 0, replyAuthors: [], reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false,
})
const topic = (id: string, r: ReturnType<typeof root>) => ({
    id, spaceId: 's1', rootMessageId: r.id, title: id, createdBy: by, createdAt: r.postedAt, archived: false, rootMessage: r, lastActivityAt: r.postedAt,
})
const topics = [topic('t2', root('r2', 2, '2026-12-02T00:00:00.000Z')), topic('t1', root('r1', 1, '2026-12-01T00:00:00.000Z'))]
const orgs = [{ id: 'org', name: 'Org', memberId: 'me', baseUrl: 'http://x', address: 'x' }]

const invoke = vi.fn()
const calls = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).length
let topicsGate: Promise<void> | null = null

beforeEach(() => {
    vi.useFakeTimers()
    vi.resetModules()
    feed.listeners.clear()
    topicsGate = null
    invoke.mockReset()
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'spaces:listOrgs') return { orgs }
        if (channel === 'spaces:listOrgMembers') return { members: [] }
        if (channel === 'spaces:listSpaces') return { spaces: [] }
        if (channel === 'spaces:listTopics') { if (topicsGate) await topicsGate; return { topics } }
        if (channel === 'spaces:assetHistory') return { changeSets: [] }
        if (channel === 'spaces:subscribeSpace' || channel === 'spaces:unsubscribeSpace') return null
        throw new Error(`unexpected ${channel}`)
    })
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})
afterEach(() => {
    vi.useRealTimers()
})

async function boot() {
    const mod = await import('./use-spaces')
    await mod.refreshSpacesOrgs() // wires the bus
    mod.acquireSpaceLive('org', 's1')
    await mod.refreshSpaceFeed('org', 's1')
    invoke.mockClear()
    return mod
}

const reply = (offset: number, rootId = 'r1') => ({
    orgId: 'org',
    frame: { kind: 'event', spaceId: 's1', offset, at: '2026-12-03T00:00:00.000Z', event: { type: 'message', message: { ...root(`re${offset}`, offset, `2026-12-03T00:00:0${offset % 10}.000Z`), threadRoot: rootId } } },
})

describe('feed store, live', () => {
    it('a reply stream moves the rail without fetching', async () => {
        const mod = await boot()
        for (let offset = 10; offset < 15; offset++) emit(reply(offset))
        await vi.advanceTimersByTimeAsync(1_000)
        expect(calls('spaces:listTopics')).toBe(0)
        expect(calls('spaces:assetHistory')).toBe(0)
        const rail = mod.getSpaceFeed('org', 's1').topics
        expect(rail.map((t) => t.id)).toEqual(['t1', 't2'])
        expect(rail[0]!.rootMessage!.replyCount).toBe(5)
    })

    it('a file change fetches only the history', async () => {
        await boot()
        emit({ orgId: 'org', frame: { kind: 'event', spaceId: 's1', offset: 20, at: '2026-12-03T00:00:00.000Z', event: { type: 'change', changeSet: {} } } })
        await vi.advanceTimersByTimeAsync(400)
        expect(calls('spaces:assetHistory')).toBe(1)
        expect(calls('spaces:listTopics')).toBe(0)
    })

    it('a reply that lands mid-fetch fetches the topics once more', async () => {
        const mod = await boot()
        let open!: () => void
        topicsGate = new Promise((resolve) => { open = resolve })
        const inflight = mod.refreshSpaceFeed('org', 's1')
        emit(reply(30))
        topicsGate = null
        open()
        await inflight
        await vi.advanceTimersByTimeAsync(400)
        expect(calls('spaces:listTopics')).toBe(2)
    })
})
