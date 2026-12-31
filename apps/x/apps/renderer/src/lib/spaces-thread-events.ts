import type { spaces } from '@x/shared'
import type { SpaceEvent } from '@/lib/spaces-feed-events'

/**
 * What one live event means for an open thread pane (2026-12-08, the
 * "refetches far more than it needs to" thread in rowboat). Before this,
 * every durable event in the space refetched the open thread, related or
 * not. Now: a reply to this thread is appended from the event itself (it
 * carries the whole message: the hot path while an agent streams), anything
 * else that lands on the root or a loaded reply refetches the thread, and
 * the rest is ignored. An event type this build does not know refetches.
 */
export type ThreadEventAction = 'reply' | 'refetch' | null

/** Events that never change a thread's messages, root or topic. */
const UNRELATED = new Set<string>([
    'change', 'membership', 'role_changed', 'agent_access_changed', 'space_renamed', 'space_archived', 'space_unarchived',
    'space_graph_changed', 'space_agent_changed', 'space_visibility_changed', 'space_default_changed', 'space_autonomy_changed', 'space_reports_to_changed', 'space_public_access_changed',
])

export function threadEventAction(event: SpaceEvent, rootMessageId: string, messages: readonly spaces.Message[]): ThreadEventAction {
    const loaded = (id: string) => id === rootMessageId || messages.some((m) => m.id === id)
    const onCard = (pick: (m: spaces.Message) => string | undefined, id: string) => messages.some((m) => pick(m) === id)
    switch (event.type) {
        case 'message': return event.message.threadRoot === rootMessageId ? 'reply' : null
        case 'topic': return event.topic.rootMessageId === rootMessageId ? 'refetch' : null
        case 'topic_removed': return event.removal.rootMessageId === rootMessageId ? 'refetch' : null
        case 'thread_archive':
        case 'thread_session': return event.rootMessageId === rootMessageId ? 'refetch' : null
        case 'reaction': return loaded(event.reaction.messageId) ? 'refetch' : null
        case 'poll_vote': return loaded(event.vote.messageId) ? 'refetch' : null
        case 'poll_ended': return loaded(event.end.messageId) ? 'refetch' : null
        case 'message_edited': return loaded(event.edit.messageId) ? 'refetch' : null
        case 'message_deleted': return loaded(event.deletion.messageId) || event.deletion.threadRoot === rootMessageId ? 'refetch' : null
        case 'approval': return onCard((m) => m.approval?.id, event.approval.id) ? 'refetch' : null
        case 'task': return onCard((m) => m.task?.id, event.task.id) ? 'refetch' : null
        case 'calendar_entry': return onCard((m) => m.calendarEntry?.id, event.entry.id) ? 'refetch' : null
        case 'chart_proposal': return onCard((m) => m.chartProposal?.id, event.proposal.id) ? 'refetch' : null
        default: return UNRELATED.has(event.type) ? null : 'refetch'
    }
}
