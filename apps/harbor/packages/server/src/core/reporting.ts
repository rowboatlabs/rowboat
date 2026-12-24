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
// The setting is a shortcut for what a member can also do by hand (Arjun,
// 2026-12-19: "you should be able to do both"). A space's own agent can be
// added to any shared space and removed from it like any member
// (core/spaces.ts), and anywhere but at home its membership is a visit. What
// the setting adds is the visit to the space reported to, made here when the
// setting is, or when the space's agent is turned on, and ended when the
// setting is cleared; and the reporting itself, which an agent is told of
// only in the space its own reports to (`visitOf`).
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
      // The visit follows the setting: out of the space it reported to, into the one it reports to now.
      const visits: VisitChange[] = [];
      const was = current.reportsTo?.spaceId;
      const now = next.reportsTo?.spaceId;
      if (current.agentId && was !== now) {
        if (was) visits.push(...(await endVisit(this.k, was, current.agentId, by, at)));
        if (now) visits.push(...(await beginVisit(this.k, now, current.agentId, spaceId, by, at)));
      }
      return { updated: next, visits };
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
    if (!space?.reportsTo || !space.agentId) return;
    const above = space.reportsTo.spaceId;
    const agentId = space.agentId;
    const at = this.k.now();
    const visits = await this.k.locked([spaceId, above], () => beginVisit(this.k, above, agentId, spaceId, by, at));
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

/** The space a member is the own agent of, when it is one. */
export async function homeOf(k: Kernel, memberId: string): Promise<Space | undefined> {
  return k.store.getSpaceOfAgent(memberId);
}

/** Inside the space lock: a space's own agent joins a space that is not its own, as a visitor from `home`. */
export async function joinAsVisitor(k: Kernel, spaceId: string, memberId: string, home: string, by: Attribution | undefined, at: string): Promise<Membership> {
  const membership: Membership = { spaceId, memberId, joinedAt: at, visitingFrom: home };
  await k.store.putMembership(membership);
  await k.appendNext(spaceId, at, { type: 'membership', membership, action: 'joined', ...(by ? { by } : {}) });
  return membership;
}

/** Inside the space lock: the agent visits the space, unless it is in it already (added by hand, or by the chart). */
export async function beginVisit(k: Kernel, spaceId: string, agentId: string, home: string, by: Attribution | undefined, at: string): Promise<VisitChange[]> {
  if (!(await k.store.getSpace(spaceId)) || (await k.store.getMembership(spaceId, agentId))) return [];
  await joinAsVisitor(k, spaceId, agentId, home, by, at);
  return [{ spaceId, memberId: agentId, action: 'joined' }];
}

/** Inside the space lock: the agent's visit to the space ends. A membership that is no visit is left alone. */
export async function endVisit(k: Kernel, spaceId: string, agentId: string, by: Attribution | undefined, at: string): Promise<VisitChange[]> {
  const membership = await k.store.getMembership(spaceId, agentId);
  if (membership?.visitingFrom === undefined) return [];
  await k.store.deleteMembership(spaceId, agentId);
  await k.store.deleteReadMarks(spaceId, agentId);
  await k.appendNext(spaceId, at, { type: 'membership', membership, action: 'removed', ...(by ? { by } : {}) });
  // As for any member who leaves (core/spaces.ts): the positions it held there, and the space if it ran it.
  await vacateOnLeave(k, spaceId, agentId, by ?? { memberId: agentId, actingMode: 'direct' }, at);
  await driLeft(k, spaceId, agentId, by, at);
  return [{ spaceId, memberId: agentId, action: 'removed' }];
}

/** After the commit: each agent whose visit began or ended hears it on its own connections, as any member added to or removed from a space does. */
export function publishVisits(k: Kernel, visits: readonly VisitChange[], by: string, at: string): void {
  for (const v of visits) {
    k.hub.publishToMember(v.memberId, v.action === 'joined' ? { kind: 'space_added', spaceId: v.spaceId, spaceKind: 'shared', by, at } : { kind: 'space_removed', spaceId: v.spaceId, by, at });
  }
}

/**
 * Before a space is deleted (core/spaces.ts): the spaces that reported to it
 * report to none, each told on its own log, and its own agent's visits end
 * wherever it was, so no space keeps the agent of one that is gone. Harbor's
 * act, with no `by`.
 */
export async function detachReporting(k: Kernel, spaceId: string, at: string): Promise<VisitChange[]> {
  const space = await k.store.getSpace(spaceId);
  if (!space) return [];
  const below = await k.store.listSpacesReportingTo(spaceId);
  const visited = space.agentId ? (await k.store.listSpacesFor(space.agentId)).filter((s) => s.id !== spaceId).map((s) => s.id) : [];
  if (below.length === 0 && visited.length === 0) return [];
  return k.locked([spaceId, ...below.map((s) => s.id), ...visited], async () => {
    for (const { id } of below) {
      const current = await k.store.getSpace(id);
      if (current?.reportsTo?.spaceId !== spaceId) continue;
      const { reportsTo: _gone, ...next } = current;
      await k.store.putSpace(next);
      await k.appendNext(id, at, { type: 'space_reports_to_changed', space: next });
    }
    const changes: VisitChange[] = [];
    for (const id of visited) changes.push(...(await endVisit(k, id, space.agentId!, undefined, at)));
    return changes;
  });
}

/** The agent a space's reports go to in the space it reports to, as it stands now (protocol `reportsToAgent`). */
export async function reportsToIn(k: Kernel, reportsTo: NonNullable<Space['reportsTo']>, parent: Space): Promise<string | undefined> {
  const members = new Set((await k.store.listMemberships(parent.id)).filter((m) => m.visitingFrom === undefined).map((m) => m.memberId));
  return reportsToAgent(reportsTo, parent, (id) => members.has(id));
}

/**
 * What an invocation tells an agent that is a visitor in the space it was
 * asked in (Invocation.where.visiting): the space it is the agent of, and,
 * only when that space reports to this one, that it reports here and the
 * agent its reports go to (Arjun, 2026-12-19: "the reporting wording is
 * added only if 'reporting' is set").
 */
export async function visitOf(k: Kernel, space: Space, agentId: string): Promise<{ visiting?: NonNullable<Invocation['where']['visiting']> }> {
  if (space.kind !== 'shared') return {};
  const membership = await k.store.getMembership(space.id, agentId);
  if (membership?.visitingFrom === undefined) return {};
  const home = await k.store.getSpace(membership.visitingFrom);
  if (!home) return {};
  const reports = home.reportsTo?.spaceId === space.id;
  const to = reports ? await reportsToIn(k, home.reportsTo!, space) : undefined;
  // In a person's Home (2026-12-24, core/home.ts) it is told whose, and what it is there for.
  return { visiting: { home: { spaceId: home.id, name: home.name }, reports, ...(to ? { reportsTo: to } : {}), ...(space.homeOf ? { homeOf: space.homeOf } : {}) } };
}

/**
 * Whether an agent keeps to its own people in this space, and this author is
 * not one (2026-12-19, Space.agentHomeOnly; Arjun: "only the owner or
 * members of the home channel can invoke it if that flag is set"): the name
 * of its own space when so, for the refusal's words. Its people are its
 * owner, the members of its own space, and the agent its reports go to here,
 * which must be able to ask it for work.
 */
export async function homeOnlyFor(k: Kernel, space: Space, agent: { id: string; ownerId?: string | undefined }, authorId: string): Promise<string | undefined> {
  if (space.kind !== 'shared' || space.agentId === agent.id) return undefined;
  const home = await homeOf(k, agent.id);
  if (!home?.agentHomeOnly || home.id === space.id) return undefined;
  if (authorId === agent.ownerId) return undefined;
  const there = await k.store.getMembership(home.id, authorId);
  if (there && there.visitingFrom === undefined) return undefined;
  if (home.reportsTo?.spaceId === space.id && (await reportsToIn(k, home.reportsTo, space)) === authorId) return undefined;
  return home.name;
}
