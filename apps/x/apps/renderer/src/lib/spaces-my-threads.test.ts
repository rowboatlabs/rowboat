import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { isUnreadThread, useMyThreads } from './spaces-my-threads'

// Your threads (2026-11-05) are Harbor's answer, refetched when a frame
// says a thread may have moved, and left alone for frames that cannot.

let feed: ((event: spaces.SpacesBusEvent) => void) | null = null
vi.mock('@/lib/spaces-feed', () => ({
    subscribeSpacesFeed: (listener: (event: spaces.SpacesBusEvent) => void) => {
        feed = listener
        return () => { feed = null }
    },
}))

const listing = (title: string) => ({ spaceId: 's', spaceName: 'Main', root: { id: title, session: { title } }, status: 'idle' }) as unknown as spaces.ThreadListing
let answer: spaces.ThreadListing[] = []
const invoke = vi.fn(async () => ({ threads: answer }))
beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(() => { vi.useRealTimers(); invoke.mockClear() })

describe('useMyThreads', () => {
    it('loads, then refetches once for a burst of frames that move threads', async () => {
        answer = [listing('one')]
        const { result } = renderHook(() => useMyThreads('org-a'))
        await waitFor(() => expect(result.current.threads.map((t) => t.root.id)).toEqual(['one']))
        expect(invoke).toHaveBeenCalledTimes(1)

        answer = [listing('two'), listing('one')]
        const frame = { kind: 'event', spaceId: 's', offset: 2, at: '', event: { type: 'thread_session', rootMessageId: 'two', session: { title: 'two' }, by: { memberId: 'me', actingMode: 'direct' } } }
        act(() => {
            feed!({ orgId: 'org-a', frame: frame as unknown as spaces.ServerFrame })
            feed!({ orgId: 'org-a', frame: { kind: 'read_mark', spaceId: 's', offset: 2, at: '' } as unknown as spaces.ServerFrame })
            feed!({ orgId: 'org-a', frame: { kind: 'presence', spaceId: 's' } as unknown as spaces.ServerFrame })
        })
        await act(async () => { await vi.advanceTimersByTimeAsync(600) })
        await waitFor(() => expect(result.current.threads.map((t) => t.root.id)).toEqual(['two', 'one']))
        expect(invoke).toHaveBeenCalledTimes(2)
    })
})

// "Unread only" (2026-12-13, spaces-ux plans/threads-unread-filter.md).
describe('isUnreadThread', () => {
    const t = (status: spaces.ThreadStatus, unreadReplies: number) => ({ spaceId: 'S', status, unreadReplies, root: { id: 'R' } })
    const none = () => undefined
    it('is a thread that needs you, whatever its marks', () => {
        expect(isUnreadThread(t('needs_you', 0), () => ({ unreadReplies: 0, readOffset: 5, lastReplyOffset: 5 }))).toBe(true)
    })
    it('falls back to Harbor\'s count when the app holds no mark', () => {
        expect(isUnreadThread(t('idle', 2), none)).toBe(true)
        expect(isUnreadThread(t('working', 0), none)).toBe(false)
    })
    it('takes the app\'s own mark over Harbor\'s count, in both directions', () => {
        expect(isUnreadThread(t('idle', 2), () => ({ unreadReplies: 0, readOffset: 9, lastReplyOffset: 9 }))).toBe(false)
        expect(isUnreadThread(t('idle', 0), () => ({ unreadReplies: 1, readOffset: 8, lastReplyOffset: 9 }))).toBe(true)
        expect(isUnreadThread(t('idle', 0), () => ({ unreadReplies: null, readOffset: 8, lastReplyOffset: 9 }))).toBe(true)
        expect(isUnreadThread(t('idle', 3), () => ({ unreadReplies: null, readOffset: 9, lastReplyOffset: 9 }))).toBe(false)
    })
})
