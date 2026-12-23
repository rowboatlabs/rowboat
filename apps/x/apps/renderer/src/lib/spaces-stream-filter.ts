import { useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'

// What a channel's stream shows (2026-12-23, "my sessions" in rowboat, Arjun:
// "a small drop-down on top of channel … I definitely want to see only my
// sessions"). Three choices, no more: Everything, the space's sessions, and
// the sessions that are yours. One choice for every channel on an org, set
// in the top bar and kept on this device (Arjun, same thread: "it just
// applies to all channels … sticky"). Only the main view's messages; the
// rail's thread lists are untouched.

export type StreamFilter = 'all' | 'sessions' | 'mine'

export const STREAM_FILTERS: ReadonlyArray<{ value: StreamFilter; label: string; hint: string }> = [
    { value: 'all', label: 'Everything', hint: 'Every message in the channel' },
    { value: 'sessions', label: 'All sessions', hint: 'Sessions anyone started here' },
    { value: 'mine', label: 'My sessions', hint: 'Sessions you started or are in' },
]

export const parseStreamFilter = (raw: string | null): StreamFilter => (raw === 'sessions' || raw === 'mine' ? raw : 'all')

const PREFIX = 'spaces:stream-filter:'
const filters = new Map<string, StreamFilter>()
const listeners = new Set<() => void>()

export function getStreamFilter(orgId: string): StreamFilter {
    let filter = filters.get(orgId)
    if (filter === undefined) {
        try { filter = parseStreamFilter(window.localStorage.getItem(PREFIX + orgId)) } catch { filter = 'all' }
        filters.set(orgId, filter)
    }
    return filter
}

export function setStreamFilter(orgId: string, next: StreamFilter): void {
    if (next === getStreamFilter(orgId)) return
    filters.set(orgId, next)
    try {
        if (next === 'all') window.localStorage.removeItem(PREFIX + orgId)
        else window.localStorage.setItem(PREFIX + orgId, next)
    } catch { /* Storage unavailable: the choice holds for this visit. */ }
    for (const l of listeners) l()
}

/** The org's filter, live: the top bar's picker and every channel read the same one. */
export function useStreamFilter(orgId: string): StreamFilter {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
        },
        () => getStreamFilter(orgId),
    )
}

/**
 * The messages a filter keeps, in their order. A session is a root marked as
 * one; inline, its replies stay with it. Yours = you started it, or it is
 * among the threads Harbor lists as yours (started or followed).
 */
type Streamed = Pick<spaces.Message, 'id' | 'threadRoot' | 'session' | 'author'>

export function filterStream<M extends Streamed>(
    messages: readonly M[],
    filter: StreamFilter,
    { selfMemberId, myThreadIds, rootOf }: { selfMemberId: string; myThreadIds: ReadonlySet<string>; rootOf: (id: string) => Streamed | undefined },
): M[] {
    if (filter === 'all') return [...messages]
    const keeps = (root: Streamed | undefined): boolean => {
        if (!root?.session) return false
        return filter === 'sessions' || root.author.memberId === selfMemberId || myThreadIds.has(root.id)
    }
    return messages.filter((m) => keeps(m.threadRoot === undefined ? m : rootOf(m.threadRoot)))
}
