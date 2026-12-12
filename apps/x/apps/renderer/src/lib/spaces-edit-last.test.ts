import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { lastEditableOwn, requestEdit, resetEditRequests, useEditRequest } from './spaces-edit-last'

// ↑ in an empty composer edits your last message (2026-12-11, spaces-ux plans/up-arrow-to-edit.md).

afterEach(resetEditRequests)

const msg = (id: string, over: Partial<spaces.Message> & { pending?: boolean; failed?: boolean } = {}): spaces.Message => ({
    id, spaceId: 'S', body: id, author: { memberId: 'me', actingMode: 'direct' }, postedAt: '2026-12-11T10:00:00Z', ...over,
}) as spaces.Message

describe('lastEditableOwn', () => {
    it('is your newest message', () => {
        expect(lastEditableOwn([msg('a'), msg('b'), msg('c', { author: { memberId: 'sam', actingMode: 'direct' } })], 'me')?.id).toBe('b')
    })

    it.each([
        ['deleted', { deletedAt: '2026-12-11T11:00:00Z' }],
        ['still sending', { pending: true }],
        ['failed', { failed: true }],
        ['a poll', { poll: {} as spaces.Poll }],
        ['a task card', { task: {} as spaces.Task }],
        ['an event card', { calendarEntry: {} as spaces.CalendarEntry }],
        ['imported from Slack', { author: { memberId: 'me', actingMode: 'direct', slack: { name: 'Me on Slack' } } as spaces.Message['author'] }],
    ])('skips a message that is %s', (_, over) => {
        expect(lastEditableOwn([msg('older'), msg('newest', over)], 'me')?.id).toBe('older')
    })

    it('is nothing with no message of yours, or no self', () => {
        expect(lastEditableOwn([msg('a', { author: { memberId: 'sam', actingMode: 'direct' } })], 'me')).toBeUndefined()
        expect(lastEditableOwn([msg('a')], undefined)).toBeUndefined()
        expect(lastEditableOwn([], 'me')).toBeUndefined()
    })
})

describe('edit requests', () => {
    it('reach only the row with that message in that pane, and each is new', () => {
        const stream = renderHook(() => useEditRequest('stream', 'm1'))
        const thread = renderHook(() => useEditRequest('thread:m1', 'm1'))
        const other = renderHook(() => useEditRequest('thread:m1', 'm2'))
        const done = vi.fn()
        act(() => requestEdit('thread:m1', 'm1', done))
        expect(stream.result.current).toBeNull()
        expect(other.result.current).toBeNull()
        expect(thread.result.current).toMatchObject({ scope: 'thread:m1', messageId: 'm1', done })
        const first = thread.result.current!.nonce
        act(() => requestEdit('thread:m1', 'm1', done))
        expect(thread.result.current!.nonce).toBeGreaterThan(first)
    })

    it('reach no row without a scope', () => {
        const row = renderHook(() => useEditRequest(undefined, 'm1'))
        act(() => requestEdit('stream', 'm1', () => {}))
        expect(row.result.current).toBeNull()
    })
})
