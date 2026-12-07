import type { ActivityItem, ActivityKind, ActivityPage, InvocationState, Routes, ThreadFollowState, ThreadListing, ThreadStatus } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import type { Feed } from './feed.js';
import { Kernel, type ActorCtx } from './kernel.js';
import type { Spaces } from './spaces.js';

// Per-member cursors the org owns (read marks, follows), the unread snapshot,
// Activity, and mark-everything-read (the read-state arc, 2026-09-09).

export type MarkReadInput = z.infer<Routes['markRead']['request']>;

export type UnreadSnapshot = z.infer<Routes['unread']['response']>;

const DEFAULT_ACTIVITY_PAGE = 30;

/** A thread mark's follow and bell as the one state the wire carries (2026-12-07); no row = followed. */
export function followStateOf(mark: { following: boolean; unfollowed: boolean } | undefined): ThreadFollowState {
  if (!mark) return 'followed';
  if (mark.unfollowed) return 'unfollowed';
  return mark.following ? 'notify' : 'followed';
}

/** How many of a member's threads the cross-space list carries (newest activity first). */
const MY_THREADS_LIMIT = 200;

// The activity cursor: the last item's instant and id, joined on a character
// neither contains (ISO instants and item ids are both `~`-free).
function encodeActivityCursor(row: { at: string; id: string }): string {
  return `${row.at}~${row.id}`;
}

function decodeActivityCursor(cursor: string): { at: string; id: string } {
  const i = cursor.indexOf('~');
  if (i <= 0 || i === cursor.length - 1) throw new HarborError('invalid_request', 'malformed activity cursor');
  return { at: cursor.slice(0, i), id: cursor.slice(i + 1) };
}

export class ReadState {
  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
  ) {}

  // --- read state ------------------------------------------------------------
  // Per-member cursors the org owns (read state, 2026-09-09) so every device
  // agrees. Offsets, never timestamps. Never on the log: a mark is private
  // member state, not a space fact — the member's other connections learn by
  // an ephemeral read_mark frame, and a reconnecting client refetches unread().

  /**
   * Advance the stream mark, or a thread's mark. Monotone; past head refuses.
   * A thread mark is recorded whether or not the member follows the thread
   * (2026-09-11): reading is what clears an Activity row, and @here in a
   * thread, a DM thread you never replied in, or a thread you unfollowed can
   * all put one there — following only governs badges and notifications.
   */
  async markRead(ctx: ActorCtx, spaceId: string, input: MarkReadInput): Promise<{ readOffset: number }> {
    await this.k.requireMember(ctx, spaceId);
    const head = await this.k.store.head(spaceId);
    if (input.offset > head) {
      throw new HarborError('invalid_request', `offset ${input.offset} is past the space's head (${head})`);
    }
    const at = this.k.now();
    let threadRootId: string | undefined;
    let readOffset: number;
    if (input.threadRootId !== undefined) {
      const root = await this.feed.resolveRoot(spaceId, input.threadRootId);
      threadRootId = root.id;
      readOffset = await this.k.store.advanceThreadReadMark(spaceId, root.id, ctx.memberId, input.offset, at);
    } else {
      readOffset = await this.k.store.advanceStreamReadMark(spaceId, ctx.memberId, input.offset, at);
    }
    this.k.hub.publishToMember(ctx.memberId, {
      kind: 'read_mark',
      spaceId,
      ...(threadRootId !== undefined ? { threadRootId } : {}),
      offset: readOffset,
      at,
    });
    return { readOffset };
  }

  /**
   * Follow and the bell (2026-12-07, "follow and notify" in rowboat): `state`
   * sets both in one write; an older client's `following` is the bell alone
   * (notify ↔ followed), and turning it off leaves an unfollow standing. The
   * mark survives every change, so coming back never floods.
   */
  async followThread(
    ctx: ActorCtx,
    spaceId: string,
    rootMessageId: string,
    input: { following?: boolean; state?: ThreadFollowState },
  ): Promise<{ following: boolean; state: ThreadFollowState; readOffset: number }> {
    await this.k.requireMember(ctx, spaceId);
    const root = await this.feed.resolveRoot(spaceId, rootMessageId);
    const at = this.k.now();
    const mark = input.state !== undefined
      ? await this.k.store.setThreadFollowState(spaceId, root.id, ctx.memberId, {
          following: input.state === 'notify',
          unfollowed: input.state === 'unfollowed',
        }, at)
      : await this.k.store.setThreadFollowing(spaceId, root.id, ctx.memberId, input.following === true, at);
    return { following: mark.following, state: followStateOf(mark), readOffset: mark.readOffset };
  }

  // --- activity (2026-09-10) -------------------------------------------------
  // The member's feed is a query over facts the org already keeps (stamps,
  // follow rows, DM kind, reactions), never a second table: edits, deletes
  // and the backfill stay consistent for free, and unread is the read marks'
  // answer. Cursor = the last item's (at, id), opaque on the wire.

  async activity(
    ctx: ActorCtx,
    q: { kinds?: ActivityKind[]; spaceId?: string; unread?: boolean; cursor?: string; limit?: number },
  ): Promise<ActivityPage> {
    let spaces = await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true });
    if (q.spaceId !== undefined) {
      await this.k.requireMember(ctx, q.spaceId);
      spaces = spaces.filter((s) => s.id === q.spaceId);
    }
    const byId = new Map(spaces.map((s) => [s.id, s]));
    const limit = q.limit ?? DEFAULT_ACTIVITY_PAGE;
    const rows = await this.k.store.listActivity(ctx.memberId, {
      spaceIds: spaces.map((s) => s.id),
      ...(q.kinds ? { kinds: new Set(q.kinds) } : {}),
      ...(q.cursor !== undefined ? { before: decodeActivityCursor(q.cursor) } : {}),
      limit: limit + 1,
      unreadOnly: q.unread === true,
    });
    const page = rows.slice(0, limit);
    const items: ActivityItem[] = page.map((r) => {
      const space = byId.get(r.spaceId)!;
      return {
        id: r.id,
        kind: r.kind,
        spaceId: r.spaceId,
        spaceKind: space.kind,
        spaceName: space.name,
        ...(r.message.threadRoot !== undefined ? { threadRootId: r.message.threadRoot } : {}),
        message: r.message,
        actors: r.actors,
        ...(r.emoji !== undefined ? { emoji: r.emoji } : {}),
        at: r.at,
        unread: r.unread,
      };
    });
    const last = page[page.length - 1];
    // Names for everyone on the page, from the roster the caller may see —
    // actors and mention labels alike, so no client walks spaces for names.
    const wanted = new Set<string>();
    for (const item of items) {
      for (const actor of item.actors) wanted.add(actor.memberId);
      wanted.add(item.message.author.memberId);
      for (const id of item.message.mentions) wanted.add(id);
    }
    const names: Record<string, string> = {};
    if (wanted.size > 0) {
      for (const m of await this.spaces.listOrgMembers(ctx)) if (wanted.has(m.id)) names[m.id] = m.displayName;
    }
    return {
      items,
      ...(rows.length > limit && last ? { nextCursor: encodeActivityCursor(last) } : {}),
      seenAt: (await this.k.store.getActivitySeenAt(ctx.memberId)) ?? null,
      names,
    };
  }

  /**
   * Reactions through `at` read as seen. Monotone. The one instant a client
   * supplies is re-serialized first: marks are compared as text, which is
   * chronological only in the 24-character form the org itself writes.
   */
  async markActivitySeen(ctx: ActorCtx, at: string): Promise<{ seenAt: string }> {
    return { seenAt: await this.k.store.advanceActivitySeenAt(ctx.memberId, new Date(at).toISOString()) };
  }

  /**
   * "Mark everything read" (2026-09-11): every space the member is in (or the
   * one named) reads through its head, every thread holding an Activity row
   * for them reads through its newest reply, and reactions read as seen — so
   * Activity, the rail and every other device agree. Cheap: one stream mark
   * per space plus one statement for the threads. Marks only advance, so the
   * call is idempotent; each mark that moved echoes to the member's other
   * connections as a `read_mark` frame, the way single marks do.
   */
  async readAll(ctx: ActorCtx, input: { spaceId?: string }): Promise<{ spaces: Array<{ spaceId: string; readOffset: number }>; threads: number; seenAt: string }> {
    let spaces = await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true });
    if (input.spaceId !== undefined) {
      await this.k.requireMember(ctx, input.spaceId);
      spaces = spaces.filter((s) => s.id === input.spaceId);
    }
    const at = this.k.now();
    const out: Array<{ spaceId: string; readOffset: number }> = [];
    for (const space of spaces) {
      const head = await this.k.store.head(space.id);
      const before = await this.k.store.getStreamReadMark(space.id, ctx.memberId);
      const readOffset = head > before ? await this.k.store.advanceStreamReadMark(space.id, ctx.memberId, head, at) : before;
      out.push({ spaceId: space.id, readOffset });
      if (readOffset > before) this.k.hub.publishToMember(ctx.memberId, { kind: 'read_mark', spaceId: space.id, offset: readOffset, at });
    }
    const threads = await this.k.store.readAllThreads(ctx.memberId, spaces.map((s) => s.id), at);
    for (const t of threads) {
      this.k.hub.publishToMember(ctx.memberId, { kind: 'read_mark', spaceId: t.spaceId, threadRootId: t.rootMessageId, offset: t.readOffset, at });
    }
    const seenAt = await this.k.store.advanceActivitySeenAt(ctx.memberId, at);
    return { spaces: out, threads: threads.length, seenAt };
  }

  /**
   * The member's threads across their spaces (2026-11-05, "coding session:
   * threads" in Main), for the rail's Threads page and the /session picker:
   * the ones they started (with replies, or a session) or follow, newest
   * activity first. Active ones, or with `archived` the archived and ended
   * ones; a discussion's archive is its topic's. Each carries where it
   * stands for them, from its agents' open invocations and their thread mark.
   */
  async myThreads(ctx: ActorCtx, opts: { archived?: boolean } = {}): Promise<ThreadListing[]> {
    const spaces = await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true });
    const byId = new Map(spaces.map((s) => [s.id, s]));
    const spaceIds = spaces.map((s) => s.id);
    const roots = await this.k.store.listMemberThreadRoots(ctx.memberId, spaceIds, MY_THREADS_LIMIT);
    const agents = new Map<string, InvocationState[]>();
    for (const i of await this.k.store.listOpenInvocationStates(spaceIds)) {
      const key = `${i.spaceId}/${i.threadRootId}`;
      agents.set(key, [...(agents.get(key) ?? []), i.state]);
    }
    const unread = new Map(
      (await this.k.store.listUnreadFollowedThreads(ctx.memberId, [...new Set(roots.map((r) => r.spaceId))])).map((t) => [
        `${t.spaceId}/${t.rootMessageId}`,
        t,
      ]),
    );
    const out: ThreadListing[] = [];
    for (const root of roots) {
      const topic = await this.k.store.getTopicByRoot(root.spaceId, root.id);
      if ((topic ? topic.archived : root.archived === true) !== (opts.archived === true)) continue;
      const counts = unread.get(`${root.spaceId}/${root.id}`) ?? { unreadReplies: 0, unreadMentions: 0 };
      const states = agents.get(`${root.spaceId}/${root.id}`) ?? [];
      const status: ThreadStatus = states.includes('waiting')
        ? 'needs_you'
        : states.length > 0
          ? 'working'
          : counts.unreadReplies > 0
            ? 'needs_you'
            : 'idle';
      const space = byId.get(root.spaceId)!;
      out.push({
        spaceId: space.id,
        spaceName: space.name,
        spaceKind: space.kind,
        root,
        ...(topic ? { topic } : {}),
        status,
        unreadReplies: counts.unreadReplies,
        unreadMentions: counts.unreadMentions,
        lastActivityAt: root.lastReplyAt ?? root.postedAt,
      });
    }
    return out;
  }

  /**
   * Every space the member is in (DMs included): cursor, unread roots, unread
   * followed threads. Three round trips however many spaces (2026-12-07): the
   * per-space loop cost five a space, ~700ms for a member in 400 spaces.
   */
  async unread(ctx: ActorCtx): Promise<UnreadSnapshot> {
    const spaceIds = (await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true })).map((s) => s.id);
    const counts = await this.k.store.listUnreadSpaceCounts(ctx.memberId, spaceIds);
    const unfollowedBySpace = new Map<string, string[]>();
    for (const { spaceId, rootMessageId } of await this.k.store.listUnfollowedThreads(ctx.memberId, spaceIds)) {
      unfollowedBySpace.set(spaceId, [...(unfollowedBySpace.get(spaceId) ?? []), rootMessageId]);
    }
    const threadsBySpace = new Map<string, UnreadSnapshot['spaces'][number]['threads']>();
    for (const { spaceId, ...thread } of await this.k.store.listUnreadFollowedThreads(ctx.memberId, spaceIds)) {
      threadsBySpace.set(spaceId, [...(threadsBySpace.get(spaceId) ?? []), thread]);
    }
    return {
      spaces: counts.map((c) => {
        const threads = threadsBySpace.get(c.spaceId) ?? [];
        return {
          spaceId: c.spaceId,
          head: c.head,
          readOffset: c.readOffset,
          unreadRoots: c.unreadRoots,
          // The number on the space: mentions in unread roots plus mentions in the unread replies of followed threads.
          unreadMentions: c.unreadRootMentions + threads.reduce((sum, t) => sum + t.unreadMentions, 0),
          threads,
          unfollowed: unfollowedBySpace.get(c.spaceId) ?? [],
        };
      }),
    };
  }
}
