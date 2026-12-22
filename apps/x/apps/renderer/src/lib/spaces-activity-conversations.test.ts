import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { conversationExcerpt, conversationHeading, conversationSummary, conversationActors, conversationPeople, filingCounts, foldConversations, landingItem, peekLines, withQuietThreads } from './spaces-activity-conversations'

// Activity by conversation (2026-12-17): the org answers in events, the page
// shows the conversations they belong to. These pin the fold, and above all
// what "Needs you" may claim: only what the page can know.

type Item = spaces.SpacesActivityItem
type Listing = spaces.ThreadListing

const T = (minute: number) => `2026-12-17T07:${String(minute).padStart(2, '0')}:00.000Z`
let offset = 100

function item(over: {
    id: string
    kind?: Item['kind']
    space?: string
    direct?: boolean
    root?: string
    author?: string
    mode?: spaces.Message['author']['actingMode']
    body?: string
    at?: string
    unread?: boolean
    emoji?: string
    actors?: string[]
}): Item {
    const kind = over.kind ?? 'reply'
    const author = over.author ?? 'gagan'
    const at = over.at ?? T(0)
    const message = {
        id: over.id, spaceId: over.space ?? 'road', author: { memberId: author, actingMode: over.mode ?? 'direct' }, body: over.body ?? 'hello',
        postedAt: at, offset: offset++, replyCount: 0, reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false,
        ...(over.root ? { threadRoot: over.root } : {}),
    } as unknown as spaces.Message
    return {
        id: kind === 'reaction' ? `r:${over.id}:${over.emoji ?? '👍'}` : `m:${over.id}`,
        kind,
        spaceId: over.space ?? 'road',
        spaceKind: over.direct ? 'direct' : 'shared',
        spaceName: over.direct ? 'Direct message' : 'rowboat',
        ...(over.root ? { threadRootId: over.root } : {}),
        message,
        actors: (over.actors ?? [author]).map((memberId) => ({ memberId, actingMode: over.mode ?? 'direct' })),
        ...(kind === 'reaction' ? { emoji: over.emoji ?? '👍' } : {}),
        at,
        unread: over.unread ?? false,
    } as Item
}

function listing(over: { root: string; space?: string; direct?: boolean; title?: string; body?: string; status?: Listing['status']; lastReplyAt?: string; replyCount?: number; session?: string }): Listing {
    return {
        spaceId: over.space ?? 'road',
        spaceName: over.direct ? 'Direct message' : 'rowboat',
        spaceKind: over.direct ? 'direct' : 'shared',
        root: {
            id: over.root, spaceId: over.space ?? 'road', author: { memberId: 'ramnique', actingMode: 'direct' }, body: over.body ?? 'the root', postedAt: T(0), offset: 1,
            replyCount: over.replyCount ?? 0, reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false,
            ...(over.lastReplyAt ? { lastReplyAt: over.lastReplyAt } : {}),
            ...(over.session ? { session: { title: over.session } } : {}),
        },
        ...(over.title ? { topic: { id: 't1', title: over.title, archived: false } } : {}),
        status: over.status ?? 'idle',
        unreadReplies: 0,
        unreadMentions: 0,
        lastActivityAt: over.lastReplyAt ?? T(0),
    } as unknown as Listing
}

const isAgent = (id: string) => id === 'claude'
const names = new Map([['gagan', 'Gagan'], ['arjun', 'Arjun'], ['claude', 'Claude Code'], ['ramnique', 'Ramnique']])
const spaceNames = new Map([['road', 'rowboat'], ['dm-arjun', 'Arjun']])

describe('foldConversations', () => {
    it('makes one conversation of a thread’s replies and reactions, newest conversation first', () => {
        const out = foldConversations([
            item({ id: '5', root: 'r1', author: 'claude', at: T(5), unread: true }),
            item({ id: '4', root: 'r1', author: 'gagan', at: T(4), unread: true }),
            item({ id: '9', root: 'r2', author: 'arjun', at: T(3) }),
            item({ id: '2', kind: 'reaction', root: 'r1', author: 'ramnique', actors: ['arjun'], at: T(2) }),
        ])
        expect(out.map((c) => c.key)).toEqual(['road/r1', 'road/r2'])
        expect(out[0]).toMatchObject({ kind: 'thread', rootMessageId: 'r1', unread: true, unreadMessages: 2, at: T(5) })
        expect(out[0]!.messages.map((i) => i.message.id)).toEqual(['5', '4'])
        expect(out[0]!.reactions).toHaveLength(1)
    })

    it('keeps a DM’s stream as one conversation and its threads as their own', () => {
        const out = foldConversations([
            item({ id: '3', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun', at: T(3) }),
            item({ id: '2', kind: 'dm', space: 'dm-arjun', direct: true, root: 'q', author: 'arjun', at: T(2) }),
            item({ id: '1', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun', at: T(1) }),
        ])
        expect(out.map((c) => [c.key, c.kind, c.messages.length])).toEqual([['dm-arjun', 'direct', 2], ['dm-arjun/q', 'thread', 1]])
        expect(out[0]!.rootMessageId).toBeUndefined()
    })

    it('puts a reaction to your DM message with the thread under that message', () => {
        const out = foldConversations([
            item({ id: 'a1', kind: 'dm', space: 'dm-claude', direct: true, root: 'q', author: 'claude', at: T(2) }),
            item({ id: 'q', kind: 'reaction', space: 'dm-claude', direct: true, author: 'ramnique', actors: ['claude'], emoji: '👀', at: T(1) }),
        ])
        expect(out).toHaveLength(1)
        expect(out[0]).toMatchObject({ key: 'dm-claude/q', kind: 'thread' })
        expect(out[0]!.reactions).toHaveLength(1)
    })

    it('joins a stream message with the thread that grows under it', () => {
        const lone = foldConversations([item({ id: 'm1', kind: 'mention', author: 'arjun' })])
        expect(lone[0]).toMatchObject({ key: 'road/m1', kind: 'message', rootMessageId: 'm1' })
        const grown = foldConversations([
            item({ id: 'm2', root: 'm1', author: 'gagan', at: T(2) }),
            item({ id: 'm1', kind: 'mention', author: 'arjun', at: T(1) }),
        ])
        expect(grown).toHaveLength(1)
        expect(grown[0]).toMatchObject({ key: 'road/m1', kind: 'thread' })
    })
})

describe('filing', () => {
    it('needs you: an unread mention, or a person’s unread DM', () => {
        const out = foldConversations([
            item({ id: '1', kind: 'mention', root: 'r1', author: 'claude', unread: true, at: T(3) }),
            item({ id: '2', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun', unread: true, at: T(2) }),
            item({ id: '3', kind: 'here', author: 'arjun', unread: true, at: T(1) }),
        ], { isAgent })
        expect(out.map((c) => c.filing)).toEqual(['needs_you', 'needs_you', 'fyi'])
    })

    it('an agent’s DM reply is its update, not a question for you', () => {
        const [c] = foldConversations([item({ id: '1', kind: 'dm', space: 'dm-claude', direct: true, root: 'q', author: 'claude', unread: true })], { isAgent })
        expect(c!.filing).toBe('agents')
    })

    it('a mention you have read still needs you in a thread you follow, until you reply', () => {
        const read = item({ id: '1', kind: 'mention', root: 'r1', author: 'arjun', at: T(5) })
        const waiting = foldConversations([read], { listings: [listing({ root: 'r1', lastReplyAt: T(5) })] })
        expect(waiting[0]).toMatchObject({ filing: 'needs_you', replied: false })
        // The thread's newest reply is later than anything of theirs: it is yours.
        const answered = foldConversations([read], { listings: [listing({ root: 'r1', lastReplyAt: T(6) })] })
        expect(answered[0]).toMatchObject({ filing: 'fyi', replied: true })
    })

    it('where it cannot know whether you replied, reading is what clears it', () => {
        // A DM's own stream, a thread that is not one of yours, and a thread you unfollowed.
        const dm = foldConversations([item({ id: '1', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun' })])
        const stranger = foldConversations([item({ id: '2', kind: 'mention', root: 'r9', author: 'arjun' })])
        const unfollowed = foldConversations([item({ id: '3', kind: 'mention', root: 'r1', author: 'arjun', at: T(5) })],
            { listings: [listing({ root: 'r1', lastReplyAt: T(6) })], isUnfollowed: () => true })
        for (const [c] of [dm, stranger, unfollowed]) expect(c).toMatchObject({ filing: 'fyi', replied: false })
    })

    it('agent updates: an agent at work, or an agent with the last word', () => {
        const out = foldConversations([
            item({ id: '1', root: 'r1', author: 'gagan', at: T(3) }),
            item({ id: '2', root: 'r2', author: 'claude', at: T(2) }),
            item({ id: '3', root: 'r3', author: 'arjun', mode: 'agent', at: T(1) }),
            item({ id: '4', root: 'r4', author: 'gagan', at: T(0) }),
        ], { isAgent, listings: [listing({ root: 'r1', status: 'working', lastReplyAt: T(3) })] })
        expect(out.map((c) => [c.filing, c.working])).toEqual([['agents', true], ['agents', false], ['agents', false], ['fyi', false]])
        expect(filingCounts(out)).toEqual({ needs_you: 0, agents: 3, fyi: 1 })
    })

    it('finds the pull request the newest message links to', () => {
        const [c] = foldConversations([
            item({ id: '2', root: 'r1', author: 'claude', body: 'PR: https://github.com/rowboatlabs/rowboat/pull/1714 The dots now count threads.', at: T(2) }),
            item({ id: '1', root: 'r1', author: 'claude', body: 'see https://github.com/rowboatlabs/rowboat/pull/1700', at: T(1) }),
        ])
        expect(c!.pullRequest).toEqual({ number: 1714, url: 'https://github.com/rowboatlabs/rowboat/pull/1714' })
    })
})

describe('a row', () => {
    const thread = foldConversations([
        item({ id: '5', root: 'r1', author: 'claude', body: 'TL;DR: it jumped around.', at: T(5), unread: true }),
        item({ id: '4', root: 'r1', author: 'gagan', body: 'what was done here?', at: T(4), unread: true }),
        item({ id: '3', root: 'r1', author: 'claude', body: 'Done.', at: T(3), unread: true }),
        item({ id: '2', root: 'r1', author: 'claude', body: 'On it.', at: T(2), unread: true }),
        item({ id: '1', root: 'r1', author: 'gagan', body: 'merge these', at: T(1), unread: true }),
        item({ id: '0', root: 'r1', author: 'gagan', body: 'older, read', at: T(0) }),
    ], { isAgent, listings: [listing({ root: 'r1', body: 'Im facing this **flicker** on iOS\n\nmore', replyCount: 39, lastReplyAt: T(5) })] })[0]!

    it('is headed with the thread’s name: its topic, its session title, else its root’s first line', () => {
        expect(conversationHeading(thread, names, spaceNames)).toEqual({ title: 'Im facing this flicker on iOS', where: '#rowboat' })
        const [named] = foldConversations([item({ id: '1', root: 'r1' })], { listings: [listing({ root: 'r1', title: 'Fix: retry queue' })] })
        expect(conversationHeading(named!, names, spaceNames)).toMatchObject({ title: 'Fix: retry queue', kind: 'Discussion' })
        const [session] = foldConversations([item({ id: '1', root: 'r1' })], { listings: [listing({ root: 'r1', session: 'files changed here' })] })
        expect(conversationHeading(session!, names, spaceNames)).toMatchObject({ title: 'files changed here', kind: 'Session' })
    })

    it('is headed with the person in a DM, the space for a lone message, and never a guess', () => {
        const [dm] = foldConversations([item({ id: '1', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun' })])
        expect(conversationHeading(dm!, names, spaceNames)).toEqual({ title: 'Arjun', where: 'Direct message' })
        const [dmThread] = foldConversations([item({ id: '1', kind: 'dm', space: 'dm-arjun', direct: true, root: 'q', author: 'arjun' })])
        expect(conversationHeading(dmThread!, names, spaceNames)).toEqual({ title: 'Thread', where: 'DM · Arjun' })
        const [lone] = foldConversations([item({ id: '1', kind: 'here', author: 'arjun' })])
        expect(conversationHeading(lone!, names, spaceNames)).toEqual({ title: '#rowboat', where: '' })
    })

    it('says how much is new, from whom, and how long the thread is', () => {
        expect(conversationSummary(thread, names)).toEqual([{ strong: '5 new replies', text: 'from Claude Code and Gagan' }, { text: '39 in all' }])
        const [read] = foldConversations([
            item({ id: '2', kind: 'mention', root: 'r1', author: 'arjun', at: T(2) }),
            item({ id: '1', kind: 'reaction', root: 'r1', author: 'ramnique', actors: ['arjun'], at: T(1) }),
        ])
        expect(conversationSummary(read!, names)).toEqual([{ text: 'Arjun mentioned you' }, { text: '👍 Arjun on your message' }])
        const [here] = foldConversations([item({ id: '1', kind: 'here', author: 'arjun' })])
        expect(conversationSummary(here!, names)).toEqual([{ text: 'Arjun notified everyone' }])
        const [dm] = foldConversations([item({ id: '1', kind: 'dm', space: 'dm-arjun', direct: true, author: 'arjun', unread: true })])
        expect(conversationSummary(dm!, names)).toEqual([{ strong: '1 new message', text: '' }])
    })

    it('excerpts the newest message, or your own when all that happened is a reaction', () => {
        expect(conversationExcerpt(thread, names, spaceNames)).toEqual({ who: 'Claude Code', text: 'TL;DR: it jumped around.' })
        const [reacted] = foldConversations([item({ id: '1', kind: 'reaction', author: 'ramnique', actors: ['arjun'], body: 'my **plan**' })])
        expect(conversationExcerpt(reacted!, names, spaceNames)).toEqual({ who: 'You', text: 'my plan' })
    })

    it('opens on the first message you have not read, else the newest', () => {
        expect(landingItem(thread)?.message.id).toBe('1')
        const [read] = foldConversations([item({ id: '2', root: 'r1', at: T(2) }), item({ id: '1', root: 'r1', at: T(1) })])
        expect(landingItem(read!)?.message.id).toBe('2')
    })

    it('read in place: the unread messages oldest first, an agent’s run folded to its last', () => {
        const lines = peekLines(thread, isAgent)
        expect(lines.map((l) => l.kind === 'fold' ? `fold:${l.items.map((i) => i.message.id).join(',')}` : l.item.message.id))
            .toEqual(['1', 'fold:2', '3', '4', '5'])
    })
})

// One list (2026-12-18): the reader's threads that Activity holds nothing on are rows too.
describe('withQuietThreads', () => {
    const held = foldConversations([item({ id: '1', root: 'r1', at: T(5), unread: true })], { listings: [listing({ root: 'r1' })] })

    it('adds each thread Activity has nothing on, once, in order of its last activity', () => {
        const out = withQuietThreads(held, [listing({ root: 'r1' }), listing({ root: 'old', lastReplyAt: T(2) }), listing({ root: 'new', lastReplyAt: T(9) })])
        expect(out.map((c) => c.rootMessageId)).toEqual(['new', 'r1', 'old'])
        expect(out[0]).toMatchObject({ kind: 'thread', messages: [], reactions: [], unread: false, filing: 'fyi' })
        expect(landingItem(out[0]!)).toBeUndefined()
    })

    it('files a quiet thread by where it stands: a waiting agent or an unread mention needs you, plain unread replies do not', () => {
        const waiting = listing({ root: 'a', status: 'needs_you' })
        const unread = { ...listing({ root: 'b', status: 'needs_you', replyCount: 3 }), unreadReplies: 2 }
        const mentioned = { ...unread, root: { ...unread.root, id: 'c' }, unreadMentions: 1 }
        const out = withQuietThreads([], [waiting, unread, mentioned, listing({ root: 'd', status: 'working' })])
        expect(Object.fromEntries(out.map((c) => [c.rootMessageId, c.filing]))).toEqual({ a: 'needs_you', b: 'fyi', c: 'needs_you', d: 'agents' })
        const row = out.find((c) => c.rootMessageId === 'b')!
        expect(row).toMatchObject({ unread: true, unreadMessages: 2 })
        expect(conversationSummary(row, names)).toEqual([{ strong: '2 new replies', text: '' }, { text: '3 in all' }])
        // The reader's own marks run ahead of the listing.
        expect(withQuietThreads([], [unread], () => false)[0]).toMatchObject({ unread: false, unreadMessages: 0 })
    })

    it('draws a quiet thread from its listing: its people, its length, and how it began when it is named for something else', () => {
        const plain = { ...listing({ root: 'p', body: 'how do we ship', replyCount: 1 }) }
        ;(plain.root as { replyAuthors: string[] }).replyAuthors = ['gagan']
        const [row] = withQuietThreads([], [plain])
        expect(conversationPeople(row!)).toEqual(['ramnique', 'gagan'])
        expect(conversationActors(row!).map((a) => a.memberId)).toEqual(['ramnique', 'gagan'])
        expect(conversationSummary(row!, names)).toEqual([{ text: '1 reply' }])
        // Its title is already its first line.
        expect(conversationExcerpt(row!, names, spaceNames)).toBeNull()
        const named = { ...listing({ root: 'n', title: 'Pricing', body: 'what should the page say' }) }
        ;(named.root as { replyAuthors: string[] }).replyAuthors = []
        expect(conversationExcerpt(withQuietThreads([], [named])[0]!, names, spaceNames)).toEqual({ who: 'Ramnique', text: 'what should the page say' })
    })
})
