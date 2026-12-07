import { beforeEach, describe, expect, it, vi } from 'vitest'

// The badge arithmetic (2026-09-10): a space row collapsed carries its
// stream plus every followed discussion; expanded, the stream alone with each
// discussion carrying its own. "For you" is mentions, or everything in a DM.
// The org's snapshot reports mentions per space WITH the threads folded in;
// the store keeps the roots' share apart so the halves can be shown apart.

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))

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
