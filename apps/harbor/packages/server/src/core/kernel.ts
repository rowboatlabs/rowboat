import type { ActingMode, Attribution, Member, Membership, ServerFrame, Space, SpaceEvent } from '@rowboat/spaces-protocol';
import { AsyncLocalStorage } from 'node:async_hooks';
import { monotonicFactory } from 'ulid';
import { HarborError } from '../errors.js';
import type { SpaceHub } from '../hub.js';
import { browsesOrg, canAccessSpace, canReadSpace, canWrite, canWriteSpace, enforce } from '../policy.js';
import type { Store, StoredEvent } from '../store.js';

// The transactional core every aggregate is built on: the store and the hub,
// the org, the space lock with its publish-after-commit outbox, the log append
// and offset allocation, the access gate and the write guard, attribution.
// One instance per org; the aggregates (spaces, assets, feed, read-state) hold
// it as `k` and never reach around it — the invariant that every
// read-decide-write runs inside `locked` lives here and nowhere else.

export interface ActorCtx {
  memberId: string;
  /**
   * The caller is an agent member presenting its own key (2026-09-29): it
   * acts as itself, so attribution is always direct — never "via" anything.
   */
  agent?: boolean;
  /**
   * Harbor running this person's own agent (2026-12-25, spec §8 Your Rowboat
   * on the server; connectors/own-agent/): `memberId` is the person, and
   * everything done is theirs, made through their agent, so attribution is
   * always "via Rowboat" whatever the input says. Never set from a request:
   * only Harbor's own runner builds one.
   */
  ownAgent?: boolean;
}

export type BindIdentity = import('../auth.js').AuthIdentity;

export interface OrgInfo {
  name: string;
  /** host[:port] — the org address links are minted on. Set once the listener knows its port. */
  address: string;
  /**
   * Org policy, v1 (spec §4, amended 2026-08-19): restrict membership to
   * these IdP-verified email domains, checked ONLY at invite bind. Empty or
   * absent = no restriction. Org-side by design — never on the wire.
   */
  allowedEmailDomains?: string[];
}

export class Kernel {

  readonly org: OrgInfo;

  /** Over-limit means read-only, never lockout (spec §4). Flip via the control plane; here a knob for tests. */
  readOnly = false;

  readonly ulid = monotonicFactory();

  constructor(
    readonly store: Store,
    readonly hub: SpaceHub,
    org: OrgInfo,
  ) {
    this.org = org;
  }

  now(): string {
    return new Date().toISOString();
  }

  // Profile changes are org facts, sent only to active org members after persistence (2026-10-22).
  async publishProfile(member: Member): Promise<void> {
    const frame: ServerFrame = { kind: 'profile_updated', member, at: this.now() };
    for (const recipient of await this.orgAudience(member.id)) this.hub.publishToMember(recipient.id, frame);
  }

  guardWrite(): void {
    enforce(canWrite(this));
  }

  async requireSpace(spaceId: string): Promise<Space> {
    const space = await this.store.getSpace(spaceId);
    if (!space) throw new HarborError('not_found', `no such space`);
    return space;
  }

  /**
   * Whether the caller is in the org now: a member row that was neither
   * deactivated nor removed (2026-10-19). A removed member's open socket
   * still names them, so browsing open spaces asks this, not the row alone.
   */
  async isActiveOrgMember(ctx: ActorCtx): Promise<boolean> {
    const member = await this.store.getMember(ctx.memberId);
    return !!member && member.deactivatedAt === undefined && member.removedAt === undefined;
  }

  async requireOrgMember(ctx: ActorCtx): Promise<void> {
    if (!(await this.isActiveOrgMember(ctx))) throw new HarborError('not_a_member', 'you are not a member of this org');
  }

  /**
   * The org's people and agents as this member may see them (spec §4 Guests,
   * 2026-12-10): everyone, or for a guest only those they share a space
   * with. One place, so the roster, a name looked up for a search and a DM's
   * target can't disagree about who a guest knows of.
   */
  async rosterFor(memberId: string): Promise<Member[]> {
    const members = await this.store.listAllMembers();
    if (!members.find((m) => m.id === memberId)?.guest) return members;
    const shared = await this.store.listMemberIdsSharingSpaceWith(memberId);
    return members.filter((m) => shared.has(m.id));
  }

  /**
   * Who is told an org fact (2026-12-10): every active member, less the
   * guests who don't share a space with `subjectId`, the member the fact is
   * about. No subject = a fact about the org itself, which no guest is told.
   */
  async orgAudience(subjectId?: string): Promise<Member[]> {
    const active = (await this.store.listAllMembers()).filter((m) => !m.removedAt && !m.deactivatedAt);
    if (!active.some((m) => m.guest)) return active;
    const shared = subjectId === undefined ? new Set<string>() : await this.store.listMemberIdsSharingSpaceWith(subjectId);
    return active.filter((m) => !m.guest || shared.has(m.id));
  }

  async requireReadableSpace(ctx: ActorCtx, spaceId: string): Promise<Space> {
    const space = await this.requireSpace(spaceId);
    const membership = await this.store.getMembership(spaceId, ctx.memberId);
    const browses = membership ? true : browsesOrg(await this.store.getMember(ctx.memberId));
    enforce(canReadSpace(space, membership, browses));
    return space;
  }

  /** The access gate: load the facts, let policy decide — THE rule is policy.ts canAccessSpace. */
  async requireMember(ctx: ActorCtx, spaceId: string): Promise<Space> {
    const space = await this.requireSpace(spaceId);
    const membership = await this.store.getMembership(spaceId, ctx.memberId);
    enforce(canAccessSpace(space, membership));
    return space;
  }

  /**
   * Publish after commit (2026-09-11). Inside the space lock — which on
   * Postgres IS the transaction — a frame must not reach the hub yet: a
   * subscriber arriving in that window would miss the event live (nobody
   * was listening) AND on replay (its catch-up read cannot see the
   * uncommitted row), and a rollback would leave phantoms on every socket.
   * So `append` parks frames in the lock's outbox and `locked` flushes them
   * once the lock — and the commit — has returned. Outside a lock the
   * outbox is empty and frames go straight out.
   */
  private readonly outbox = new AsyncLocalStorage<Array<{ spaceId: string; frame: ServerFrame }>>();
  /** Set inside a lock when the write changed the org chart: the nudge leaves with the frames, after the commit. */
  private readonly chartTouched = new AsyncLocalStorage<{ changed: boolean }>();

  /** The space lock, with the hub held back until the commit is durable; a thrown lock publishes nothing. */
  async locked<T>(spaceId: string | string[], fn: () => Promise<T>): Promise<T> {
    const pending: Array<{ spaceId: string; frame: ServerFrame }> = [];
    const chart = { changed: false };
    const result = await this.store.withSpaceLock(spaceId, () => this.chartTouched.run(chart, () => this.outbox.run(pending, fn)));
    for (const { spaceId: target, frame } of pending) this.hub.publish(target, frame);
    if (chart.changed) await this.publishChartChanged();
    return result;
  }

  /**
   * The chart lock (2026-12-01, "pods, org charts and tasks" in rowboat): one
   * transaction for a change to the org chart, which may write to several
   * spaces at once (a new pod's space, the spaces its holders join, the tasks
   * that follow a position). Chart changes run one at a time. Inside, `fn`
   * reads, then calls `lockSpaces` with every space it will write to before
   * its first write, then writes: the space locks are taken in one order, and
   * a writer holding a single space's lock never waits on a row this
   * transaction wrote. Frames are held until the commit, as in `locked`, and
   * every member is then told the chart changed.
   */
  async lockedChart<T>(fn: (lockSpaces: (spaceIds: string[]) => Promise<void>) => Promise<T>): Promise<T> {
    const pending: Array<{ spaceId: string; frame: ServerFrame }> = [];
    const chart = { changed: false };
    const result = await this.store.withChartLock(() => this.chartTouched.run(chart, () => this.outbox.run(pending, () => fn((ids) => this.store.lockSpaces(ids)))));
    for (const { spaceId: target, frame } of pending) this.hub.publish(target, frame);
    if (chart.changed) await this.publishChartChanged();
    return result;
  }

  /** Inside a lock: the write changed the org chart, so every member is told once it commits. */
  chartChanged(): void {
    const chart = this.chartTouched.getStore();
    if (chart) chart.changed = true;
    else void this.publishChartChanged();
  }

  // The chart is an org fact, as profiles are: it says nothing of what changed, because what a member may see of it differs (2026-12-01).
  private async publishChartChanged(): Promise<void> {
    const frame: ServerFrame = { kind: 'chart_changed', at: this.now() };
    for (const recipient of await this.orgAudience()) this.hub.publishToMember(recipient.id, frame);
  }

  /**
   * The space lock for a MEMBER'S act (2026-09-22): the access decision the
   * gate ran outside runs again inside the transaction, against the
   * membership as it stands now — so a write that passed the gate and then
   * waited behind a removal is refused instead of landing after the `left`
   * event. Same rule as the gate (policy.ts canAccessSpace), never a second
   * one. Acts that create the membership themselves (createSpace, openDirect,
   * acceptInvite) and operator passes use `locked`.
   *
   * It also refuses a write to an archived space (2026-10-13, policy.ts
   * canWriteSpace), here rather than in each method so a new write path
   * cannot forget it, and inside the transaction so a write that waited
   * behind the archive is refused. Leave and unarchive pass
   * `{ archived: 'allow' }`; archive does too, so archiving twice is a no-op.
   */
  async lockedAs<T>(
    ctx: ActorCtx,
    spaceId: string,
    fn: (membership: Membership) => Promise<T>,
    opts: { archived?: 'allow' } = {},
  ): Promise<T> {
    return this.locked(spaceId, async () => {
      const space = await this.requireSpace(spaceId);
      const membership = await this.store.getMembership(spaceId, ctx.memberId);
      enforce(canAccessSpace(space, membership));
      if (opts.archived !== 'allow') {
        const members = space.kind === 'direct' ? await this.store.listSpaceMembers(spaceId) : [];
        enforce(canWriteSpace(space, members));
      }
      return fn(membership!);
    });
  }

  async addMembershipLocked(spaceId: string, memberId: string, joinedAt: string, by: Attribution): Promise<Membership> {
    const membership = { spaceId, memberId, joinedAt };
    await this.store.putMembership(membership);
    await this.appendNext(spaceId, joinedAt, { type: 'membership', membership, action: 'joined', by });
    return membership;
  }

  /** Append a durable event at `offset` (allocated by the caller inside the space lock) and fan it out after commit. */
  async append(spaceId: string, offset: number, at: string, event: SpaceEvent): Promise<void> {
    const stored: StoredEvent = { offset, at, event };
    await this.store.appendEvent(spaceId, stored);
    const frame: ServerFrame = { kind: 'event', spaceId, offset, at, event };
    const pending = this.outbox.getStore();
    if (pending) pending.push({ spaceId, frame });
    else this.hub.publish(spaceId, frame);
  }

  /** The next offset on the space's log — for a write that needs it before its event exists (message and change-set rows carry it). Inside the space lock only. */
  async nextOffset(spaceId: string): Promise<number> {
    return (await this.store.head(spaceId)) + 1;
  }

  /** Allocate and append in one step, for events nothing else needs the offset of first. Inside the space lock only. */
  async appendNext(spaceId: string, at: string, event: SpaceEvent): Promise<number> {
    const offset = await this.nextOffset(spaceId);
    await this.append(spaceId, offset, at, event);
    return offset;
  }

  /** Who did it and how (core.ts Attribution): the caller, in the mode the request declares, under its display label. */
  attributionOf(ctx: ActorCtx, input: { actingMode: ActingMode; agentName?: string }): Attribution {
    if (ctx.agent) return { memberId: ctx.memberId, actingMode: 'direct' };
    // Named, so every client reads "Arjun (via Rowboat)" and not "via agent" (2026-12-25).
    if (ctx.ownAgent) return { memberId: ctx.memberId, actingMode: 'agent', agentName: 'Rowboat' };
    return { memberId: ctx.memberId, actingMode: input.actingMode, ...(input.agentName ? { agentName: input.agentName } : {}) };
  }
}
