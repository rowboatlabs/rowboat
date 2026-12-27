import { beforeEach, describe, expect, it, vi } from 'vitest'

const feed = vi.hoisted(() => ({ deliver: (() => {}) as (event: unknown) => void }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (fn: (event: unknown) => void) => { feed.deliver = fn; return () => {} } }))

import { NO_BADGE, forgetOrg, loadUnread, spaceBadge } from '@/lib/spaces-read-state'
import { isMarkReadKey, markSpaceRead, spaceHasUnread } from './spaces-mark-read'

// 2026-12-27, plans/mark-space-as-read.md. The same snapshot shape as
// spaces-read-state.test.ts: a space with unread roots and two followed
// threads behind, a DM all unread, and one caught up.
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
        { spaceId: 'quiet', head: 5, readOffset: 5, unreadRoots: 0, unreadMentions: 0, threads: [] },
    ],
}

beforeEach(async () => {
    forgetOrg('org')
    vi.stubGlobal('ipc', { invoke: vi.fn().mockResolvedValue(snapshot) })
    await loadUnread('org', 'me')
})

describe('markSpaceRead', () => {
    it('reads the stream and every followed thread, and the space badge clears', () => {
        expect(spaceBadge('org', 'road', false)).toEqual({ unread: 23, forYou: 2 })
        expect(markSpaceRead('org', 'road')).toBe(true)
        expect(spaceBadge('org', 'road', false)).toBe(NO_BADGE)
        expect(spaceHasUnread('org', 'road')).toBe(false)
    })

    it('reads a DM the same way', () => {
        expect(markSpaceRead('org', 'dm-harsh')).toBe(true)
        expect(spaceBadge('org', 'dm-harsh', true)).toBe(NO_BADGE)
    })

    it('does nothing, and says so, when the space is already read', () => {
        expect(spaceHasUnread('org', 'quiet')).toBe(false)
        expect(markSpaceRead('org', 'quiet')).toBe(false)
        expect(markSpaceRead('org', 'road')).toBe(true)
        expect(markSpaceRead('org', 'road')).toBe(false)
    })

    it('reads past head to the newest loaded message when the caller has one', () => {
        expect(markSpaceRead('org', 'quiet', 9)).toBe(true)
        expect(markSpaceRead('org', 'quiet', 9)).toBe(false)
    })
})

describe('isMarkReadKey', () => {
    const key = (init: Partial<KeyboardEvent>, target: Element = document.body) =>
        ({ key: 'Escape', shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, target, ...init })

    it('is Shift+Esc, and only that', () => {
        expect(isMarkReadKey(key({}))).toBe(true)
        expect(isMarkReadKey(key({ shiftKey: false }))).toBe(false)
        expect(isMarkReadKey(key({ metaKey: true }))).toBe(false)
        expect(isMarkReadKey(key({ key: 'Enter' }))).toBe(false)
        expect(isMarkReadKey(key({ defaultPrevented: true }))).toBe(false)
    })

    it('leaves the key to an open dialog or menu', () => {
        for (const role of ['dialog', 'menu', 'listbox']) {
            const host = document.createElement('div')
            host.setAttribute('role', role)
            host.appendChild(document.createElement('span'))
            expect(isMarkReadKey(key({}, host.firstElementChild!))).toBe(false)
        }
    })
})
