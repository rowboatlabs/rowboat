import { beforeEach, describe, expect, it, vi } from 'vitest'

// The badge arithmetic (2026-09-10): a space row collapsed carries its
// stream plus every followed discussion; expanded, the stream alone with each
// discussion carrying its own. "For you" is mentions, or everything in a DM.
// The org's snapshot reports mentions per space WITH the threads folded in;
// the store keeps the roots' share apart so the halves can be shown apart.

const feed = vi.hoisted(() => ({ deliver: (_event: unknown) => {} }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (fn: (event: unknown) => void) => { feed.deliver = fn; return () => {} } }))

import { huddleWarmBody } from '@/lib/huddle-ask'
import { NO_BADGE, forgetOrg, getThreadFollowState, getUnfollowedThreads, loadUnread, markStreamRead, markThreadRead, noteThreadFollowState, spaceBadge, streamBadge, threadBadge } from '@/lib/spaces-read-state'

const snapshot = {
    spaces: [
        {
            spaceId: 'road', head: 30, readOffset: 10, unreadRoots: 6, unreadMentions: 2,
            threads: [
                { rootMessageId: 'pricing', readOffset: 12, lastReplyOffset: 29, unreadReplies: 9, unreadMentions: 1 },
                { rootMessageId: 'onboarding', readOffset: 20, lastReplyOffset: 28, unreadReplies: 8, unreadMentions: 0 },
            ],
        },
        { spaceId: 'dm-harsh', head: 12, readOffset: 0, unreadRoots: 12, unreadMentions: 0, threads: [] },
    ],
}
const withUnfollowed = { spaces: [{ ...snapshot.spaces[0]!, unfollowed: ['bot-thread'] }, snapshot.spaces[1]!] }

beforeEach(async () => {
    forgetOrg('org')
    vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue(snapshot) })
    await loadUnread('org', 'me')
})

describe('badges', () => {
    it('the stream, each followed discussion, and the collapsed sum', () => {
        expect(streamBadge('org', 'road', false)).toEqual({ unread: 6, forYou: 1 }) // 2 in the space, 1 of them in pricing
        expect(threadBadge('org', 'road', 'pricing', false)).toEqual({ unread: 9, forYou: 1 })
        expect(threadBadge('org', 'road', 'onboarding', false)).toEqual({ unread: 8, forYou: 0 })
        expect(threadBadge('org', 'road', 'launch-checklist', false)).toBe(NO_BADGE) // not followed: silent
        expect(spaceBadge('org', 'road', false)).toEqual({ unread: 23, forYou: 2 })
    })

    it('a DM is all for you', () => {
        expect(streamBadge('org', 'dm-harsh', true)).toEqual({ unread: 12, forYou: 12 })
        expect(spaceBadge('org', 'dm-harsh', true)).toEqual({ unread: 12, forYou: 12 })
    })

    it('reading a discussion takes its share out of the sum; reading the stream leaves the discussions', () => {
        markThreadRead('org', 'road', 'pricing', 29, { sync: false })
        expect(threadBadge('org', 'road', 'pricing', false)).toBe(NO_BADGE)
        expect(spaceBadge('org', 'road', false)).toEqual({ unread: 14, forYou: 1 })
        markStreamRead('org', 'road', 30, { sync: false })
        expect(streamBadge('org', 'road', false)).toBe(NO_BADGE)
        expect(spaceBadge('org', 'road', false)).toEqual({ unread: 8, forYou: 0 })
        markThreadRead('org', 'road', 'onboarding', 28, { sync: false })
        expect(spaceBadge('org', 'road', false)).toBe(NO_BADGE)
    })

    it('reading a discussion we do not follow sends the mark and badges nothing (2026-09-11)', async () => {
        vi.useFakeTimers()
        const invoke = vi.fn().mockResolvedValue({ readOffset: 27 })
        vi.stubGlobal('ipc', { invoke })
        markThreadRead('org', 'road', 'launch-checklist', 27)
        expect(threadBadge('org', 'road', 'launch-checklist', false)).toBe(NO_BADGE)
        expect(spaceBadge('org', 'road', false)).toEqual({ unread: 23, forYou: 2 })
        await vi.advanceTimersByTimeAsync(2_000)
        expect(invoke).toHaveBeenCalledWith('spaces:markRead', { orgId: 'org', spaceId: 'road', threadRootId: 'launch-checklist', offset: 27 })
        // A lower offset later is a no-op: nothing more goes to the org.
        markThreadRead('org', 'road', 'launch-checklist', 20)
        await vi.advanceTimersByTimeAsync(2_000)
        expect(invoke).toHaveBeenCalledTimes(1)
        vi.useRealTimers()
    })

    it('an unknown space has no badge', () => {
        expect(spaceBadge('org', 'nowhere', false)).toBe(NO_BADGE)
        expect(streamBadge('other-org', 'road', false)).toBe(NO_BADGE)
    })
})

describe('follow and notify (2026-12-07)', () => {
    beforeEach(async () => {
        forgetOrg('org')
        vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue(withUnfollowed) })
        await loadUnread('org', 'me')
    })

    it('reads the unfollowed threads from the snapshot; the rest are followed, belled when the org says so', () => {
        expect([...getUnfollowedThreads('org', 'road')]).toEqual(['bot-thread'])
        expect(getThreadFollowState('org', 'road', 'bot-thread')).toBe('unfollowed')
        expect(getThreadFollowState('org', 'road', 'pricing')).toBe('notify')
        expect(getThreadFollowState('org', 'road', 'never-touched')).toBe('followed')
    })

    it('one change moves the follow and the bell together, and replaces the set', () => {
        const before = getUnfollowedThreads('org', 'road')
        noteThreadFollowState('org', 'road', 'pricing', 'unfollowed', 12)
        expect(getThreadFollowState('org', 'road', 'pricing')).toBe('unfollowed')
        expect(threadBadge('org', 'road', 'pricing', false)).toBe(NO_BADGE)
        expect(getUnfollowedThreads('org', 'road')).not.toBe(before)
        noteThreadFollowState('org', 'road', 'bot-thread', 'notify', null)
        expect(getThreadFollowState('org', 'road', 'bot-thread')).toBe('notify')
    })
})

// A huddle starting wakes the agent, and its "Ready." is nothing to tell anyone about (2026-12-20).
describe('an agent’s "Ready." to a huddle starting', () => {
    const reply = (root: string, offset: number, body: string) => feed.deliver({ orgId: 'org', frame: { kind: 'event', spaceId: 'dm-mimi', offset, event: { type: 'message', message: { id: `r${offset}`, threadRoot: root, offset, body, author: { memberId: 'mimi', actingMode: 'direct' }, mentions: [], mentionsHere: false } } } })
    const invoke = vi.fn()
    beforeEach(() => {
        vi.useRealTimers()
        invoke.mockReset()
        invoke.mockImplementation(async (channel: string, args: { rootMessageId?: string }) => {
            if (channel === 'spaces:listThread') return { root: { body: args.rootMessageId === 'huddle' ? huddleWarmBody({ id: 'mimi', name: 'mimi' }) : 'Tell me when the build is up.' } }
            return channel === 'spaces:getUnread' ? snapshot : { readOffset: 0 }
        })
        vi.stubGlobal('ipc', { invoke })
        noteThreadFollowState('org', 'dm-mimi', 'ask', 'notify', 1)
    })

    it('is read as it lands, for every device, and an answer after it still counts', async () => {
        reply('huddle', 5, 'Ready.')
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:markRead', { orgId: 'org', spaceId: 'dm-mimi', threadRootId: 'huddle', offset: 5 }))
        expect(spaceBadge('org', 'dm-mimi', true)).toBe(NO_BADGE)
        reply('huddle', 8, 'It is in pane.tsx.')
        expect(spaceBadge('org', 'dm-mimi', true)).toEqual({ unread: 1, forYou: 1 })
    })

    it('counts as ever in any other thread', async () => {
        reply('ask', 6, 'Ready.')
        await vi.waitFor(() => expect(spaceBadge('org', 'dm-mimi', true)).toEqual({ unread: 1, forYou: 1 }))
        expect(invoke).not.toHaveBeenCalledWith('spaces:markRead', expect.anything())
    })
})

// Your agent's report in Home is authored as you, and is still yours to read (2026-12-24,
// harbor spec §8 Your Rowboat on the server). The org counts it; the fold asks the org.
describe('a message my agent starts', () => {
    const root = (offset: number, actingMode: 'direct' | 'agent') => feed.deliver({ orgId: 'org', frame: { kind: 'event', spaceId: 'home', offset, event: { type: 'message', message: { id: `m${offset}`, offset, body: 'One thing waits on you.', author: { memberId: 'me', actingMode }, mentions: [], mentionsHere: false } } } })
    const withReport = { spaces: [...snapshot.spaces, { spaceId: 'home', head: 4, readOffset: 3, unreadRoots: 1, unreadMentions: 0, threads: [] }] }

    it('asks the org for the count, which shows it unread; what I type myself does not', async () => {
        const invoke = vi.fn().mockResolvedValue(withReport)
        vi.stubGlobal('ipc', { invoke })
        root(3, 'direct')
        await new Promise((r) => setTimeout(r, 1_700))
        expect(invoke).not.toHaveBeenCalledWith('spaces:getUnread', expect.anything())
        expect(spaceBadge('org', 'home', true)).toBe(NO_BADGE)
        root(4, 'agent')
        await vi.waitFor(() => expect(spaceBadge('org', 'home', true)).toEqual({ unread: 1, forYou: 1 }), { timeout: 4_000 })
        expect(invoke).toHaveBeenCalledWith('spaces:getUnread', { orgId: 'org' })
    })
})
