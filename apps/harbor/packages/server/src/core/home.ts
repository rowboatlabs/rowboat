import { HOME_SPACE_NAME, type Membership, type Message, type ServerFrame, type Space } from '@rowboat/spaces-protocol';
import { canOpenHome, enforce } from '../policy.js';
import type { ActorCtx, Kernel } from './kernel.js';
import { beginVisit, endVisit, publishVisits, type VisitChange } from './reporting.js';

// A person's Home (2026-12-24, "Home" in rowboat; spec §5 Home). Arjun: "this
// is where I see updates from all the channel managers in like a single
// place ... what's happening, is there anything waiting on me".
//
// A Home is a shared private space with `homeOf` naming its owner. Its other
// members are the own agents of the spaces the owner is in, each a visitor
// there (Membership.visitingFrom, core/reporting.ts), so it is told it is
// not that space's manager and posts, reads and answers as any member. It
// is not a third kind of space: a client that has never heard of one shows
// a private space named Home, and everything a space does works in it.
//
// Who is in it is Harbor's to keep, not anyone's to set (policy.ts fences
// add, invite, remove and leave). `sync` works the visitors out from the
// owner's memberships and writes the difference, under the Home's lock
// alone: the spaces it reads are not locked, since it writes to none of
// them, and a later change to one of them syncs again. It runs when the
// Home is opened, after any change to the owner's memberships or to a
// space's agent (`watch`, on the hub, after that write has committed), and
// before a check-in posts (`forCheckIn`), which is what makes a visit that
// a missed frame left out right again.
//
// What the agents post there, and when, is the check-in's
// (connectors/space-agent/check-ins.ts).

/**
 * How long after something is said a space's agent looks (Arjun, 2026-12-24:
 * "every 15 minutes when there is any activity in the channel"). Counted
 * from the first new message, not on the clock, so a burst is read once,
 * after it has settled.
 */
export const CHECK_IN_AFTER_MS = 15 * 60_000;

export class Homes {
  constructor(
    private readonly k: Kernel,
    /** Test knob: the wait before a check-in, in place of the quarter hour. */
    private readonly options: { checkInAfterMs?: number } = {},
  ) {}

  /**
   * Something was said in a space, inside that message's transaction: the
   * space's own agent is owed a look, a quarter of an hour on. The store
   * decides in the same statement whether there is anyone to tell (someone
   * in the space with a Home) and keeps a time already owed. The agent's
   * own posts make nothing due, or it would wake itself.
   */
  async said(space: Space, message: Message): Promise<void> {
    if (!space.agentId || space.agentId === message.author.memberId) return;
    const at = Date.parse(message.postedAt);
    await this.k.store.noteCheckInActivity({
      spaceId: space.id,
      authorId: message.author.memberId,
      offset: message.offset,
      dueAt: new Date(at + (this.options.checkInAfterMs ?? CHECK_IN_AFTER_MS)).toISOString(),
      at: message.postedAt,
    });
  }

  /** Get or make the caller's Home, and bring its agents in line with the spaces they are in now. */
  async open(ctx: ActorCtx): Promise<{ space: Space; created: boolean }> {
    enforce(canOpenHome(ctx, await this.k.store.getMember(ctx.memberId)));
    const existing = await this.k.store.getHomeSpace(ctx.memberId);
    if (existing) {
      await this.rejoin(existing, ctx.memberId);
      await this.sync(ctx.memberId);
      return { space: existing, created: false };
    }
    this.k.guardWrite();
    const now = this.k.now();
    const space: Space = {
      id: this.k.ulid(), name: HOME_SPACE_NAME, createdAt: now, kind: 'shared', visibility: 'private',
      archived: false, graph: false, isDefault: false, autonomous: false, homeOf: ctx.memberId,
    };
    try {
      await this.k.store.putSpace(space);
    } catch (err) {
      // Two devices at once: one Home per member (migration 096), and the loser reads the winner's.
      const raced = await this.k.store.getHomeSpace(ctx.memberId);
      if (!raced) throw err;
      await this.sync(ctx.memberId);
      return { space: raced, created: false };
    }
    await this.k.locked(space.id, async () => {
      const membership: Membership = { spaceId: space.id, memberId: ctx.memberId, joinedAt: now };
      await this.k.store.putMembership(membership);
      await this.k.appendNext(space.id, now, { type: 'membership', membership, action: 'joined' });
    });
    // The owner's other devices list it, as a DM opened elsewhere is listed.
    this.k.hub.publishToMember(ctx.memberId, { kind: 'space_added', spaceId: space.id, spaceKind: 'shared', by: ctx.memberId, at: now });
    await this.sync(ctx.memberId);
    return { space, created: true };
  }

  /**
   * An owner who was removed from the org left every shared space, their
   * Home among them (core/spaces.ts removeOrgMember), and an invite brought
   * them back: opening their Home puts them in it again. Anyone still in it
   * is not written twice.
   */
  private async rejoin(home: Space, ownerId: string): Promise<void> {
    if (await this.k.store.getMembership(home.id, ownerId)) return;
    this.k.guardWrite();
    const now = this.k.now();
    const joined = await this.k.locked(home.id, async () => {
      if (await this.k.store.getMembership(home.id, ownerId)) return false;
      const membership: Membership = { spaceId: home.id, memberId: ownerId, joinedAt: now };
      await this.k.store.putMembership(membership);
      await this.k.appendNext(home.id, now, { type: 'membership', membership, action: 'joined' });
      return true;
    });
    if (joined) this.k.hub.publishToMember(ownerId, { kind: 'space_added', spaceId: home.id, spaceKind: 'shared', by: ownerId, at: now });
  }

  /**
   * Make a member's Home hold the own agent of each shared space they are
   * in, and no other. Nothing to do for a member with no Home. An owner who
   * is out of the org, or out of their Home, is owed no reports: every
   * visit ends. Harbor's act, with no `by`.
   */
  async sync(ownerId: string): Promise<void> {
    const home = await this.k.store.getHomeSpace(ownerId);
    if (!home) return;
    const at = this.k.now();
    const visits = await this.k.locked(home.id, async () => {
      const owner = await this.k.store.getMember(ownerId);
      const members = await this.k.store.listMemberships(home.id);
      const present = !!owner && !owner.removedAt && !owner.deactivatedAt && members.some((m) => m.memberId === ownerId);
      // Each agent and the space it is the agent of. An archived space takes no posts, so its agent has nothing new to say.
      const wanted = new Map<string, string>();
      if (present) {
        for (const space of await this.k.store.listSpacesFor(ownerId)) {
          if (space.agentId && !space.archived && space.homeOf === undefined) wanted.set(space.agentId, space.id);
        }
      }
      const changes: VisitChange[] = [];
      for (const m of members) {
        if (m.visitingFrom !== undefined && !wanted.has(m.memberId)) changes.push(...(await endVisit(this.k, home.id, m.memberId, undefined, at)));
      }
      for (const [agentId, from] of wanted) changes.push(...(await beginVisit(this.k, home.id, agentId, from, undefined, at)));
      return changes;
    });
    publishVisits(this.k, visits, ownerId, at);
  }

  /**
   * The Homes a space's agent reports to at a check-in: those of the people
   * in the space, each made right first, so the agent is in every one it is
   * told of.
   */
  async forCheckIn(spaceId: string): Promise<Space[]> {
    const homes = await this.k.store.listHomesOfPeopleIn(spaceId);
    for (const home of homes) await this.sync(home.homeOf!);
    return homes;
  }

  /**
   * Follow the facts a Home's members depend on, wherever they are written:
   * a person joining or leaving a space, and a space's agent turned on. Off
   * the hub, so after the write that made the fact has committed; a visit
   * this misses (Harbor went down in between) is made at the next check-in
   * or the next time the Home is opened. A visitor's own comings and goings
   * are skipped: they are what a sync writes.
   */
  watch(): () => void {
    return this.k.hub.observe((spaceId, frame) => {
      for (const ownerId of this.concerned(frame)) {
        void this.sync(ownerId).catch((err) => console.error(`[harbor] home: could not sync ${ownerId}'s Home:`, err));
      }
      if (frame.kind === 'event' && frame.event.type === 'space_agent_changed' && frame.event.space.agentId) {
        void this.k.store.listHomesOfPeopleIn(spaceId)
          .then((homes) => Promise.all(homes.map((h) => this.sync(h.homeOf!))))
          .catch((err) => console.error(`[harbor] home: could not sync the Homes of ${spaceId}'s people:`, err));
      }
    });
  }

  private concerned(frame: ServerFrame): string[] {
    if (frame.kind !== 'event' || frame.event.type !== 'membership') return [];
    return frame.event.membership.visitingFrom === undefined ? [frame.event.membership.memberId] : [];
  }
}
