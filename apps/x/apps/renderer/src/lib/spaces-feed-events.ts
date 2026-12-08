import type { spaces } from '@x/shared'

/**
 * Folding a space's live events into its feed (topics rail + asset history)
 * in place (2026-12-08, the "refetches far more than it needs to" thread in
 * rowboat). Before this, every event in a space started a 400ms debounce that
 * refetched the whole topic list and the last 60 change-sets, which while an
 * agent streams replies meant both, about twice a second, per open space.
 *
 * What a TopicListing derives from, on Harbor (core/feed.ts listTopics):
 * - the Topic row, which every `topic` / `topic_removed` event carries whole;
 * - `lastActivityAt` = root.lastReplyAt ?? root.postedAt, moved only by a new
 *   reply (a deleted reply keeps lastReplyAt: deleting never reorders);
 * - `rootMessage`, folded with reactions, poll votes, approvals, tasks,
 *   calendar entries and chart proposals.
 * Replies and topic rows are patched here; the rest of what lands on a root
 * is rare next to replies, so it refetches the topics rather than copying
 * every one of Harbor's folds.
 */

/** One live event, as the space's log carries it. */
export type SpaceEvent = Extract<spaces.ServerFrame, { kind: 'event' }>['event']

export type FeedPart = 'topics' | 'history'

export interface FeedEventResult {
    /** The patched list, or null when the event changes nothing in place. */
    topics: spaces.TopicListing[] | null
    /** What still has to come from the server. */
    refetch: FeedPart[]
}

const NOTHING: FeedEventResult = { topics: null, refetch: [] }

/** Harbor's rail order: newest activity first, the event offset breaking a same-millisecond tie, then the id. */
export function sortTopicListings(topics: spaces.TopicListing[]): spaces.TopicListing[] {
    const activityOffset = (l: spaces.TopicListing) => l.rootMessage?.lastReplyOffset ?? l.rootMessage?.offset ?? 0
    return [...topics].sort(
        (a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || activityOffset(b) - activityOffset(a) || b.id.localeCompare(a.id),
    )
}

/** A reply landed in a topic: the same chip denorm Harbor's refreshReplyStats keeps, and the topic's new activity. */
function withReply(listing: spaces.TopicListing, reply: spaces.Message): spaces.TopicListing {
    const root = listing.rootMessage!
    const authors = root.replyAuthors ?? []
    return {
        ...listing,
        lastActivityAt: reply.postedAt,
        rootMessage: {
            ...root,
            replyCount: (root.replyCount ?? 0) + 1,
            lastReplyAt: reply.postedAt,
            lastReplyOffset: reply.offset,
            replyAuthors: authors.includes(reply.author.memberId) ? authors : [...authors, reply.author.memberId],
        },
    }
}

/** The root a card-carrying event redraws, if it is one of the rail's roots. */
function cardRoot(topics: spaces.TopicListing[], event: SpaceEvent): boolean {
    switch (event.type) {
        case 'approval': return topics.some((t) => t.rootMessage?.approval?.id === event.approval.id)
        case 'task': return topics.some((t) => t.rootMessage?.task?.id === event.task.id)
        case 'calendar_entry': return topics.some((t) => t.rootMessage?.calendarEntry?.id === event.entry.id)
        case 'chart_proposal': return topics.some((t) => t.rootMessage?.chartProposal?.id === event.proposal.id)
        default: return false
    }
}

/** The message ids an event touches on a root, for the events that name one. */
function touchedRoots(event: SpaceEvent): string[] {
    switch (event.type) {
        case 'reaction': return [event.reaction.messageId]
        case 'poll_vote': return [event.vote.messageId]
        case 'poll_ended': return [event.end.messageId]
        case 'message_edited': return [event.edit.messageId]
        // A deleted reply changes its root's replyCount and replyAuthors (not lastReplyAt).
        case 'message_deleted': return [event.deletion.messageId, ...(event.deletion.threadRoot ? [event.deletion.threadRoot] : [])]
        case 'thread_archive':
        case 'thread_session': return [event.rootMessageId]
        default: return []
    }
}

export function applyFeedEvent(topics: spaces.TopicListing[], event: SpaceEvent): FeedEventResult {
    if (event.type === 'change') return { topics: null, refetch: ['history'] }

    if (event.type === 'message') {
        const reply = event.message
        if (reply.threadRoot === undefined) return NOTHING
        const at = topics.findIndex((t) => t.rootMessageId === reply.threadRoot)
        if (at < 0) return NOTHING // a plain thread: not on the rail
        const listing = topics[at]!
        if (!listing.rootMessage) return { topics: null, refetch: ['topics'] }
        // A replayed frame (resubscribe from an older head) is already counted.
        if ((listing.rootMessage.lastReplyOffset ?? 0) >= reply.offset) return NOTHING
        const next = [...topics]
        next[at] = withReply(listing, reply)
        return { topics: sortTopicListings(next), refetch: [] }
    }

    if (event.type === 'topic') {
        const at = topics.findIndex((t) => t.id === event.topic.id)
        // A new row needs its root message, which the event does not carry.
        if (at < 0) return { topics: null, refetch: ['topics'] }
        const current = topics[at]!
        const next = [...topics]
        // The whole row, not a merge: a detached document is an absent field.
        next[at] = { ...event.topic, rootMessage: current.rootMessage, lastActivityAt: current.lastActivityAt }
        return { topics: next, refetch: [] }
    }

    if (event.type === 'topic_removed') {
        const next = topics.filter((t) => t.id !== event.removal.topicId)
        return next.length === topics.length ? NOTHING : { topics: next, refetch: [] }
    }

    const roots = touchedRoots(event)
    if (roots.some((id) => topics.some((t) => t.rootMessageId === id)) || cardRoot(topics, event)) {
        return { topics: null, refetch: ['topics'] }
    }
    return NOTHING
}
