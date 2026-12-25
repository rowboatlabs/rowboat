import {
  parseMentions,
  stampsEqual,
  type Attribution,
  type Approval,
  type CalendarEntry,
  type BrowserLoginCard,
  type ChartProposal,
  type Task,
  type ApprovalAction,
  type ApprovalRequest,
  type Invocation,
  type MembershipEvent,
  type MentionStamps,
  type Member,
  type LinkPreview,
  type Message,
  type MessageSecrets,
  type Poll,
  type ReactionGroup,
  type Routes,
  type Space,
  type SearchKind,
  type SearchResults,
  type StreamEvent,
  type ThreadFollowState,
  type Topic,
  type TopicListing,
  type TopicRemoval,
} from '@rowboat/spaces-protocol';
import type { SessionMark, SlackSource } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import { legacyToTokens } from '../mentions-backfill.js';
import type { Notifier } from '../notify.js';
import { AGENT_HOP_LIMIT, canDeleteMessage, canHandSecrets, canReadSecret, enforce, isAuthor } from '../policy.js';
import { assertSealingConfigured, seal, unseal } from '../sealing.js';
import { parseSearchQuery, snippetAround } from '../search.js';
import type { MessageWindow, SearchScope, StoredPollVote, StoredReaction, StoredSlackMessage } from '../store.js';
import type { Assets } from './assets.js';
import { forPeople, type InvocationOutbox, type Invocations } from './invocations.js';
import { Kernel, type ActorCtx } from './kernel.js';
import type { LinkCards } from './link-cards.js';
import { followStateOf } from './read-state.js';

// The conversation (the annotation model, spec §7): one stream of root
// messages, flat threads, topics as annotation rows, reactions, polls, edits
// and tombstones, search, and the mention stamps every consumer reads.

/** listMessages window bounds — the default page and the per-request cap. */
const MESSAGES_PAGE_DEFAULT = 100;

const MESSAGES_PAGE_MAX = 200;

/**
 * A thread's page is smaller (2026-12-15, the long-thread jumping on iOS): a
 * client opens on one page and pages either way as the reader scrolls, so no
 * page needs to be large. Asking for more is clamped, not refused: phones
 * already shipped ask for 200.
 */
const THREAD_PAGE_MAX = 50;

export type NewMessage = z.infer<Routes['postMessage']['request']>;

export type CreateTopicInput = z.infer<Routes['createTopic']['request']>;

/** A page request (protocol listStream / listThread query): at most one of the three offsets. */
export type PageOpts = { beforeOffset?: number; afterOffset?: number; aroundOffset?: number; limit?: number };
/** The log range a page answers for: offsets in (after, upTo], or to the head when upTo is null. */
type PageSpan = { after: number; upTo: number | null };

export type ManageTopicAction = z.infer<Routes['manageTopic']['request']>;

export type ArchiveThreadInput = z.infer<Routes['archiveThread']['request']>;

export type SetSessionInput = z.infer<Routes['setSession']['request']>;

export type ReactInput = z.infer<Routes['reactToMessage']['request']>;

export type DeleteMessageInput = z.infer<Routes['deleteMessage']['request']>;

export type EditMessageInput = z.infer<Routes['editMessage']['request']>;

export type VotePollInput = z.infer<Routes['votePoll']['request']>;

export type EndPollInput = z.infer<Routes['endPoll']['request']>;

/**
 * What rides a post in-process, never on the wire: `finishes`, `approval`
 * and `relayOf` (postMessage), and for a calendar entry's card (2026-11-28)
 * `calendarEntry`, the entry it shows, and `quiet`, a card posted only to
 * start the thread the next message replies in, which invokes and notifies
 * no one, since that reply is the news.
 */
export interface PostOptions {
  finishes?: string;
  approval?: { invocationId: string; request: ApprovalRequest; action?: ApprovalAction };
  relayOf?: string;
  calendarEntry?: CalendarEntry;
  /** A task's card (2026-12-01): the task it shows, as `calendarEntry` is an entry's. */
  task?: Task;
  /** A chart proposal's card (2026-12-01): built from the card's own id, as an approval's is. */
  chartProposal?: (messageId: string) => ChartProposal;
  /** The space's browser asking someone to sign in (2026-12-07). */
  browserLogin?: BrowserLoginCard;
  quiet?: boolean;
  /** Posted by a visitor to a public space (core/public.ts, 2026-12-25): it reaches only an agent it was let to ask. */
  visitor?: boolean;
  /**
   * A message that came from a mirrored Slack channel (spec §8 Slack
   * channels, 2026-12-10): its Slack counterpart, recorded in the post's
   * transaction so a redelivery is refused (conflict), and the Slack author
   * when no member of the space connected that Slack user. Never sent back.
   */
  slack?: { source: SlackSource; author?: NonNullable<Attribution['slack']> };
}

/** What a posted message owes the space's agent (core/space-agent.ts `said`), inside the message's transaction. */
export interface CheckInHook {
  said(space: Space, message: Message): Promise<void>;
}

/** What a mirrored space's posts are handed to (core/slack.ts): queued in the post's transaction, sent after it commits. */
export interface MirrorHook {
  /** Queues the message for its space's Slack channel when the space mirrors one; true if queued. */
  queue(space: Space, message: Message): Promise<boolean>;
  /** After the commit: something was queued. */
  queued(): void;
}

/** What posts made inside one space lock leave to do once it commits: invocation frames, and a notification decision per message. */
export interface PostBatch {
  outbox: InvocationOutbox;
  posted: Message[];
  /** Every message the lock wrote, quiet ones too: their link cards are fetched once it commits (2026-12-20, link-cards.ts). */
  written: Message[];
  /** A message was queued for Slack in this lock (spec §8 Slack channels, 2026-12-10). */
  mirrored?: boolean;
}

/** Poll duration when the create request names none — Discord's default. */
const DEFAULT_POLL_HOURS = 24;

/** The stamped addresses as they ride a Message (core.ts). */
function stampFields(stamps: MentionStamps): Pick<Message, 'mentions' | 'mentionsHere' | 'mentionsRowboat'> {
  return { mentions: [...stamps.members], mentionsHere: stamps.here, mentionsRowboat: stamps.rowboat };
}

/** A Slack message already in the space: a redelivery that raced the first, and the post rolls back. */
export class SlackDuplicate extends Error {
  constructor() {
    super('that Slack message is already in this space');
  }
}

/** A stored Slack counterpart as the wire carries it. */
export function slackSourceOf(r: StoredSlackMessage): SlackSource {
  return {
    direction: r.direction,
    workspace: { id: r.teamId, domain: r.domain },
    channelId: r.channelId,
    ts: r.ts,
    ...(r.threadTs ? { threadTs: r.threadTs } : {}),
    ...(r.permalink ? { permalink: r.permalink } : {}),
  };
}

function stampsOf(message: Message): MentionStamps {
  return { members: message.mentions, here: message.mentionsHere, rowboat: message.mentionsRowboat };
}

/** A message's thread pointer as an optional field — mirrored onto every event about the message so live clients route it without a lookup. */
function threadRootOf(message: Pick<Message, 'threadRoot'>): { threadRoot?: string } {
  return message.threadRoot !== undefined ? { threadRoot: message.threadRoot } : {};
}

export class Feed {
  constructor(
    private readonly k: Kernel,
    private readonly assets: Assets,
    /** Absent = no notifications on this org (notify.ts: frames + push). */
    private readonly notifier?: Notifier,
    /** Absent = no agent invocations (core/invocations.ts). */
    private readonly invocations?: Invocations,
    /** Absent = no link cards on reads (2026-12-20, link-cards.ts). */
    private readonly cards?: LinkCards,
  ) {}

  private mirror: MirrorHook | undefined;
  private checkIns: CheckInHook | undefined;

  /** Check-ins (spec §8 The space agent, 2026-12-24): what is said in a proactive space makes its agent's next look due. */
  attachCheckIns(hook: CheckInHook): void {
    this.checkIns = hook;
  }

  /** Slack channels (spec §8 Slack channels, 2026-12-10): a mirrored space's posts are queued for Slack. */
  attachMirror(hook: MirrorHook): void {
    this.mirror = hook;
  }

  // --- mentions (protocol mentions.ts, 2026-09-10) -----------------------------
  // The org stamps who a message addresses from its mention TOKENS alone —
  // never from names — and only ids that are members of the space. Every
  // consumer (unread, Activity, push, chips) reads the stamp.

  private async stampsFor(spaceId: string, body: string): Promise<MentionStamps> {
    const parsed = parseMentions(body);
    const members: string[] = [];
    for (const id of parsed.members) {
      if (await this.k.store.getMembership(spaceId, id)) members.push(id);
    }
    return { members, here: parsed.here, rowboat: parsed.rowboat };
  }

  /**
   * A mention follows you into the thread (the org's rule; @here follows
   * nobody). Not into one you unfollowed (2026-12-07): the mention still
   * reaches you (Activity, a push), and the thread stays out of your world.
   */
  private async followMentioned(spaceId: string, rootMessageId: string, stamps: MentionStamps, authorId: string, at: string): Promise<void> {
    for (const id of stamps.members) {
      if (id === authorId) continue;
      if ((await this.k.store.getThreadReadMark(spaceId, rootMessageId, id))?.unfollowed) continue;
      await this.k.store.setThreadFollowing(spaceId, rootMessageId, id, true, at);
    }
  }

  // --- feed ------------------------------------------------------------------
  // The annotation model (spec §7, 2026-09-01): one stream of root messages,
  // flat threads behind reply chips (threadRoot, write-once), topics as
  // archivable annotation rows on threads. Posting never creates a container.

  /**
   * Live reaction and poll-vote state folded in — every read path carries
   * current truth. Both fields are at-post snapshots on the stored message
   * event; only reads are authoritative. Poll votes are fetched only when the
   * page actually carries a poll, so the common all-prose page costs nothing.
   */
  private async foldPage(spaceId: string, messages: Message[]): Promise<Message[]> {
    const byMessage = new Map<string, StoredReaction[]>();
    for (const r of await this.k.store.listReactionsForMessages(spaceId, messages.map((m) => m.id))) {
      byMessage.set(r.messageId, [...(byMessage.get(r.messageId) ?? []), r]);
    }
    const pollIds = messages.filter((m) => m.poll).map((m) => m.id);
    const votesByMessage = new Map<string, StoredPollVote[]>();
    if (pollIds.length > 0) {
      for (const v of await this.k.store.listPollVotesForMessages(spaceId, pollIds)) {
        votesByMessage.set(v.messageId, [...(votesByMessage.get(v.messageId) ?? []), v]);
      }
    }
    // An approval card shows its approval as it stands (spec §8 part 4), fetched only when the page carries one.
    const cardIds = messages.filter((m) => m.approval).map((m) => m.id);
    const approvals = new Map<string, Approval>();
    for (const a of await this.k.store.listApprovalsForMessages(spaceId, cardIds)) approvals.set(a.messageId, a);
    // A calendar entry's card shows the entry as it stands (2026-11-28), fetched the same way.
    const entries = new Map<string, CalendarEntry>();
    for (const e of await this.k.store.listCalendarEntriesByIds(spaceId, [...new Set(messages.flatMap((m) => (m.calendarEntry ? [m.calendarEntry.id] : [])))])) entries.set(e.id, e);
    // A task's card shows the task as it stands (2026-12-01), fetched the same way.
    const tasks = new Map<string, Task>();
    for (const t of await this.k.store.listTasksByIds(spaceId, [...new Set(messages.flatMap((m) => (m.task ? [m.task.id] : [])))])) tasks.set(t.id, t);
    // A chart proposal's card shows the proposal as it stands (2026-12-01).
    const proposals = new Map<string, ChartProposal>();
    for (const p of await this.k.store.listChartProposalsByIds(spaceId, messages.flatMap((m) => (m.chartProposal ? [m.chartProposal.id] : [])))) proposals.set(p.id, p);
    // A mirrored message carries its Slack counterpart: one from Slack always, one sent there once Slack took it (spec §8 Slack channels, 2026-12-10).
    const sources = await this.slackSources(spaceId, messages);
    // The link cards Harbor already has (2026-12-20), so a row lands at its final height.
    const cards = (await this.cards?.forMessages(spaceId, messages, { backfill: true })) ?? new Map<string, LinkPreview[]>();
    return messages.map((m) => ({
      ...m,
      reactions: foldReactions(byMessage.get(m.id) ?? []),
      ...(m.poll ? { poll: foldPollVotes(m.poll, votesByMessage.get(m.id) ?? []) } : {}),
      ...(m.approval && !m.deletedAt ? { approval: approvals.get(m.id) ?? m.approval } : {}),
      ...(m.calendarEntry ? { calendarEntry: entries.get(m.calendarEntry.id) ?? m.calendarEntry } : {}),
      ...(m.task ? { task: tasks.get(m.task.id) ?? m.task } : {}),
      ...(m.chartProposal ? { chartProposal: proposals.get(m.chartProposal.id) ?? m.chartProposal } : {}),
      ...(cards.has(m.id) ? { linkPreviews: cards.get(m.id)! } : {}),
      ...(!m.slackSource && sources.has(m.id) ? { slackSource: sources.get(m.id)! } : {}),
    }));
  }

  /** The Slack counterparts of mirrored messages, both ways, from the one table that records them (core/slack.ts). */
  private async slackSources(spaceId: string, messages: readonly Message[]): Promise<Map<string, SlackSource>> {
    const sources = new Map<string, SlackSource>();
    const ids = messages.filter((m) => !m.slackSource && !m.deletedAt).map((m) => m.id);
    for (const r of await this.k.store.listSlackMirrorMessages(spaceId, ids)) sources.set(r.messageId, slackSourceOf(r));
    return sources;
  }

  /** The page a caller gets: what it asked for, or the default, within the cap (a thread's cap is also its default). */
  private pageLimit(limit?: number, max = MESSAGES_PAGE_MAX): number {
    return Math.min(Math.max(limit ?? MESSAGES_PAGE_DEFAULT, 1), max);
  }

  async listTopics(ctx: ActorCtx, spaceId: string, includeArchived = false): Promise<TopicListing[]> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const topics = await this.k.store.listTopics(spaceId, includeArchived);
    // Every consumer needs the root message (reply chips, parent cards,
    // unread anchors) — always folded in; activity computes from its denorm.
    // Folded like any page read: a root's reactions and poll votes are the
    // rail's business too (a poll root card with zero votes would lie).
    const roots: Message[] = [];
    for (const t of topics) {
      const root = await this.k.store.getMessage(spaceId, t.rootMessageId);
      if (root) roots.push(root);
    }
    const folded = new Map((await this.foldPage(spaceId, roots)).map((m) => [m.id, m]));
    const listings: TopicListing[] = topics.map((t) => {
      const root = folded.get(t.rootMessageId) ?? null;
      return { ...t, rootMessage: root, lastActivityAt: activityOf(root ?? undefined, t) };
    });
    // Newest activity first. Two activities in the same millisecond (a reply
    // and a root posted back to back) tie on the stamp — the event offset,
    // which is the order they actually happened in, breaks it.
    const activityOffset = (l: TopicListing) => l.rootMessage?.lastReplyOffset ?? l.rootMessage?.offset ?? 0;
    return listings.sort(
      (a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt) || activityOffset(b) - activityOffset(a) || b.id.localeCompare(a.id),
    );
  }

  /**
   * One page of a message list (protocol listStream / listThread windows):
   * the newest `limit` rows, the rows below `beforeOffset`, the rows above
   * `afterOffset`, or — `aroundOffset` — half the limit on each side of one
   * row, the row itself included. One extra row on each fetched side answers
   * hasMore / hasMoreAfter without a count query.
   */
  private async pageOf(
    fetch: (window: MessageWindow) => Promise<Message[]>,
    opts?: PageOpts,
    max = MESSAGES_PAGE_MAX,
  ): Promise<{ rows: Message[]; hasMore: boolean; hasMoreAfter: boolean; span: PageSpan }> {
    const given = [opts?.beforeOffset, opts?.afterOffset, opts?.aroundOffset].filter((v) => v !== undefined).length;
    if (given > 1) throw new HarborError('invalid_request', 'pass at most one of beforeOffset, afterOffset, aroundOffset');
    const limit = this.pageLimit(opts?.limit, max);
    if (opts?.aroundOffset !== undefined) {
      // Half the window below the anchor (exclusive); the rest from the anchor
      // up (inclusive: an exclusive edge one below it) — each side fetched one
      // row over its share to answer whether more lies beyond it.
      const belowShare = Math.floor(limit / 2);
      const aboveShare = limit - belowShare;
      const below = await fetch({ beforeOffset: opts.aroundOffset, limit: belowShare + 1 });
      const above = await fetch({ afterOffset: opts.aroundOffset - 1, limit: aboveShare + 1 });
      const hasMore = below.length > belowShare;
      const hasMoreAfter = above.length > aboveShare;
      const rows = [...(hasMore ? below.slice(1) : below), ...(hasMoreAfter ? above.slice(0, aboveShare) : above)];
      return {
        rows,
        hasMore,
        hasMoreAfter,
        span: { after: hasMore ? below[0]!.offset : 0, upTo: hasMoreAfter ? rows.at(-1)!.offset : null },
      };
    }
    if (opts?.afterOffset !== undefined) {
      const above = await fetch({ afterOffset: opts.afterOffset, limit: limit + 1 });
      const hasMoreAfter = above.length > limit;
      const rows = hasMoreAfter ? above.slice(0, limit) : above;
      // Paging forward says nothing about what lies below the edge the
      // caller already holds; that side is theirs to track.
      return { rows, hasMore: false, hasMoreAfter, span: { after: opts.afterOffset, upTo: hasMoreAfter ? rows.at(-1)!.offset : null } };
    }
    const window = await fetch({
      ...(opts?.beforeOffset !== undefined ? { beforeOffset: opts.beforeOffset } : {}),
      limit: limit + 1,
    });
    const hasMore = window.length > limit;
    const rows = hasMore ? window.slice(1) : window;
    // Paging back ends at this page's newest row: what lies above it belongs
    // to the page the caller already holds. The newest page runs to the head.
    const upTo = opts?.beforeOffset !== undefined ? (rows.at(-1)?.offset ?? 0) : null;
    return { rows, hasMore, hasMoreAfter: false, span: { after: hasMore ? window[0]!.offset : 0, upTo } };
  }

  async listStream(
    ctx: ActorCtx,
    spaceId: string,
    opts?: PageOpts & { replies?: boolean },
  ): Promise<{ messages: Message[]; topics: Topic[]; threadRoots: Message[]; hasMore: boolean; hasMoreAfter: boolean; readOffset: number; events: StreamEvent[] }> {
    await this.k.requireReadableSpace(ctx, spaceId);
    // Newest page by default — never the full history. With replies (the
    // inline view, 2026-10-25) a page is every message in offset order.
    const { rows, hasMore, hasMoreAfter, span } = await this.pageOf(
      (w) => (opts?.replies ? this.k.store.listConversation(spaceId, w) : this.k.store.listStream(spaceId, w)),
      opts,
    );
    // The join lines between these messages (2026-09-29, the Matrix model):
    // each belongs to the page holding the next message after it, so paging
    // either way never shows one twice or drops one. An empty older page
    // (upTo 0) holds none.
    const events = span.upTo === 0 ? [] : await this.k.store.listMembershipEvents(spaceId, span.after, span.upTo);
    // A reply names its thread, so the page carries the roots its replies
    // belong to that it does not hold.
    const onPage = new Set(rows.map((m) => m.id));
    const named = [...new Set(rows.flatMap((m) => (m.threadRoot !== undefined && !onPage.has(m.threadRoot) ? [m.threadRoot] : [])))];
    const threadRoots: Message[] = [];
    for (const id of named) {
      const root = await this.k.store.getMessage(spaceId, id);
      if (root) threadRoots.push(root);
    }
    // The topic badges of the page's roots and of the threads it names, one batched decoration.
    const topics: Topic[] = [];
    for (const id of [...rows.filter((m) => m.threadRoot === undefined).map((m) => m.id), ...named]) {
      const topic = await this.k.store.getTopicByRoot(spaceId, id);
      if (topic) topics.push(topic);
    }
    return {
      messages: await this.foldPage(spaceId, rows),
      topics,
      threadRoots: await this.foldPage(spaceId, threadRoots),
      hasMore,
      hasMoreAfter,
      readOffset: await this.k.store.getStreamReadMark(spaceId, ctx.memberId),
      events: events.map((e) => ({ offset: e.offset, at: e.at, event: e.event as MembershipEvent })),
    };
  }

  /** A reply's id resolves to its root — callers always land on the thread. */
  async resolveRoot(spaceId: string, messageId: string): Promise<Message> {
    const message = await this.k.store.getMessage(spaceId, messageId);
    if (!message) throw new HarborError('not_found', 'no such message');
    if (message.threadRoot === undefined) return message;
    const root = await this.k.store.getMessage(spaceId, message.threadRoot);
    if (!root) throw new HarborError('internal', 'reply points at a missing root');
    return root;
  }

  async listThread(
    ctx: ActorCtx,
    spaceId: string,
    rootMessageId: string,
    opts?: PageOpts,
  ): Promise<{
    root: Message;
    topic: Topic | null;
    messages: Message[];
    hasMore: boolean;
    hasMoreAfter: boolean;
    readOffset: number | null;
    following: boolean;
    state: ThreadFollowState;
  }> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const root = await this.resolveRoot(spaceId, rootMessageId);
    const { rows: replies, hasMore, hasMoreAfter } = await this.pageOf((w) => this.k.store.listThread(spaceId, root.id, w), opts, THREAD_PAGE_MAX);
    const [foldedRoot] = await this.foldPage(spaceId, [root]);
    const mark = await this.k.store.getThreadReadMark(spaceId, root.id, ctx.memberId);
    return {
      root: foldedRoot!,
      topic: (await this.k.store.getTopicByRoot(spaceId, root.id)) ?? null,
      messages: await this.foldPage(spaceId, replies),
      hasMore,
      hasMoreAfter,
      // The mark, followed or not (null = the member never read or followed it).
      readOffset: mark?.readOffset ?? null,
      following: mark?.following ?? false,
      state: followStateOf(mark),
    };
  }

  /** One message by id, folded — the read behind a message link. */
  async getMessage(ctx: ActorCtx, spaceId: string, messageId: string): Promise<Message> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const message = await this.k.store.getMessage(spaceId, messageId);
    if (!message) throw new HarborError('not_found', 'no such message');
    return this.foldLive(spaceId, message);
  }

  /** Live folded state onto one message: reactions always, poll votes when a poll rides it. */
  private async foldLive(spaceId: string, message: Message): Promise<Message> {
    const folded: Message = {
      ...message,
      reactions: foldReactions(await this.k.store.listReactionsByMessage(spaceId, message.id)),
    };
    if (message.poll) {
      folded.poll = foldPollVotes(message.poll, await this.k.store.listPollVotesByMessage(spaceId, message.id));
    }
    if (message.approval && !message.deletedAt) {
      folded.approval = (await this.k.store.listApprovalsForMessages(spaceId, [message.id]))[0] ?? message.approval;
    }
    if (message.calendarEntry) {
      folded.calendarEntry = (await this.k.store.getCalendarEntry(spaceId, message.calendarEntry.id)) ?? message.calendarEntry;
    }
    if (message.task) {
      folded.task = (await this.k.store.getTask(spaceId, message.task.id)) ?? message.task;
    }
    if (message.chartProposal) {
      folded.chartProposal = (await this.k.store.getChartProposal(spaceId, message.chartProposal.id)) ?? message.chartProposal;
    }
    const cards = (await this.cards?.forMessages(spaceId, [message]))?.get(message.id);
    if (cards) folded.linkPreviews = cards;
    const source = (await this.slackSources(spaceId, [message])).get(message.id);
    if (source) folded.slackSource = source;
    return folded;
  }

  /**
   * `finishes` (in-process only, never on the wire): this message is the
   * answer to that invocation, which is marked done in the same transaction,
   * or nothing is posted (spec §8 Connectors, 2026-09-30). `approval`
   * (in-process only): this message is the agent's approval card, and the
   * approval rides on it, raised in the same transaction (spec §8 part 4);
   * with an `action`, Harbor's own for a super agent's request (2026-11-02).
   * `relayOf` (in-process only): this message is Jev's tags for that one,
   * and the agents it mentions take that message's hand-off depth (spec §8
   * Jev, 2026-10-07).
   */
  async postMessage(ctx: ActorCtx, spaceId: string, input: NewMessage, opts: PostOptions = {}): Promise<{ message: Message; invocations: Invocation[] }> {
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    if (input.session && input.threadRoot) throw new HarborError('invalid_request', 'a reply cannot start a session: mark its thread with setSession');
    const batch = this.newBatch();
    const result = await this.k.lockedAs(ctx, spaceId, () => this.postWithin(ctx, space, input, opts, batch));
    this.settle(space, batch);
    return result;
  }

  /** Collects what posts made inside one space lock leave to do after it (settle). */
  newBatch(): PostBatch {
    return { outbox: [], posted: [], written: [] };
  }

  /**
   * After the lock returns: the invocation frames leave, then the
   * notification decisions run, never blocking the reply (notify.ts: the
   * `notify` frame to every connection, push to phones; the notifier logs
   * its own failures). Then the link cards are fetched, fire and forget.
   */
  settle(space: Space, batch: PostBatch): void {
    this.invocations?.flush(batch.outbox);
    if (batch.mirrored) this.mirror?.queued();
    if (this.notifier) for (const message of batch.posted) void this.notifier.onMessage(space, message);
    this.cards?.warm(batch.written);
  }

  /**
   * One post, inside a space lock the caller already holds (2026-11-28): how
   * a write that also posts, a calendar entry and its card, lands whole or
   * not at all. `postMessage` is this in a lock of its own. The caller holds
   * `lockedAs` for this actor, and settles the batch once the lock returns.
   */
  async postWithin(ctx: ActorCtx, space: Space, input: NewMessage, opts: PostOptions, batch: PostBatch): Promise<{ message: Message; invocations: Invocation[] }> {
    const spaceId = space.id;
    const attributed = this.k.attributionOf(ctx, input);
    // A Slack author is provenance on the mirror's own member, as imported history is (2026-11-16): never a Rowboat identity.
    const author: Attribution = opts.slack?.author ? { ...attributed, slack: opts.slack.author } : attributed;

    const stamps = await this.stampsFor(spaceId, input.body);
    const secrets = await this.secretsFor(ctx, space, input, stamps.members);
    // The agents this message invokes are decided in its transaction, so a
    // mention is never lost between the post and the queue (spec §8); their
    // frames leave with the rest, after the commit.
    const outbox = batch.outbox;
    let finishing: Invocation | undefined;
    let raising: Invocation | undefined;
    const invoke = async (message: Message): Promise<{ message: Message; invocations: Invocation[] }> => {
      if (opts.slack) {
        const { source } = opts.slack;
        const recorded = await this.k.store.putSlackMirrorMessage({
          spaceId, messageId: message.id, ...(message.threadRoot ? { rootId: message.threadRoot } : {}), direction: 'in',
          teamId: source.workspace.id, domain: source.workspace.domain, channelId: source.channelId, ts: source.ts,
          ...(source.threadTs ? { threadTs: source.threadTs } : {}), ...(source.permalink ? { permalink: source.permalink } : {}),
        });
        if (!recorded) throw new SlackDuplicate();
      } else if (this.mirror && (await this.mirror.queue(space, message))) batch.mirrored = true;
      if (opts.quiet) return { message, invocations: [] };
      batch.posted.push(message);
      // In the message's own transaction, so what is said is never missed by the look it is owed (core/space-agent.ts).
      // A visitor's is not something said for this: a stranger would start a turn with all the agent's tools (2026-12-25).
      if (!opts.visitor) await this.checkIns?.said(space, message);
      // What arrives from Slack addresses no one (spec §8 Slack channels): it notifies as any message does, and wakes
      // no agent, even one a person was talking to in that thread or an autonomous space's DRI (Ramnique's review, 2026-12-10).
      if (opts.slack) return { message, invocations: [] };
      if (!this.invocations) return { message, invocations: [] };
      // Recorded before the answer below finishes its turn: Jev may tag
      // someone for this message later, at this depth (spec §8 Jev, 2026-10-07).
      const depth = await this.invocations.handOffDepth(ctx, spaceId, opts.relayOf);
      // A visitor's message is recorded past the limit, so a tag relayed from it (Jev) wakes no agent (2026-12-25).
      if (depth > 0 || opts.visitor) await this.k.store.putMessageHops(spaceId, message.id, opts.visitor ? AGENT_HOP_LIMIT + 1 : depth);
      const invocations = await this.invocations.onMessage(ctx, space, message, input.agentOptions, depth, outbox, opts.visitor);
      if (finishing && this.invocations) await this.invocations.finishWithin(finishing, outbox);
      return { message, invocations: invocations.map(forPeople) };
    };
    {
      if (opts.finishes) {
        if (!this.invocations || !input.threadRoot) throw new HarborError('invalid_request', 'an answer is a reply in its invocation\'s thread');
        finishing = await this.invocations.assertFinishable(ctx, opts.finishes, spaceId, input.threadRoot);
      }
      if (opts.approval) {
        if (!this.invocations || !input.threadRoot) throw new HarborError('invalid_request', 'an approval card is a reply in its invocation\'s thread');
        raising = await this.invocations.assertCanRaise(ctx, opts.approval.invocationId, spaceId, input.threadRoot);
      }
      const at = this.k.now();
      // The org stamps the poll from its own clock: answer ids 1..n, a
      // duration in becomes an expiry out (the Discord create asymmetry).
      const poll: Poll | undefined = input.poll
        ? {
            question: input.poll.question,
            answers: input.poll.answers.map((a, i) => ({ id: i + 1, text: a.text, ...(a.emoji ? { emoji: a.emoji } : {}) })),
            allowMultiselect: input.poll.allowMultiselect ?? false,
            expiresAt: new Date(Date.parse(at) + (input.poll.durationHours ?? DEFAULT_POLL_HOURS) * 3_600_000).toISOString(),
            votes: [],
          }
        : undefined;

      if (input.threadRoot) {
        // A reply. Normalize to the root (Slack-style: replying to a reply is
        // replying to its thread) — threads stay flat by construction.
        const root = await this.resolveRoot(spaceId, input.threadRoot);
        const offset = await this.k.nextOffset(spaceId);
        const id = this.k.ulid();
        const message: Message = {
          id,
          spaceId,
          threadRoot: root.id,
          author,
          body: input.body,
          ...(input.summary ? { summary: input.summary } : {}),
          postedAt: at,
          offset,
          replyCount: 0,
          replyAuthors: [],
          reactions: [],
          ...(poll ? { poll } : {}),
          ...(raising && opts.approval ? { approval: this.invocations!.approvalFor(raising, id, opts.approval.request, opts.approval.action) } : {}),
          ...(opts.calendarEntry ? { calendarEntry: opts.calendarEntry } : {}),
          ...(opts.task ? { task: opts.task } : {}),
          ...(opts.chartProposal ? { chartProposal: opts.chartProposal(id) } : {}),
          ...(opts.browserLogin ? { browserLogin: opts.browserLogin } : {}),
          ...(input.peopleOnly ? { peopleOnly: true as const } : {}),
          ...(secrets ? { secrets: secrets.card } : {}),
          ...(opts.slack ? { slackSource: opts.slack.source } : {}),
          ...stampFields(stamps),
        };
        await this.k.store.appendMessage(message);
        batch.written.push(message);
        await this.sealSecrets(message, secrets);
        if (raising && message.approval) await this.invocations!.raiseWithin(raising, message.approval, outbox);
        await this.k.store.refreshReplyStats(spaceId, root.id);
        await this.k.append(spaceId, offset, at, { type: 'message', message });
        // Read state (2026-09-09), the provisional follow rules: replying
        // follows the thread, and a root's author follows it from the first
        // reply on (lazily — a reply-less root holds no row). The replier's
        // mark advances to the reply (posting reads). Direct acts only: an
        // agent's 3am reply must not read as you having seen the thread.
        // Since 2026-12-07 "follows" is the bell, and replying in a thread
        // you unfollowed brings it back (setThreadFollowing clears the unfollow).
        if (author.actingMode === 'direct') {
          await this.k.store.setThreadFollowing(spaceId, root.id, ctx.memberId, true, at);
          await this.k.store.advanceThreadReadMark(spaceId, root.id, ctx.memberId, offset, at);
        }
        if (root.author.memberId !== ctx.memberId && !(await this.k.store.getThreadReadMark(spaceId, root.id, root.author.memberId))) {
          await this.k.store.setThreadFollowing(spaceId, root.id, root.author.memberId, true, at);
          await this.k.store.advanceThreadReadMark(spaceId, root.id, root.author.memberId, root.offset, at);
        }
        await this.followMentioned(spaceId, root.id, stamps, ctx.memberId, at);
        // Gmail semantics: activity returns an archived topic to the rail.
        const topic = await this.k.store.getTopicByRoot(spaceId, root.id);
        if (topic?.archived) {
          const revived: Topic = { ...topic, archived: false };
          await this.k.store.putTopic(revived);
          await this.k.append(spaceId, offset + 1, at, { type: 'topic', topic: revived, action: 'unarchived', by: author });
        } else if (root.archived) {
          // The same rule for a plain archived thread (2026-11-03).
          await this.k.store.setThreadArchived(spaceId, root.id, false);
          await this.k.append(spaceId, offset + 1, at, { type: 'thread_archive', rootMessageId: root.id, action: 'unarchived', by: author });
        }
        return invoke(message);
      }

      // A new root in the stream. Never a container — createTopic is the
      // deliberate ceremony.
      if (input.anchorChangeSetId) {
        const anchor = await this.k.store.getChangeSet(spaceId, input.anchorChangeSetId);
        if (!anchor) throw new HarborError('invalid_request', 'anchorChangeSetId does not exist in this space');
      }
      const offset = await this.k.nextOffset(spaceId);
      const id = this.k.ulid();
      const message: Message = {
        id,
        spaceId,
        author,
        body: input.body,
        ...(input.summary ? { summary: input.summary } : {}),
        postedAt: at,
        offset,
        replyCount: 0,
        replyAuthors: [],
        ...(input.anchorChangeSetId ? { anchorChangeSetId: input.anchorChangeSetId } : {}),
        reactions: [],
        ...(poll ? { poll } : {}),
        ...(opts.calendarEntry ? { calendarEntry: opts.calendarEntry } : {}),
        ...(opts.task ? { task: opts.task } : {}),
        ...(opts.chartProposal ? { chartProposal: opts.chartProposal(id) } : {}),
        // A root, too, since an unaddressed root can reach a space's agent (2026-12-02, Invocations.followedUp).
        ...(input.peopleOnly ? { peopleOnly: true as const } : {}),
        ...(secrets ? { secrets: secrets.card } : {}),
        ...(input.session ? { session: input.session } : {}),
        ...(opts.slack ? { slackSource: opts.slack.source } : {}),
        ...stampFields(stamps),
      };
      await this.k.store.appendMessage(message);
      batch.written.push(message);
      await this.sealSecrets(message, secrets);
      await this.k.append(spaceId, offset, at, { type: 'message', message });
      // Posting directly reads the stream up to your own message (read state, 2026-09-09).
      if (author.actingMode === 'direct') await this.k.store.advanceStreamReadMark(spaceId, ctx.memberId, offset, at);
      await this.followMentioned(spaceId, message.id, stamps, ctx.memberId, at);
      return invoke(message);
    }
  }

  /**
   * The secrets a new message hands over, checked before anything is written
   * (2026-11-04, "secrets card" in Main): its readers are the members it
   * mentions, and in a DM the others in it, fixed now so an edit adds no one;
   * @here and a follow-up's agent are not readers. Names are unique, the
   * Harbor can seal, and no value is in the text everyone reads.
   */
  private async secretsFor(
    ctx: ActorCtx,
    space: Space,
    input: NewMessage,
    mentions: readonly string[],
  ): Promise<{ card: MessageSecrets; values: NonNullable<NewMessage['secrets']> } | undefined> {
    const values = input.secrets ?? [];
    if (values.length === 0) return undefined;
    assertSealingConfigured();
    const names = values.map((x) => x.name);
    const twice = names.find((name, i) => names.indexOf(name) !== i);
    if (twice) throw new HarborError('invalid_request', `${twice} is in the message twice`);
    const ids = new Set([...mentions, ...(space.kind === 'direct' ? space.participants ?? [] : [])]);
    ids.delete(ctx.memberId);
    const readers: Member[] = [];
    for (const id of ids) {
      const member = await this.k.store.getMember(id);
      if (member && (await this.k.store.getMembership(space.id, id))) readers.push(member);
    }
    enforce(canHandSecrets(ctx.memberId, readers));
    for (const secret of values) {
      if (input.body.includes(secret.value) || input.summary?.includes(secret.value)) {
        throw new HarborError('invalid_request', `the message's text contains the value of ${secret.name}: take it out, so only its readers see it`);
      }
    }
    return { card: { names, readers: readers.map((m) => m.id) }, values };
  }

  /** Seals each value apart from the message row and the log, bound to its message and name. */
  private async sealSecrets(message: Message, secrets: { values: NonNullable<NewMessage['secrets']> } | undefined): Promise<void> {
    if (!secrets) return;
    await this.k.store.putMessageSecrets(
      message.spaceId,
      message.id,
      secrets.values.map((x) => ({ name: x.name, sealed: seal(x.value, message.spaceId, secretBinding(message.id, x.name)) })),
    );
  }

  /**
   * A secret a message handed the caller (2026-11-04): only its readers read
   * it, and only while they can read the space and the message stands.
   */
  async readMessageSecret(ctx: ActorCtx, spaceId: string, messageId: string, name: string): Promise<string> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const message = await this.k.store.getMessage(spaceId, messageId);
    enforce(canReadSecret(ctx.memberId, message?.secrets, name));
    const sealed = await this.k.store.getMessageSecret(spaceId, messageId, name);
    if (!sealed) throw new HarborError('not_found', 'no such secret for you');
    return unseal(sealed, spaceId, secretBinding(messageId, name));
  }

  /**
   * The deliberate ceremony (spec §7): annotate a thread with a stated goal.
   * Promote (rootMessageId) inserts one row and cannot touch a message; from
   * scratch (body) posts the root first — nothing is born outside the stream.
   */
  async createTopic(
    ctx: ActorCtx,
    spaceId: string,
    input: CreateTopicInput,
  ): Promise<{ topic: Topic; rootMessage: Message }> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const at = this.k.now();

      let root: Message;
      let offset = await this.k.nextOffset(spaceId);
      if (input.rootMessageId) {
        const message = await this.k.store.getMessage(spaceId, input.rootMessageId);
        if (!message) throw new HarborError('not_found', 'no such message');
        if (message.threadRoot !== undefined) {
          throw new HarborError('invalid_request', `this is a reply — promote the thread's root (${message.threadRoot})`);
        }
        const claimed = await this.k.store.getTopicByRoot(spaceId, message.id);
        if (claimed) {
          throw new HarborError('invalid_request', `this thread already has a topic (${claimed.id})`);
        }
        // A discussion is never a session (2026-11-05): one is kept, the other ends.
        if (message.session) throw new HarborError('invalid_request', 'this thread is a session — unmark it with setSession before naming it');
        root = message;
        // One archive flag per thread (2026-11-03): naming an archived plain
        // thread is deliberate attention, so it comes back active, like a reply.
        if (root.archived) {
          await this.k.store.setThreadArchived(spaceId, root.id, false);
          await this.k.append(spaceId, offset, at, { type: 'thread_archive', rootMessageId: root.id, action: 'unarchived', by });
          offset += 1;
          const { archived: _cleared, ...active } = root;
          root = active;
        }
      } else {
        const stamps = await this.stampsFor(spaceId, input.body!);
        root = {
          id: this.k.ulid(),
          spaceId,
          author: by,
          body: input.body!,
          postedAt: at,
          offset,
          replyCount: 0,
          replyAuthors: [],
          reactions: [],
          ...stampFields(stamps),
        };
        await this.k.store.appendMessage(root);
        await this.k.append(spaceId, offset, at, { type: 'message', message: root });
        if (by.actingMode === 'direct') await this.k.store.advanceStreamReadMark(spaceId, ctx.memberId, root.offset, at);
        await this.followMentioned(spaceId, root.id, stamps, ctx.memberId, at);
        offset += 1;
      }

      // The file the discussion is about, checked before anything is
      // written: a bad id refuses the whole ceremony (no half-born topic).
      const document = input.documentAssetId !== undefined ? await this.assets.requireLiveAsset(spaceId, input.documentAssetId) : undefined;

      const topic: Topic = {
        id: this.k.ulid(),
        spaceId,
        rootMessageId: root.id,
        title: input.title,
        createdBy: by,
        createdAt: at,
        archived: false,
        ...(document ? { documentAssetId: document.id } : {}),
      };
      await this.k.store.putTopic(topic);
      if (document) await this.k.store.setTopicDocument(spaceId, topic.id, document.id);
      await this.k.append(spaceId, offset, at, { type: 'topic', topic, action: 'created', by });
      return { topic, rootMessage: root };
    });
  }

  /**
   * The edit itself: row + stored event rewritten (the sanctioned in-place
   * rewrite), stamps re-derived, one message_edited event. Shared by
   * editMessage and the mentions backfill, which edits AS the author. The
   * caller holds the space lock.
   */
  private async applyEdit(
    spaceId: string,
    message: Message,
    body: string,
    stamps: MentionStamps,
    by: Attribution,
    at: string,
    summary: string | undefined,
  ): Promise<Message> {
    await this.k.store.markMessageEdited(spaceId, message.id, body, at, stamps, summary);
    await this.k.appendNext(spaceId, at, {
      type: 'message_edited',
      edit: {
        spaceId,
        messageId: message.id,
        ...threadRootOf(message),
        body,
        ...(summary ? { summary } : {}),
        by,
        at,
        ...stampFields(stamps),
      },
    });
    const { summary: _was, ...rest } = message;
    return { ...rest, body, ...(summary ? { summary } : {}), editedAt: at, ...stampFields(stamps) };
  }

  /**
   * The mentions backfill (2026-09-10, a dogfood decision): the pre-token
   * spelling — "@<memberId>", bare "@here" / "@rowboat" — becomes mention
   * tokens through the ORDINARY edit path, attributed to the author, so the
   * log shows an edit by them and the "(edited)" mark appears; titles go
   * through retitle the same way. Rows that carry tokens but stale stamps
   * are restamped in place (derived data, no event). Idempotent: a second
   * run finds nothing — and a ledger row makes it run ONCE per org, so a
   * later bare "@<id>" typed as prose is never rewritten behind the author.
   * Runs at boot, per org, before the faces serve.
   */
  async migrateMentions(opts: { force?: boolean } = {}): Promise<{ messages: number; titles: number; restamped: number }> {
    const out = { messages: 0, titles: 0, restamped: 0 };
    if (!opts.force && (await this.k.store.backfillDone('017-mentions'))) return out;
    const names = new Map((await this.k.store.listAllMembers()).map((m) => [m.id, m.displayName]));
    for (const space of await this.k.store.listAllSpaces()) {
      await this.k.locked(space.id, async () => {
        for (const m of await this.k.store.listMessagesBySpace(space.id)) {
          if (m.deletedAt) continue;
          // A poll's body is its immutable fallback rendering — left alone.
          const body = m.poll ? m.body : legacyToTokens(m.body, names);
          if (body !== m.body) {
            await this.applyEdit(space.id, m, body, await this.stampsFor(space.id, body), m.author, this.k.now(), m.summary);
            out.messages += 1;
            continue;
          }
          const stamps = await this.stampsFor(space.id, m.body);
          if (!stampsEqual(stamps, stampsOf(m))) {
            await this.k.store.restampMessage(space.id, m.id, stamps);
            out.restamped += 1;
          }
        }
        for (const t of await this.k.store.listTopics(space.id, true)) {
          const title = legacyToTokens(t.title, names);
          if (title === t.title) continue;
          const updated: Topic = { ...t, title };
          await this.k.store.putTopic(updated);
          const at = this.k.now();
          await this.k.appendNext(space.id, at, { type: 'topic', topic: updated, action: 'retitled', by: t.createdBy });
          out.titles += 1;
        }
      });
    }
    await this.k.store.markBackfillDone('017-mentions', this.k.now());
    if (out.messages || out.titles || out.restamped) {
      console.log(`[harbor] mentions backfill: ${out.messages} messages rewritten, ${out.titles} titles, ${out.restamped} restamped`);
    }
    return out;
  }

  /**
   * Author-only tombstone (spec §4: the content plane is role-flat, so
   * deleter == author — admins moderate membership, never content). The body
   * is redacted everywhere it lives, message row and stored message event
   * alike, and a message_deleted event narrates; the row itself stays so
   * threads anchored to the message keep their parent. Re-deleting is an
   * idempotent 200 no-op with no event, like reaction toggles.
   */
  async deleteMessage(
    ctx: ActorCtx,
    spaceId: string,
    messageId: string,
    input: DeleteMessageInput,
  ): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const message = await this.k.store.getMessage(spaceId, messageId);
      if (!message) throw new HarborError('not_found', 'no such message');
      const actor = await this.k.store.getMember(ctx.memberId);
      enforce(canDeleteMessage(actor!, message, await this.k.store.getMember(message.author.memberId)));
      if (message.deletedAt) return this.foldLive(spaceId, message);

      const at = this.k.now();
      await this.k.store.markMessageDeleted(spaceId, messageId, at);
      // The tombstone stays a row (threads anchored under it survive) but a
      // deleted reply stops counting toward its root's chip. lastReplyAt is
      // deliberately untouched — deleting must not resurface or reorder.
      if (message.threadRoot !== undefined) {
        await this.k.store.refreshReplyStats(spaceId, message.threadRoot);
      }
      await this.k.appendNext(spaceId, at, {
        type: 'message_deleted',
        deletion: {
          spaceId,
          messageId,
          ...threadRootOf(message),
          by,
          at,
        },
      });
      // A poll is content: redacted with the body (the store already dropped it). A tombstone addresses nobody.
      const { poll: _poll, approval: _approval, calendarEntry: _calendarEntry, task: _task, chartProposal: _chartProposal, browserLogin: _browserLogin, summary: _summary, ...rest } = message;
      return this.foldLive(spaceId, { ...rest, body: '', deletedAt: at, mentions: [], mentionsHere: false, mentionsRowboat: false });
    });
  }

  /**
   * Author-only body rewrite (spec §4 posture shared with deletion: the
   * content plane is role-flat, so editor == author). The body is replaced
   * everywhere it lives — message row and stored message event — and a
   * message_edited event narrates. Tombstones refuse; an identical body is
   * an idempotent 200 no-op with no event. Activity is not bumped.
   */
  async editMessage(
    ctx: ActorCtx,
    spaceId: string,
    messageId: string,
    input: EditMessageInput,
  ): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    const stamps = await this.stampsFor(spaceId, input.body);
    let edited: Message | undefined;
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const message = await this.k.store.getMessage(spaceId, messageId);
      if (!message) throw new HarborError('not_found', 'no such message');
      enforce(isAuthor(ctx, message, 'edit a message'));
      if (message.deletedAt) throw new HarborError('invalid_request', 'cannot edit a deleted message');
      // The Discord posture: a poll message is immutable once posted — its
      // body is the poll's fallback rendering, and votes were cast on it.
      if (message.author.slack) throw new HarborError('invalid_request', 'Imported history cannot be edited');
      if (message.poll) throw new HarborError('invalid_request', 'poll messages cannot be edited');
      // A calendar entry's card is Harbor's text for the entry (2026-11-28): the entry changes, and its thread says so.
      if (message.calendarEntry) throw new HarborError('invalid_request', "a calendar entry's card cannot be edited: change the entry");
      // A task's card is Harbor's text for the task (2026-12-01), as an entry's card is.
      if (message.task) throw new HarborError('invalid_request', "a task's card cannot be edited: change the task");
      if (message.chartProposal) throw new HarborError('invalid_request', "a chart proposal's card cannot be edited: propose again");
      if (message.browserLogin) throw new HarborError('invalid_request', "a sign-in card cannot be edited");
      // The summary (2026-10-25): left out = kept, null = removed.
      const summary = input.summary === undefined ? message.summary : (input.summary ?? undefined);
      if (message.body === input.body && message.summary === summary) return this.foldLive(spaceId, message);

      const at = this.k.now();
      edited = await this.applyEdit(spaceId, message, input.body, stamps, by, at, summary);
      // A newly mentioned member follows the thread from the edit on.
      await this.followMentioned(spaceId, message.threadRoot ?? message.id, stamps, ctx.memberId, at);
      return this.foldLive(spaceId, edited);
    });
    // An edit's links get their cards as a post's do, once it commits (2026-12-20).
    if (edited) this.cards?.warm([edited]);
    return result;
  }

  /**
   * Toggle a reaction (Slack semantics): any member, any message in the
   * space, one per (member, emoji). Re-adding what exists / removing what
   * doesn't is an idempotent no-op — no write, no event. Returns the message
   * with reactions folded so the caller can render without the live frame.
   */
  async reactToMessage(ctx: ActorCtx, spaceId: string, messageId: string, input: ReactInput): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const message = await this.k.store.getMessage(spaceId, messageId);
      if (!message) throw new HarborError('not_found', 'no such message');
      if (message.deletedAt && input.action === 'add') {
        // Removes stay legal so people can clean up reactions left on a tombstone.
        throw new HarborError('invalid_request', 'cannot react to a deleted message');
      }
      const existing = await this.k.store.getReaction(spaceId, messageId, input.emoji, ctx.memberId);
      const at = this.k.now();

      const reaction = {
        spaceId,
        messageId,
        ...threadRootOf(message),
        emoji: input.emoji,
        by,
        at,
      };
      if (input.action === 'add' && !existing) {
        const offset = await this.k.nextOffset(spaceId);
        await this.k.store.putReaction({ spaceId, messageId, emoji: input.emoji, by, at, offset });
        await this.k.append(spaceId, offset, at, { type: 'reaction', reaction, action: 'added' });
      } else if (input.action === 'remove' && existing) {
        await this.k.store.deleteReaction(spaceId, messageId, input.emoji, ctx.memberId);
        await this.k.appendNext(spaceId, at, { type: 'reaction', reaction, action: 'removed' });
      }

      return this.foldLive(spaceId, message);
    });
  }

  /**
   * Toggle a vote on a poll answer — reaction semantics (per-(member, answer),
   * idempotent no-ops), plus the single-select rule: adding while another
   * answer holds this member's vote MOVES it (remove-then-add, two events,
   * one lock). Closed polls and tombstones refuse. Any acting mode may vote
   * (parity, 2026-09-09): a vote cast by a member's agent IS that member's
   * vote — attribution records how it happened, never who else.
   */
  async votePoll(ctx: ActorCtx, spaceId: string, messageId: string, input: VotePollInput): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const message = await this.k.store.getMessage(spaceId, messageId);
      if (!message) throw new HarborError('not_found', 'no such message');
      const poll = message.poll;
      if (!poll || message.deletedAt) throw new HarborError('invalid_request', 'no poll on this message');
      const at = this.k.now();
      // Lazy expiry: both close states end voting; ISO-8601 UTC compares lexically.
      if (poll.endedAt || poll.expiresAt <= at) throw new HarborError('invalid_request', 'the poll has ended');
      if (!poll.answers.some((a) => a.id === input.answerId)) {
        throw new HarborError('invalid_request', 'no such answer');
      }
      const existing = await this.k.store.getPollVote(spaceId, messageId, input.answerId, ctx.memberId);

      if (input.action === 'add' && !existing) {
        if (!poll.allowMultiselect) {
          const mine = (await this.k.store.listPollVotesByMessage(spaceId, messageId)).filter(
            (v) => v.by.memberId === ctx.memberId,
          );
          for (const v of mine) {
            await this.k.store.deletePollVote(spaceId, messageId, v.answerId, ctx.memberId);
            const offset = await this.k.nextOffset(spaceId);
            await this.k.append(spaceId, offset, at, {
              type: 'poll_vote',
              vote: { spaceId, ...threadRootOf(message), messageId, answerId: v.answerId, by, at },
              action: 'removed',
            });
          }
        }
        await this.k.store.putPollVote({ spaceId, messageId, answerId: input.answerId, by, at });
        const offset = await this.k.nextOffset(spaceId);
        await this.k.append(spaceId, offset, at, {
          type: 'poll_vote',
          vote: { spaceId, ...threadRootOf(message), messageId, answerId: input.answerId, by, at },
          action: 'added',
        });
      } else if (input.action === 'remove' && existing) {
        await this.k.store.deletePollVote(spaceId, messageId, input.answerId, ctx.memberId);
        await this.k.appendNext(spaceId, at, {
          type: 'poll_vote',
          vote: { spaceId, ...threadRootOf(message), messageId, answerId: input.answerId, by, at },
          action: 'removed',
        });
      }

      return this.foldLive(spaceId, message);
    });
  }

  /**
   * End a poll early — author-only, deletion's posture (any acting mode:
   * the author's agent counts as the author). Ending an already-
   * closed poll (early-ended or naturally expired) is an idempotent no-op
   * with no event; natural expiry itself never calls this.
   */
  async endPoll(ctx: ActorCtx, spaceId: string, messageId: string, input: EndPollInput): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    // Same line as voting (parity, 2026-09-09): the author's agent counts as
    // the author — the author-only check below is on memberId, not mode.
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const message = await this.k.store.getMessage(spaceId, messageId);
      if (!message) throw new HarborError('not_found', 'no such message');
      const poll = message.poll;
      if (!poll || message.deletedAt) throw new HarborError('invalid_request', 'no poll on this message');
      enforce(isAuthor(ctx, message, 'end a poll'));
      const at = this.k.now();
      if (poll.endedAt || poll.expiresAt <= at) return this.foldLive(spaceId, message);

      await this.k.store.markPollEnded(spaceId, messageId, at);
      await this.k.appendNext(spaceId, at, {
        type: 'poll_ended',
        end: { spaceId, ...threadRootOf(message), messageId, by, at },
      });
      return this.foldLive(spaceId, { ...message, poll: { ...poll, endedAt: at } });
    });
  }

  /**
   * Archive or unarchive a plain thread (2026-11-03, "archive threads" in
   * Main) without naming it. A discussion keeps its archive on the topic row,
   * so a root with one is refused here: one flag per thread.
   */
  async archiveThread(ctx: ActorCtx, spaceId: string, rootMessageId: string, input: ArchiveThreadInput): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const root = await this.k.store.getMessage(spaceId, rootMessageId);
      if (!root) throw new HarborError('not_found', 'no such message');
      if (root.threadRoot !== undefined) {
        throw new HarborError('invalid_request', `this is a reply — archive the thread's root (${root.threadRoot})`);
      }
      const topic = await this.k.store.getTopicByRoot(spaceId, root.id);
      if (topic) throw new HarborError('invalid_request', `this thread has a topic — archive it with manageTopic (${topic.id})`);
      if ((root.archived ?? false) === input.archived) return this.foldLive(spaceId, root); // idempotent, no event
      await this.k.store.setThreadArchived(spaceId, root.id, input.archived);
      await this.k.appendNext(spaceId, this.k.now(), {
        type: 'thread_archive',
        rootMessageId: root.id,
        action: input.archived ? 'archived' : 'unarchived',
        by,
      });
      const { archived: _was, ...rest } = root;
      return this.foldLive(spaceId, input.archived ? { ...rest, archived: true } : rest);
    });
  }

  /**
   * Mark a thread as a session, retitle it, or unmark it (2026-11-05,
   * "coding session: threads" in Main). The mark sits on the root like the
   * archive flag; a discussion is never a session, so a root with a topic is
   * refused. Ending a session is archiveThread.
   */
  async setSession(ctx: ActorCtx, spaceId: string, rootMessageId: string, input: SetSessionInput): Promise<Message> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const root = await this.k.store.getMessage(spaceId, rootMessageId);
      if (!root || root.deletedAt) throw new HarborError('not_found', 'no such message');
      if (root.threadRoot !== undefined) {
        throw new HarborError('invalid_request', `this is a reply — mark the thread's root (${root.threadRoot})`);
      }
      const topic = await this.k.store.getTopicByRoot(spaceId, root.id);
      if (topic) throw new HarborError('invalid_request', `this thread has a topic, and a discussion is never a session (${topic.id})`);
      // A retitle that names no kind keeps the one the root has (2026-12-24): set_session takes a title only,
      // and an agent renaming a huddle's thread must not make it a plain session. Unmarking clears both.
      const kind = input.session ? (input.session.kind ?? root.session?.kind) : undefined;
      const next: SessionMark | null = input.session ? { title: input.session.title, ...(kind ? { kind } : {}) } : null;
      if ((root.session?.title ?? null) === (next?.title ?? null) && root.session?.kind === next?.kind) return this.foldLive(spaceId, root); // idempotent, no event
      await this.k.store.setThreadSession(spaceId, root.id, next);
      await this.k.appendNext(spaceId, this.k.now(), { type: 'thread_session', rootMessageId: root.id, session: next, by });
      const { session: _was, ...rest } = root;
      return this.foldLive(spaceId, next ? { ...rest, session: next } : rest);
    });
  }

  async listArchivedThreads(ctx: ActorCtx, spaceId: string): Promise<Message[]> {
    await this.k.requireReadableSpace(ctx, spaceId);
    return this.foldPage(spaceId, await this.k.store.listArchivedRoots(spaceId));
  }

  /**
   * One-row lifecycle ops on the annotation — none can touch a message.
   * Retitle/archive/unarchive update the row; remove deletes it ("convert
   * back to thread") and the conversation never knew. Every act narrates on
   * the log with its actor, so threads can render attributed lifecycle lines.
   */
  async manageTopic(ctx: ActorCtx, spaceId: string, topicId: string, action: ManageTopicAction): Promise<Topic> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, action);

    return this.k.lockedAs(ctx, spaceId, async () => {
      const topic = await this.k.store.getTopic(spaceId, topicId);
      if (!topic) throw new HarborError('not_found', 'no such topic');
      const at = this.k.now();

      switch (action.action) {
        case 'retitle': {
          if (topic.title === action.title) return topic; // idempotent, no event
          const updated: Topic = { ...topic, title: action.title };
          await this.k.store.putTopic(updated);
          const offset = await this.k.nextOffset(spaceId);
          await this.k.append(spaceId, offset, at, { type: 'topic', topic: updated, action: 'retitled', by });
          return updated;
        }
        case 'archive':
        case 'unarchive': {
          const archived = action.action === 'archive';
          if (topic.archived === archived) return topic; // idempotent, no event
          const updated: Topic = { ...topic, archived };
          await this.k.store.putTopic(updated);
          const offset = await this.k.nextOffset(spaceId);
          await this.k.append(spaceId, offset, at, { type: 'topic', topic: updated, action: action.action === 'archive' ? 'archived' : 'unarchived', by });
          return updated;
        }
        case 'remove': {
          await this.k.store.deleteTopic(spaceId, topicId);
          const removal: TopicRemoval = { spaceId, topicId, rootMessageId: topic.rootMessageId, by, at };
          const offset = await this.k.nextOffset(spaceId);
          await this.k.append(spaceId, offset, at, { type: 'topic_removed', removal });
          return topic;
        }
        case 'attach_document': {
          const asset = await this.assets.requireLiveAsset(spaceId, action.assetId);
          if (topic.documentAssetId === asset.id) return topic; // idempotent, no event
          await this.k.store.setTopicDocument(spaceId, topicId, asset.id);
          const updated: Topic = { ...topic, documentAssetId: asset.id };
          const offset = await this.k.nextOffset(spaceId);
          await this.k.append(spaceId, offset, at, { type: 'topic', topic: updated, action: 'document_attached', by });
          return updated;
        }
        case 'detach_document': {
          if (topic.documentAssetId === undefined) return topic; // idempotent, no event
          await this.k.store.setTopicDocument(spaceId, topicId, null);
          const { documentAssetId: _gone, ...rest } = topic;
          const updated: Topic = rest;
          await this.k.appendNext(spaceId, at, { type: 'topic', topic: updated, action: 'document_detached', by });
          return updated;
        }
      }
    });
  }

  /**
   * Space search (protocol search.ts): three categorized top-N lists over one
   * pair of GIN-backed store calls per kind. Member names are resolved here —
   * not in the store — so mention expansion (search.ts) always sees the
   * CURRENT roster: renames are correct on the very next query. Structure
   * (which thread a hit lives in, which topic annotates it) is joined at
   * query time, never copied into any index.
   *
   * Without a `spaceId` it is the org's search (2026-12-10): every space and
   * DM the caller is a member of here, archived ones included; an open space
   * they only browse is searched by naming it. Names resolve against the org
   * roster then, since a filter's person may be in any of those spaces.
   */
  async search(
    ctx: ActorCtx,
    spaceId: string | undefined,
    rawQuery: string,
    opts?: { kinds?: SearchKind[]; limit?: number },
  ): Promise<SearchResults> {
    let scope: SearchScope;
    let roster: Member[];
    if (spaceId !== undefined) {
      await this.k.requireReadableSpace(ctx, spaceId);
      scope = { spaceId };
      roster = await this.k.store.listSpaceMembers(spaceId);
    } else {
      await this.k.requireOrgMember(ctx);
      scope = { memberId: ctx.memberId };
      roster = await this.k.rosterFor(ctx.memberId); // a guest's filters name only people they can see (2026-12-10)
    }
    const limit = Math.min(opts?.limit ?? 10, 50);
    const kinds = new Set<SearchKind>(opts?.kinds ?? ['messages', 'topics', 'assets', 'threads']);

    const query = parseSearchQuery(rawQuery, roster, ctx.memberId);

    const empty: SearchResults = {
      messages: [],
      topics: [],
      assets: [],
      threads: [],
      truncated: { messages: false, topics: false, assets: false, threads: false },
    };
    if (query.terms.length === 0 && !query.filtered) return empty;
    const results = empty;
    // A filter is about messages (search.ts SearchFilters): who wrote one,
    // whom it mentions, its thread, its links. Discussions and files have
    // none of those, so a filtered query searches messages alone.
    if (query.filtered) {
      kinds.delete('topics');
      kinds.delete('assets');
    }

    if (kinds.has('messages')) {
      // limit+1 detects truncation without a count query.
      const rows = await this.k.store.searchMessages(scope, query, limit + 1);
      results.truncated.messages = rows.length > limit;
      // Keyed by space and root: hits may come from several spaces.
      const titleByRoot = new Map<string, string | null>();
      for (const { message, snippet } of rows.slice(0, limit)) {
        const rootId = message.threadRoot ?? message.id;
        const rootKey = `${message.spaceId}/${rootId}`;
        if (!titleByRoot.has(rootKey)) {
          const topic = await this.k.store.getTopicByRoot(message.spaceId, rootId);
          titleByRoot.set(rootKey, topic?.title ?? null);
        }
        const topicTitle = titleByRoot.get(rootKey) ?? undefined;
        results.messages.push({
          spaceId: message.spaceId,
          messageId: message.id,
          threadRootId: rootId,
          ...(topicTitle !== undefined ? { topicTitle } : {}),
          author: message.author,
          snippet,
          postedAt: message.postedAt,
          offset: message.offset,
        });
      }
    }
    if (kinds.has('topics')) {
      const rows = await this.k.store.searchTopics(scope, query, limit + 1);
      results.truncated.topics = rows.length > limit;
      results.topics = rows.slice(0, limit).map((topic) => ({ topic }));
    }
    if (kinds.has('assets')) {
      const rows = await this.k.store.searchAssets(scope, query, limit + 1);
      results.truncated.assets = rows.length > limit;
      results.assets = rows.slice(0, limit).map(({ spaceId: hitSpaceId, record, snippet }) => {
        const { state: _live, ...asset } = this.assets.toAsset(record);
        return { spaceId: hitSpaceId, ...asset, ...(snippet !== undefined ? { snippet } : {}) };
      });
    }
    // Threads (2026-12-11): one result per thread, named by its discussion's
    // title, else its session's; the newest matching message rides along.
    if (kinds.has('threads')) {
      const rows = await this.k.store.searchThreads(scope, query, limit + 1);
      results.truncated.threads = rows.length > limit;
      for (const { root, matches, bestId, titleMatch, at } of rows.slice(0, limit)) {
        const topic = await this.k.store.getTopicByRoot(root.spaceId, root.id);
        const title = topic?.title ?? root.session?.title;
        const best = bestId === undefined ? undefined
          : bestId === root.id ? root
            : await this.k.store.getMessage(root.spaceId, bestId);
        results.threads.push({
          spaceId: root.spaceId,
          threadRootId: root.id,
          ...(title !== undefined ? { title } : {}),
          titleMatch,
          ...(root.deletedAt === undefined && root.body ? { rootText: root.body.slice(0, 280) } : {}),
          replyCount: root.replyCount,
          participants: [...new Set([root.author.memberId, ...root.replyAuthors])],
          matches,
          ...(best ? {
            hit: {
              spaceId: best.spaceId,
              messageId: best.id,
              threadRootId: root.id,
              ...(topic ? { topicTitle: topic.title } : {}),
              author: best.author,
              snippet: snippetAround(best.body, query),
              postedAt: best.postedAt,
              offset: best.offset,
            },
          } : {}),
          at,
        });
      }
    }
    return results;
  }
}

/** A topic listing's activity stamp: the newest reply, else the root's post. */
function activityOf(root: Message | undefined, topic: Topic): string {
  return root?.lastReplyAt ?? root?.postedAt ?? topic.createdAt;
}

/** Stored rows (oldest first) → groups in ANSWER order (a poll's order is fixed); voteless answers are omitted. */
function foldPollVotes(poll: Poll, votes: StoredPollVote[]): Poll {
  const groups = new Map<number, string[]>();
  for (const v of votes) {
    const members = groups.get(v.answerId) ?? [];
    if (!members.includes(v.by.memberId)) members.push(v.by.memberId);
    groups.set(v.answerId, members);
  }
  return {
    ...poll,
    votes: poll.answers
      .filter((a) => groups.has(a.id))
      .map((a) => ({ answerId: a.id, memberIds: groups.get(a.id)! })),
  };
}

/** Stored rows (oldest first) → display groups: emojis in first-reacted order, members likewise. */
function foldReactions(reactions: StoredReaction[]): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const r of reactions) {
    const group = groups.get(r.emoji) ?? { emoji: r.emoji, memberIds: [], lastOffset: 0 };
    if (!group.memberIds.includes(r.by.memberId)) group.memberIds.push(r.by.memberId);
    group.lastOffset = Math.max(group.lastOffset ?? 0, r.offset);
    groups.set(r.emoji, group);
  }
  return [...groups.values()];
}

/**
 * What a message's sealed secret is bound to beside its space (sealing.ts): a
 * value copied to another message or name does not open. Space ids are
 * global, so the space stands in for the org (2026-11-04).
 */
function secretBinding(messageId: string, name: string): string {
  return `message-secret:${messageId}:${name}`;
}
