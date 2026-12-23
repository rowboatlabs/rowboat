import type { spaces } from '@x/shared'

// What a channel's stream shows (2026-12-23, "my sessions" in rowboat, Arjun:
// "a small drop-down on top of channel … I definitely want to see only my
// sessions"). Three choices, no more: Everything, the space's sessions, and
// the sessions that are yours. A view of what is loaded, kept per space on
// this device like the Threads tab's filters.

export type StreamFilter = 'all' | 'sessions' | 'mine'

export const STREAM_FILTERS: ReadonlyArray<{ value: StreamFilter; label: string; hint: string }> = [
    { value: 'all', label: 'Everything', hint: 'Every message in the channel' },
    { value: 'sessions', label: 'All sessions', hint: 'Sessions anyone started here' },
    { value: 'mine', label: 'My sessions', hint: 'Sessions you started or are in' },
]

export const parseStreamFilter = (raw: string | null): StreamFilter => (raw === 'sessions' || raw === 'mine' ? raw : 'all')

export const streamFilterKey = (orgId: string, spaceId: string) => `spaces:stream-filter:${orgId}/${spaceId}`

/**
 * The messages a filter keeps, in their order. A session is a root marked as
 * one; inline, its replies stay with it. Yours = you started it, or it is
 * among the threads Harbor lists as yours (started or followed).
 */
export function filterStream<M extends Pick<spaces.Message, 'id' | 'threadRoot' | 'session' | 'author'>>(
    messages: readonly M[],
    filter: StreamFilter,
    { selfMemberId, myThreadIds, rootOf }: { selfMemberId: string; myThreadIds: ReadonlySet<string>; rootOf: (id: string) => M | undefined },
): M[] {
    if (filter === 'all') return [...messages]
    const keeps = (root: M | undefined): boolean => {
        if (!root?.session) return false
        return filter === 'sessions' || root.author.memberId === selfMemberId || myThreadIds.has(root.id)
    }
    return messages.filter((m) => keeps(m.threadRoot === undefined ? m : rootOf(m.threadRoot)))
}
