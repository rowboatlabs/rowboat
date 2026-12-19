import { REPORTS_TO_DEPTH_MAX, reportsToAgent, type Attribution, type Invocation, type Membership, type Reporting as ReportingView, type SetReportsTo, type Space } from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { browsesOrg, canAccessSpace, canBeReportedTo, canReadSpace, canSetReportsTo, canWriteSpace, enforce } from '../policy.js';
import { driLeft } from './autonomy.js';
import type { ActorCtx, Kernel } from './kernel.js';
import { vacateOnLeave } from './positions.js';

// Spaces that report to spaces (2026-12-18, "channel agents joining other
// channels" in rowboat; spec §5 Spaces that report to spaces). Arjun: "each
// channel being a pod, and channels can report to other heads, with me only
// wanting to talk to one person instead of everybody."
//
// A shared space may name one other it reports to. While it does, its own
// agent is in that space as a visitor: a membership with `visitingFrom`. So
// the spaces under one tell its agent what they finished and what they
// need, it asks their agents there, and two that report to the same space
// meet in it.
//
// A visitor may do there what any member may. What makes it a visitor is
// what it is told (connectors/space-agent/prompt.ts): it is there to report
// and to answer, and does its own work at home. Arjun, 2026-12-19: "an
// visiting agent can act like actual agent if it wants to - its just
// instructed not to"; asked for a report in the space above, it puts one
// there. The first build refused a visitor every write but a message, in
// the space lock, and that was taken out.
//
// The visit goes up only (Arjun, 2026-12-18: "why is engineering agent
// joining the socials channel? it shouldn't"). The first build also put the
// agent above in each space below, to read it; a space under another keeps
// its own room, and the agent above knows it by what is posted and answered.
//
// A visit is worked out, never set: `syncVisitors` reads who reports to
// whom and which spaces have an agent, and makes the visiting memberships
// match. It runs wherever either changes: here when the setting does,
// from the space agent's switch when one is turned on (turning one off
// removes it from every space it is in, visits included), and before a
// space is deleted.
//
// It is the second write that spans spaces, after a chart change: it takes
// the locks of the spaces it writes together, in one order (kernel.ts
// `locked` with several ids), before its first read inside.

/** A visit that began or ended, for the hub frame its member gets once the write commits. */
export interface VisitChange {
  spaceId: string;
  memberId: string;
  action: 'joined' | 'removed';
}

export class Reporting {
  constructor(private readonly k: Kernel) {}

  /**
   * Name the space this one reports to, pick the agent there its reports go
   * to, or report to none. The visits it brings and ends are written with
   * it. Setting what the space already has is a no-op with no event.
   */
  async set(ctx: ActorCtx, spaceId: string, input: SetReportsTo): Promise<Space> {
    const space = await this.k.requireMember(ctx, spaceId);
    const actor = await this.k.store.getMember(ctx.memberId);
    if (input.spaceId === null && input.agent !== undefined) throw new HarborError('invalid_request', 'pick an agent only with a space to report to');
    const target = input.spaceId !== null ? await this.k.requireSpace(input.spaceId) : undefined;
    enforce(canSetReportsTo(actor, space, target ? { space: target, membership: await this.k.store.getMembership(target.id, ctx.memberId) } : undefined));
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const at = this.k.now();
    const locks = [spaceId, ...(target ? [target.id] : []), ...(space.reportsTo ? [space.reportsTo.spaceId] : [])];
    const { updated, visits } = await this.k.locked(locks, async () => {
      const current = (await this.k.store.getSpace(spaceId)) ?? space;
      // The checks `lockedAs` makes for one space, by hand for this one: still a member, and not archived unless it is being cleared.
      enforce(canAccessSpace(current, await this.k.store.getMembership(spaceId, ctx.memberId)));
      // Someone else changed it while this waited: the space it reported to is not one this holds the lock of.
      if (current.reportsTo && !locks.includes(current.reportsTo.spaceId)) throw new HarborError('invalid_request', 'who this space reports to just changed: read it and try again');
      let next: Space;
      if (!target) {
        const { reportsTo: _gone, ...rest } = current;
        next = rest;
      } else {
        const to = (await this.k.store.getSpace(target.id)) ?? target;
        enforce(canSetReportsTo(actor, current, { space: to, membership: await this.k.store.getMembership(to.id, ctx.memberId) }));
        enforce(canWriteSpace(current));
        await this.refuseLoop(current, to);
        if (input.agent !== undefined) {
          enforce(canBeReportedTo(await this.k.store.getMember(input.agent), input.agent, await this.k.store.getMembership(to.id, input.agent), current));
        }
        next = { ...current, reportsTo: { spaceId: to.id, ...(input.agent !== undefined ? { agent: input.agent } : {}) } };
      }
      if (next.reportsTo?.spaceId === current.reportsTo?.spaceId && next.reportsTo?.agent === current.reportsTo?.agent) return { updated: current, visits: [] }; // idempotent, no event
      await this.k.store.putSpace(next);
      await this.k.appendNext(spaceId, at, { type: 'space_reports_to_changed', space: next, by });
      return { updated: next, visits: await syncVisitors(this.k, locks, by, at) };
    });
    publishVisits(this.k, visits, ctx.memberId, at);
    return updated;
  }

  /** Who a space reports to and who reports to it, as this member may know them. */
  async read(ctx: ActorCtx, spaceId: string): Promise<ReportingView> {
    const space = await this.k.requireMember(ctx, spaceId);
    const browses = browsesOrg(await this.k.store.getMember(ctx.memberId));
    const nameFor = async (other: Space): Promise<{ name?: string }> =>
      canReadSpace(other, await this.k.store.getMembership(other.id, ctx.memberId), browses) === null ? { name: other.name } : {};
    const parent = space.reportsTo ? await this.k.store.getSpace(space.reportsTo.spaceId) : undefined;
    const to = parent && space.reportsTo ? await reportsToIn(this.k, space.reportsTo, parent) : undefined;
    const reports = await this.k.store.listSpacesReportingTo(spaceId);
    return {
      ...(parent && space.reportsTo
        ? {
            reportsTo: {
              spaceId: parent.id,
              ...(await nameFor(parent)),
              ...(parent.agentId ? { agent: parent.agentId } : {}),
              ...(to ? { to } : {}),
              picked: to !== undefined && to === space.reportsTo.agent,
            },
          }
        : {}),
      // Named whoever reads: a space that reports here sends its agent here, which says where it is from.
      reports: reports.map((r) => ({ spaceId: r.id, name: r.name, ...(r.agentId ? { agent: r.agentId } : {}) })),
    };
  }

  /**
   * A space's own agent was just turned on (core/space-agent.ts): it visits
   * the space its own reports to, when it reports to one. Best effort from
   * the switch: the agent is on whether or not this lands, and the next
   * change to who reports to whom makes the visits right.
   */
  async agentTurnedOn(spaceId: string, by: Attribution): Promise<void> {
    const space = await this.k.store.getSpace(spaceId);
    if (!space?.reportsTo) return;
    const above = space.reportsTo.spaceId;
    const at = this.k.now();
    const visits = await this.k.locked([spaceId, above], () => syncVisitors(this.k, [above], by, at));
    publishVisits(this.k, visits, by.memberId, at);
  }

  /** A chain of reports that came back to where it started would have every agent in it visiting in a ring: refused. */
  private async refuseLoop(space: Space, to: Space): Promise<void> {
    let up: Space | undefined = to;
    for (let depth = 0; up && depth < REPORTS_TO_DEPTH_MAX; depth++) {
      if (up.reportsTo?.spaceId === space.id) {
        throw new HarborError('invalid_request', `${to.name} already reports to this space, directly or through others: a space cannot report to one that reports to it`);
      }
      up = up.reportsTo ? await this.k.store.getSpace(up.reportsTo.spaceId) : undefined;
    }
    if (up) throw new HarborError('invalid_request', `reports run at most ${REPORTS_TO_DEPTH_MAX} spaces deep`);
  }
}

/**
 * Inside the locks of `spaceIds`: make each one's visitors what who reports
 * to whom says they are. A space's visitors are the own agents of the
 * spaces that report to it; the agent of the space it reports to is not one
 * (the visit goes up only). An agent that is in the space as a full member
 * already (the chart put it there) stays one.
 */
export async function syncVisitors(k: Kernel, spaceIds: readonly string[], by: Attribution | undefined, at: string): Promise<VisitChange[]> {
  const changes: VisitChange[] = [];
  for (const spaceId of new Set(spaceIds)) {
    const space = await k.store.getSpace(spaceId);
    if (!space) continue;
    /** agent → the space it is the agent of */
    const wanted = new Map<string, string>();
    for (const below of await k.store.listSpacesReportingTo(spaceId)) {
      if (below.agentId) wanted.set(below.agentId, below.id);
    }
    const memberships = await k.store.listMemberships(spaceId);
    for (const membership of memberships) {
      if (membership.visitingFrom === undefined || wanted.get(membership.memberId) === membership.visitingFrom) continue;
      await k.store.deleteMembership(spaceId, membership.memberId);
      await k.store.deleteReadMarks(spaceId, membership.memberId);
      await k.appendNext(spaceId, at, { type: 'membership', membership, action: 'removed', ...(by ? { by } : {}) });
      // A visitor holds no position and runs no space; these keep that true if something ever gave it one.
      const acted = by ?? { memberId: membership.memberId, actingMode: 'direct' as const };
      await vacateOnLeave(k, spaceId, membership.memberId, acted, at);
      await driLeft(k, spaceId, membership.memberId, by, at);
      changes.push({ spaceId, memberId: membership.memberId, action: 'removed' });
    }
    for (const [memberId, visitingFrom] of wanted) {
      if (memberships.some((m) => m.memberId === memberId && (m.visitingFrom === undefined || m.visitingFrom === visitingFrom))) continue;
      const membership: Membership = { spaceId, memberId, joinedAt: at, visitingFrom };
      await k.store.putMembership(membership);
      await k.appendNext(spaceId, at, { type: 'membership', membership, action: 'joined', ...(by ? { by } : {}) });
      changes.push({ spaceId, memberId, action: 'joined' });
    }
  }
  return changes;
}

/** After the commit: each agent whose visit began or ended hears it on its own connections, as any member added to or removed from a space does. */
export function publishVisits(k: Kernel, visits: readonly VisitChange[], by: string, at: string): void {
  for (const v of visits) {
    k.hub.publishToMember(v.memberId, v.action === 'joined' ? { kind: 'space_added', spaceId: v.spaceId, spaceKind: 'shared', by, at } : { kind: 'space_removed', spaceId: v.spaceId, by, at });
  }
}

/**
 * Before a space is deleted (core/spaces.ts): the spaces that reported to it
 * report to none, each told on its own log, and every visit it was part of
 * ends, so no space keeps the agent of one that is gone. Harbor's act, with
 * no `by`.
 */
export async function detachReporting(k: Kernel, spaceId: string, at: string): Promise<VisitChange[]> {
  const space = await k.store.getSpace(spaceId);
  if (!space) return [];
  const below = await k.store.listSpacesReportingTo(spaceId);
  if (!space.reportsTo && below.length === 0) return [];
  const around = [...(space.reportsTo ? [space.reportsTo.spaceId] : []), ...below.map((s) => s.id)];
  return k.locked([spaceId, ...around], async () => {
    for (const id of [spaceId, ...below.map((s) => s.id)]) {
      const current = await k.store.getSpace(id);
      if (!current?.reportsTo) continue;
      const { reportsTo: _gone, ...next } = current;
      await k.store.putSpace(next);
      await k.appendNext(id, at, { type: 'space_reports_to_changed', space: next });
    }
    return syncVisitors(k, [spaceId, ...around], undefined, at);
  });
}

/** The agent a space's reports go to in the space it reports to, as it stands now (protocol `reportsToAgent`). */
export async function reportsToIn(k: Kernel, reportsTo: NonNullable<Space['reportsTo']>, parent: Space): Promise<string | undefined> {
  const members = new Set((await k.store.listMemberships(parent.id)).filter((m) => m.visitingFrom === undefined).map((m) => m.memberId));
  return reportsToAgent(reportsTo, parent, (id) => members.has(id));
}

/**
 * What an invocation tells an agent that is a visitor in the space it was
 * asked in (Invocation.where.visiting): the space it is the agent of, and
 * the agent its reports go to here.
 */
export async function visitOf(k: Kernel, space: Space, agentId: string): Promise<{ visiting?: NonNullable<Invocation['where']['visiting']> }> {
  if (space.kind !== 'shared') return {};
  const membership = await k.store.getMembership(space.id, agentId);
  if (membership?.visitingFrom === undefined) return {};
  const home = await k.store.getSpace(membership.visitingFrom);
  if (!home) return {};
  const to = home.reportsTo?.spaceId === space.id ? await reportsToIn(k, home.reportsTo, space) : undefined;
  return { visiting: { home: { spaceId: home.id, name: home.name }, ...(to ? { reportsTo: to } : {}) } };
}
