import { z } from 'zod';
import { SlackSource } from './slack.js';
import { ChangeSet } from './changeset.js';
import { Attribution, CalendarEntry, ChartProposal, Member, Membership, Message, MessageDeletion, MessageEdit, PollEnd, PollVote, Reaction, SessionMark, Space, SpaceKind, Task, Topic, TopicRemoval } from './core.js';
import { AssetId, MemberId, MessageId, SpaceId, StreamOffset } from './ids.js';
import { Approval } from './approval.js';
import { Invocation, InvocationActivity, InvocationId } from './invocation.js';
import { LinkPreview } from './link-preview.js';

// Decision 2 (CONTRACT.md): one WebSocket per org, per-space subscriptions,
// offset-based catch-up. Subscribing with `afterOffset` replays durable events
// after that offset, then goes live — the same resume pattern as the app's
// turn-event spine. Presence is ephemeral and carries no offset.

/** Someone joined, left, or was removed from the space. */
export const MembershipEvent = z.object({
  type: z.literal('membership'),
  membership: Membership,
  action: z.enum(['joined', 'left', 'removed']),
  /**
   * Who acted on someone else's membership (2026-09-29): on `joined`, the
   * member who added them (addMembers). Absent when the member acted
   * themselves — an accepted invite, a self-join, leaving. A field rather
   * than an `added` action, so older clients still parse the frame.
   */
  by: Attribution.optional(),
});
export type MembershipEvent = z.infer<typeof MembershipEvent>;

/**
 * A log event the stream shows as a line between its messages (listStream
 * `events`, 2026-09-29): membership only in v1, the Matrix model — the fact
 * stays in the log and the client draws it, never a system message. Carries
 * its offset so a client merges it with the messages in log order.
 */
export const StreamEvent = z.object({
  offset: StreamOffset,
  at: z.iso.datetime(),
  event: z.discriminatedUnion('type', [MembershipEvent]),
});
export type StreamEvent = z.infer<typeof StreamEvent>;

/** Durable, offsetted facts. The feed's activity strand renders these (spec §7). */
export const SpaceEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('change'), changeSet: ChangeSet }),
  z.object({ type: z.literal('message'), message: Message }),
  /**
   * A topic's lifecycle: created (promote or from-scratch), retitled,
   * archived, unarchived, document attached/detached — the full row plus
   * who did it, so clients can render attributed lifecycle lines in the
   * thread. Idempotent re-archives emit nothing; a reply reviving an
   * archived topic emits 'unarchived' attributed to the replier.
   */
  z.object({
    type: z.literal('topic'),
    topic: Topic,
    action: z.enum(['created', 'retitled', 'archived', 'unarchived', 'document_attached', 'document_detached']),
    by: Attribution,
  }),
  /** The row deleted ("convert back to thread") — the thread itself is untouched. */
  z.object({ type: z.literal('topic_removed'), removal: TopicRemoval }),
  /**
   * A plain thread archived or unarchived (api.ts archiveThread, 2026-11-03):
   * clients set or clear the root's `archived`. A reply reviving it, or
   * naming it (createTopic), emits 'unarchived' attributed to that member.
   * Idempotent re-archives emit nothing.
   */
  z.object({
    type: z.literal('thread_archive'),
    rootMessageId: MessageId,
    action: z.enum(['archived', 'unarchived']),
    by: Attribution,
  }),
  /**
   * A thread marked as a session, retitled, or unmarked (api.ts setSession,
   * 2026-11-05): clients set or clear the root's `session`. A root posted as
   * a session carries it on its `message` event instead. Same-state calls
   * emit nothing.
   */
  z.object({
    type: z.literal('thread_session'),
    rootMessageId: MessageId,
    session: SessionMark.nullable(),
    by: Attribution,
  }),
  /**
   * A calendar entry created, changed or deleted (2026-11-28, "channel
   * calendar" in rowboat): the whole entry as it now stands. Clients redraw
   * it on the calendar and on its card, the message whose `calendarEntry`
   * has this id. A change that changes nothing emits nothing.
   */
  z.object({
    type: z.literal('calendar_entry'),
    entry: CalendarEntry,
    action: z.enum(['created', 'updated', 'deleted']),
    by: Attribution,
  }),
  /**
   * A task created or changed (2026-12-01, "pods, org charts and tasks" in
   * rowboat): the whole task as it now stands. Clients redraw it in the
   * space's tasks and on its card, the message whose `task` has this id. A
   * change that changes nothing emits nothing.
   */
  z.object({
    type: z.literal('task'),
    task: Task,
    action: z.enum(['created', 'updated']),
    by: Attribution,
  }),
  /**
   * A chart proposal applied or dismissed (2026-12-01): the whole proposal as
   * it now stands, for its card, the message whose `chartProposal` has this
   * id. The chart itself is an org fact and not on any space's log: the
   * `chart_changed` frame tells every member to read it again.
   */
  z.object({
    type: z.literal('chart_proposal'),
    proposal: ChartProposal,
    by: Attribution,
  }),
  MembershipEvent,
  /** A reaction toggled on or off a message. Idempotent re-adds/re-removes emit nothing. */
  z.object({
    type: z.literal('reaction'),
    reaction: Reaction,
    action: z.enum(['added', 'removed']),
  }),
  /**
   * A message tombstoned by its author. The stored `message` event is
   * redacted in place (body '', deletedAt set) — the one mutation the log
   * allows, because deletion's whole point is that the content is gone,
   * replay included. This event is what live/folding clients apply.
   * Re-deleting is an idempotent no-op and emits nothing.
   */
  z.object({
    type: z.literal('message_deleted'),
    deletion: MessageDeletion,
  }),
  /**
   * A message body rewritten by its author. The stored `message` event is
   * rewritten in place (body + editedAt) — same posture as deletion: the old
   * text must be unrecoverable, replay included. Live/folding clients apply
   * this event; an identical-body edit emits nothing.
   */
  z.object({
    type: z.literal('message_edited'),
    edit: MessageEdit,
  }),
  /**
   * A vote toggled on or off a poll answer — reaction semantics (idempotent
   * re-adds/re-removes emit nothing). On single-select polls a vote move is
   * two events (removed, then added) appended under one space lock.
   */
  z.object({
    type: z.literal('poll_vote'),
    vote: PollVote,
    action: z.enum(['added', 'removed']),
  }),
  /**
   * The author ended a poll early. Natural expiry emits NO event — a poll is
   * closed the moment `expiresAt` passes, computed from data already on the
   * wire (lazy expiry, no server job). The stored `message` event keeps its
   * at-post poll; folding clients apply this to set `endedAt`.
   */
  z.object({
    type: z.literal('poll_ended'),
    end: PollEnd,
  }),
  /**
   * An approval changed (spec §8 part 4, 2026-10-01): decided, or closed by
   * its connector. Carries the whole approval; the stored card message keeps
   * the at-request one, and folding clients replace the card's `approval`
   * with this, the way they fold poll votes.
   */
  z.object({
    type: z.literal('approval'),
    approval: Approval,
  }),
  /**
   * The space was renamed (api.ts renameSpace) — the full row plus who did
   * it, so clients update their listings and the feed can render an
   * attributed "renamed the space" line. Identical-name renames emit nothing.
   */
  z.object({ type: z.literal('slack_profile_linked'), workspace: z.string(), userId: z.string(), memberId: z.string().nullable(), by: Attribution }),
  /** A file pinned to the top of Files, or unpinned (api.ts pinAsset, 2026-12-21). */
  z.object({
    type: z.literal('asset_pinned'),
    assetId: AssetId,
    pinned: z.boolean(),
    by: Attribution,
  }),
  z.object({
    type: z.literal('space_renamed'),
    space: Space,
    by: Attribution,
  }),
  /**
   * An admin archived or unarchived the space (api.ts archiveSpace,
   * 2026-10-13) — the full row plus who did it, so clients move it in and
   * out of their Archived list and the feed can render an attributed line.
   */
  z.object({
    type: z.literal('space_archived'),
    space: Space,
    by: Attribution,
  }),
  z.object({
    type: z.literal('space_unarchived'),
    space: Space,
    by: Attribution,
  }),
  /**
   * An admin turned the space graph on or off (api.ts setSpaceGraph,
   * 2026-11-12): the full row plus who did it, so every member's client
   * shows or hides the graph and the feed can say who chose it.
   */
  z.object({
    type: z.literal('space_graph_changed'),
    space: Space,
    by: Attribution,
  }),
  /**
   * An admin turned the space's own agent on or off (api.ts setSpaceAgent,
   * 2026-12-02): the full row plus who did it. `space.agentId` names the
   * agent while it is on; its joining and leaving are membership events of
   * their own.
   */
  z.object({
    type: z.literal('space_agent_changed'),
    space: Space,
    by: Attribution,
  }),
  /**
   * An admin changed the space's visibility (api.ts setSpaceVisibility,
   * 2026-10-19) — the full row plus who did it, the shape of a rename.
   */
  z.object({
    type: z.literal('space_visibility_changed'),
    space: Space,
    by: Attribution,
  }),
  /**
   * An admin made the space a default space or took it off the defaults
   * (api.ts setDefaultSpace, 2026-10-19) — the full row, whose `isDefault`
   * says which, plus who did it. Clients older than it skip the event.
   */
  z.object({
    type: z.literal('space_default_changed'),
    space: Space,
    by: Attribution,
  }),
  /**
   * The space was made autonomous, given another DRI, or made regular again
   * (api.ts setAutonomy, 2026-12-02): the full row, whose `autonomous` and
   * `dri` say which, plus who did it. Also appended when its DRI leaves the
   * space, with `dri` gone. Clients older than it skip the event.
   */
  z.object({
    type: z.literal('space_autonomy_changed'),
    space: Space,
    by: Attribution.optional(),
  }),
  /**
   * The space was told which space it reports to, or to report to none
   * (api.ts setReportsTo, 2026-12-18): the full row, whose `reportsTo` says
   * which, plus who did it. `by` is absent when Harbor cleared it because
   * the space it reported to was deleted. The visitors it brings or sends
   * away are `membership` events of their own. Clients older than it skip
   * the event.
   */
  z.object({
    type: z.literal('space_reports_to_changed'),
    space: Space,
    by: Attribution.optional(),
  }),
  // November 9–24 logs retain their offsets on replay after orgs return.
  z.object({ type: z.literal('role_changed'), membership: Membership, by: Attribution }),
  z.object({ type: z.literal('agent_access_changed'), membership: Membership, by: Attribution }),
]);
export type SpaceEvent = z.infer<typeof SpaceEvent>;

/**
 * A member holds two independent leases per conversation: a human one
 * (viewing / typing, ended by `idle`) and an agent one (`agent_working`,
 * ended by `agent_idle`). Both frames carry the same memberId — the agent
 * acts as the member — so the end states must be distinct for receivers to
 * know which lease an `idle` closes.
 */
export const PresenceState = z.enum(['viewing', 'typing', 'agent_working', 'agent_idle', 'idle']);
export type PresenceState = z.infer<typeof PresenceState>;

/**
 * Why the org is telling you about a message (notifications, 2026-09-10):
 * a token named you, `@here` named everyone, it landed in your DM, or it is
 * a reply in a thread you follow. Priority in that order when several hold.
 * GitHub's inbox reasons, cut to what the org can decide today.
 */
export const NotifyReason = z.enum(['mention', 'here', 'dm', 'reply']);
export type NotifyReason = z.infer<typeof NotifyReason>;

/** Server → client frames. */
export const ServerFrame = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('event'),
    spaceId: SpaceId,
    offset: StreamOffset,
    at: z.iso.datetime(),
    event: SpaceEvent,
  }),
  /** Ephemeral; never replayed; no offset. */
  z.object({
    kind: z.literal('presence'),
    spaceId: SpaceId,
    memberId: MemberId,
    state: PresenceState,
    /** Scopes the state to one thread (its root message id); absent = the stream / space-wide. */
    threadRootId: MessageId.optional(),
    /** Scopes the state to one open file (2026-12-21, "viewing" in a file's bar); absent = not a file. */
    assetId: AssetId.optional(),
    at: z.iso.datetime(),
  }),
  /** Acknowledges a subscription; replay (if any) starts immediately after this frame. */
  z.object({
    kind: z.literal('subscribed'),
    spaceId: SpaceId,
    /** The offset replay starts after — echo of `afterOffset`, or the current head when omitted. */
    fromOffset: StreamOffset,
  }),
  z.object({
    kind: z.literal('error'),
    spaceId: SpaceId.optional(),
    code: z.string(),
    message: z.string(),
  }),
  /**
   * Liveness beacon, sent to every connection every ~25s regardless of
   * subscriptions. Carries no state — its arrival IS the signal: clients
   * treat prolonged silence as a half-open socket (laptop sleep, network
   * change, a proxy vanishing without FIN) and bounce the connection, which
   * replays from the last seen offset. Pre-ping clients ignore unknown frame
   * kinds by contract, so this is a v0-legal addition.
   */
  z.object({ kind: z.literal('ping'), at: z.iso.datetime() }),
  /**
   * Addressed to a MEMBER, not a space: refresh joined-space listings when
   * someone adds you to a DM, or you self-join on another device (spec §5,
   * 2026-09-23). Ephemeral and never replayed: the membership row and joined
   * event are the durable truth. On receipt, refresh the listing and resume
   * the space subscription from the client's known offset, or 0 if unknown.
   * Pre-DM clients ignore unknown frame kinds by contract.
   */
  z.object({
    kind: z.literal('space_added'),
    spaceId: SpaceId,
    spaceKind: SpaceKind,
    /** Who put you here. */
    by: MemberId,
    at: z.iso.datetime(),
  }),
  /**
   * Addressed to a MEMBER (2026-09-22), the mirror of `space_added`: your
   * membership of a space ended — you left it (on this device or another)
   * or an admin removed you (2026-10-19), from the space or from the org. The live face drops the space's
   * subscription on this frame BEFORE forwarding it, so no frame of that
   * space reaches you after your departure, and a re-subscribe to a private space is refused.
   * Ephemeral, never replayed: the durable truth is the `membership` event
   * (`left` / `removed`) on the space's own log. Pre-2026-09-22 clients drop
   * the unknown frame by contract. Also sent when an admin deletes the space
   * (2026-10-14) — to every member, and for an open space to everyone in the
   * org, since anyone may be reading it; there is no log left to replay.
   * And when an admin makes an open space private (2026-10-19), to every org
   * member not in it, so nobody keeps reading a space they can no longer see.
   */
  z.object({
    kind: z.literal('space_removed'),
    spaceId: SpaceId,
    /** Who ended it: yourself on leave, the admin on a removal. */
    by: MemberId,
    at: z.iso.datetime(),
  }),
  // Org profiles bypass space subscriptions; missed updates are recovered by roster reads (2026-10-22).
  z.object({ kind: z.literal('profile_updated'), member: Member, at: z.iso.datetime() }),
  // Directory and invite policy changes also reach members outside the space (orgs return, 2026-11-24).
  z.object({ kind: z.literal('space_directory_changed'), at: z.iso.datetime() }),
  z.object({ kind: z.literal('invite_policy_changed'), at: z.iso.datetime() }),
  /**
   * The org's apps changed (spec §8 Server apps, 2026-12-26): one was made,
   * changed, turned on or off, or deleted. It says nothing of which: each
   * client reads the list again (api.ts listApps). Sent to every member who
   * browses the org.
   */
  z.object({ kind: z.literal('apps_changed'), at: z.iso.datetime() }),
  /**
   * The org chart changed (2026-12-01, "pods, org charts and tasks" in
   * rowboat): a pod or a position was made, changed, filled, emptied or
   * removed, or a pod's channel was renamed, archived, made autonomous or
   * regular, or given another DRI (2026-12-02). It says nothing of what,
   * because what a member may see of the chart depends on the spaces they
   * can read: each client reads the chart again (api.ts getChart). Sent to
   * every member, and never replayed.
   */
  z.object({ kind: z.literal('chart_changed'), at: z.iso.datetime() }),
  /**
   * Addressed to a MEMBER (read state, 2026-09-09): one of your own
   * connections advanced a read mark — the stream's (no threadRootId) or a
   * followed thread's — so your other devices apply it and badges agree
   * everywhere (Slack broadcasts marks to the member's connections the same
   * way). Ephemeral, never replayed: a mark is private per-member state, not
   * a space fact; a reconnecting client refetches GET /v1/unread instead.
   */
  z.object({
    kind: z.literal('read_mark'),
    spaceId: SpaceId,
    threadRootId: MessageId.optional(),
    offset: StreamOffset,
    at: z.iso.datetime(),
  }),
  /**
   * Addressed to a MEMBER (notifications, 2026-09-10): the org decided this
   * message deserves your attention and tells every connection you hold —
   * Slack's `desktop_notification` shape, where the server decides and the
   * client only shows. One decision serves every surface: the same rows the
   * push sender delivers to phones ride here to desktops, so a banner and a
   * toast never disagree. `title`/`body` are the org's rendering (names
   * resolved, tokens flattened, excerpt cut); the ids are for the deep link.
   * Ephemeral, never replayed: a closed client catches up from badges
   * (`GET /v1/unread`), a phone from push. Policy (levels, DND, presence) is
   * the org's business too and lands in a later layer; this frame's shape
   * does not change when it does.
   */
  z.object({
    kind: z.literal('notify'),
    spaceId: SpaceId,
    /** The thread the message lives in (absent = a stream root). */
    threadRootId: MessageId.optional(),
    messageId: MessageId,
    reason: NotifyReason,
    author: Attribution,
    title: z.string(),
    body: z.string(),
    at: z.iso.datetime(),
  }),
  /**
   * Ephemeral whiteboard collaboration traffic (scene diffs, cursors, idle
   * state), fanned out to the space's subscribers. The payload is opaque to
   * the org on purpose — the same content-blind posture as the relay servers
   * whiteboard tools ship: membership is checked, bytes are relayed, nothing
   * is inspected. Never persisted, never replayed, no offset; durable board
   * state travels the normal asset path as blob snapshots, so a dropped frame
   * costs smoothness, not data. Pre-whiteboard clients ignore unknown frame
   * kinds by contract.
   */
  z.object({
    kind: z.literal('whiteboard'),
    spaceId: SpaceId,
    /** The board's asset id (a board IS an asset; a rename never splits a session). */
    boardId: AssetId,
    memberId: MemberId,
    at: z.iso.datetime(),
    payload: z.unknown(),
  }),
  /**
   * Addressed to an AGENT member's connections (spec §8 Invoking agent
   * members, 2026-09-30): an invocation is ready for it — new, or next out of
   * its conversation's queue. Ephemeral: a connector that was away lists the
   * pending ones (listAgentInvocations), so nothing depends on this arriving.
   */
  z.object({ kind: z.literal('invocation'), invocation: Invocation }),
  /** Addressed to an AGENT member's connections: stop this running invocation, then report it cancelled. */
  z.object({ kind: z.literal('invocation_stop'), invocationId: InvocationId }),
  /**
   * Addressed to an AGENT member's connections: a person decided one of its
   * approvals (spec §8 part 4). Ephemeral like `invocation`: the connector's
   * listing returns every decision it has not confirmed applying.
   */
  z.object({ kind: z.literal('approval_decided'), approval: Approval }),
  /**
   * A message posted in a mirrored space reached Slack (spec §8 Slack
   * channels, 2026-12-10): to the space's subscribers, so an open thread can
   * link it. Ephemeral; every read of the message carries `slackSource`.
   * Older clients ignore unknown frame kinds by contract.
   */
  z.object({ kind: z.literal('slack_source'), spaceId: SpaceId, messageId: MessageId, slackSource: SlackSource }),
  /**
   * To a space's subscribers, on every change of state of an invocation in
   * it: the working indicator, what it waits for, a refused line. Ephemeral,
   * never replayed; listInvocations is the snapshot. Older clients ignore
   * unknown frame kinds by contract.
   */
  z.object({ kind: z.literal('invocation_state'), spaceId: SpaceId, invocation: Invocation, activityEntry: InvocationActivity.optional() }),
  /**
   * To every org member's connections (local agents, 2026-10-28): an agent
   * whose connector holds its own key (anything Harbor does not run) opened
   * its first live connection, or closed its last one. Offline is sent only
   * after a short grace, so a reconnect does not flicker. Ephemeral, never
   * replayed: the roster's `online` (listOrgMembers) is the snapshot. Older
   * clients ignore unknown frame kinds by contract.
   */
  z.object({ kind: z.literal('agent_presence'), agentId: MemberId, online: z.boolean(), at: z.iso.datetime() }),
  /**
   * To a space's subscribers (2026-12-20): Harbor fetched the cards for a
   * message's links after the post (or an edit) committed. `previews` is the
   * whole set, in the body's order, and replaces any the message carried, so
   * a client patches the message in place. Ephemeral, never replayed, no
   * offset, and the log is untouched: a read (Message.linkPreviews) is the
   * snapshot. Sent only when there is at least one card. Older clients ignore
   * unknown frame kinds by contract.
   */
  z.object({
    kind: z.literal('link_previews'),
    spaceId: SpaceId,
    messageId: MessageId,
    /** The thread the message lives in (absent = a stream root). */
    threadRootId: MessageId.optional(),
    previews: z.array(LinkPreview),
    at: z.iso.datetime(),
  }),
  /** Human activity status, org-wide; snapshot is listOrgMembers.onlinePeople (2026-11-05). */
  z.object({ kind: z.literal('member_presence'), memberId: MemberId, online: z.boolean(), at: z.iso.datetime() }),
]);
export type ServerFrame = z.infer<typeof ServerFrame>;

/** Client → server frames. */
export const ClientFrame = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('activity'), active: z.boolean() }),
  z.object({
    kind: z.literal('subscribe'),
    spaceId: SpaceId,
    /** Omit to skip replay and go live from the current head. */
    afterOffset: StreamOffset.optional(),
  }),
  z.object({ kind: z.literal('unsubscribe'), spaceId: SpaceId }),
  z.object({
    kind: z.literal('presence'),
    spaceId: SpaceId,
    state: PresenceState,
    threadRootId: MessageId.optional(),
    /** The file being viewed (2026-12-21). */
    assetId: AssetId.optional(),
  }),
  /** Ephemeral whiteboard traffic; relayed to the space's subscribers with the sender stamped on. */
  z.object({
    kind: z.literal('whiteboard'),
    spaceId: SpaceId,
    boardId: AssetId,
    payload: z.unknown(),
  }),
]);
export type ClientFrame = z.infer<typeof ClientFrame>;
