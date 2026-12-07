import {
  chartTemplate,
  taskIsLive,
  type ApplyChart,
  type Attribution,
  type Chart,
  type ChartOp,
  type ChartProposal,
  type Invocation,
  type ManualSpec,
  type Member,
  type Membership,
  type Message,
  type Position,
  type ProposeChart,
  type Routes,
  type Space,
  type Task,
  type Team,
} from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import { canAccessSpace, canApplyChart, canBeDri, canChangeChartIn, canDismissChartProposal, canHoldAlongChain, canHoldPosition, canManagePosition, canPlaceAtTop, canWriteSpace, enforce } from '../policy.js';
import type { StoredPosition, StoredTeam } from '../store.js';
import type { Assets } from './assets.js';
import { chartProposalBody, positionsFilledBody, type NewHolder } from './chart-card.js';
import type { Feed, PostBatch } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';
import { DEPTH_MAX, channelOf, loadChart, teamAt, type ChartState } from './positions.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat), as
// one tree of positions with named teams (2026-12-02, Arjun: "a team is a
// named collection of positions … not every position is part of a named
// team … a named team is a convenience, when a few positions are governed
// by a manager … a named team could default to a separate channel"; "an
// agent can report to another agent").
//
// A position reports to a position, stored. A team is a name on a manager's
// position, its head, covering everything under it down to the next named
// team, and points at a space, its channel. Positions under no named team
// are the default team, whose channel is the org's default space. A
// position's channel is where its holder talks, its manual lives and its
// tasks are (positions.ts `channelOf`). Naming a team makes it a channel of
// its own by default, open and autonomous, run by the head when the head is
// an agent that can be a DRI; it may instead share a space. The DRI is the
// space's setting (spec §5 Autonomous spaces): a chart change sets it only
// when it makes the space, and never changes it after.
//
// The chart is an org fact, as roles and profiles are, and not on any
// space's log: a member sees the positions whose channels they can read, so
// one change looks different to each of them, and every member is told only
// that the chart changed (`chart_changed`) and reads it again.
//
// It changes one way: a batch of changes applied in order, all or none
// (`apply`). A gesture on the canvas, a draft, an agent's proposal and a
// template are all a batch. A change can reach several spaces at once (a
// new team's space, the channels holders join, the tasks that follow a
// position), so it runs under the chart lock (kernel.ts `lockedChart`): the
// plan is worked out from what is read, every space it will write is locked,
// the plan is worked out again against what is now fixed, and only then is
// anything written.
//
// Applying is a person's act (policy.ts `canApplyChart`). An agent proposes
// (`propose`): the proposal is a card in a space, and a person who manages
// what it touches applies it, adjusted or as it is.

export type DismissChartProposalInput = z.infer<Routes['dismissChartProposal']['request']>;

export interface ApplyChartResult {
  chart: Chart;
  created: { positions: Record<string, string>; teams: Record<string, string> };
}

/** A position while a batch is worked out. `manualSpec` is a manual the batch set: null clears it. */
interface WorkingPosition extends StoredPosition {
  manualSpec?: ManualSpec | null;
  /** Made by this batch, so the member applying it manages it. */
  fresh?: boolean;
}

interface WorkingTeam extends StoredTeam {
  fresh: boolean;
}

/** A space this batch makes, for a new team's own channel. */
interface NewSpace {
  id: string;
  name: string;
  visibility: Space['visibility'];
  autonomous: boolean;
  /** The team it was made for: its head's holder is the DRI, when they can be one. */
  forTeam: string;
}

interface Plan {
  state: { positions: Map<string, WorkingPosition>; teams: Map<string, WorkingTeam>; defaultSpaceId?: string };
  before: ChartState;
  spaces: Map<string, Space>;
  newSpaces: Map<string, NewSpace>;
  removedPositions: Set<string>;
  removedTeams: Set<string>;
  dirtyPositions: Set<string>;
  dirtyTeams: Set<string>;
  renamedTeams: Set<string>;
  /** The positions the batch changes directly, its rules are checked on: made, changed, moved, or moved up by a removal. */
  touched: Set<string>;
  /** Positions given a new manager. */
  moved: Set<string>;
  /** The existing spaces the batch acts in: the member applying it must be in each. */
  actSpaces: Set<string>;
  /** Of those, the ones it writes to: each must take writes. */
  writeSpaces: Set<string>;
  created: { positions: Record<string, string>; teams: Record<string, string> };
  /** Every existing space the batch writes to. */
  lockSpaces: string[];
}

/** The most live tasks read to say what each position is working on. */
const WORK_MAX = 2_000;
/** Which of a position's live tasks the chart shows as its current one. */
const CURRENT_RANK: Record<Task['status'], number> = { in_progress: 0, in_review: 1, blocked: 2, open: 3, done: 9, cancelled: 9 };

const isRef = (value: string): boolean => value.startsWith('new:');

/** The holder of the head of the nearest named team above a team: who joins its channel (membership flows down). */
function headAbove(state: ChartState, team: StoredTeam): { teamId?: string; holder?: string } {
  const up = state.positions.get(team.headId)?.reportsTo;
  const above = up !== undefined ? teamAt(state, up) : undefined;
  if (!above) return {};
  const holder = state.positions.get(above.headId)?.holder;
  return { teamId: above.id, ...(holder ? { holder } : {}) };
}

export class OrgChart {
  constructor(
    private readonly k: Kernel,
    private readonly feed: Feed,
    private readonly assets: Assets,
  ) {}

  /** The chart as the caller may see it. */
  async read(ctx: ActorCtx): Promise<Chart> {
    await this.k.requireOrgMember(ctx);
    return this.chartFor(ctx.memberId);
  }

  async apply(ctx: ActorCtx, input: ApplyChart): Promise<ApplyChartResult> {
    enforce(canApplyChart(ctx, input.actingMode));
    await this.k.requireOrgMember(ctx);
    this.k.guardWrite();
    const actor = (await this.k.store.getMember(ctx.memberId))!;
    const by = this.k.attributionOf(ctx, input);
    // New ids before the lock, so the plan names the same spaces each time it is worked out.
    const ids: string[] = [];
    const idAt = (n: number): string => {
      while (ids.length <= n) ids.push(this.k.ulid());
      return ids[n]!;
    };

    const batches = new Map<string, { space: Space; batch: PostBatch }>();
    const added: Membership[] = [];
    const created = await this.k.lockedChart(async (lockSpaces) => {
      let plan = await this.plan(actor, input.ops, by, 'apply', idAt);
      const proposal = input.proposal;
      const locked = new Set<string>();
      // Lock, then work the plan out again: a member may have left a channel while this waited for it.
      for (let round = 0; round < 3; round++) {
        const wanted = [...plan.lockSpaces, ...(proposal ? [proposal.spaceId] : [])].filter((id) => !locked.has(id));
        if (wanted.length === 0) break;
        await lockSpaces(wanted);
        for (const id of wanted) locked.add(id);
        plan = await this.plan(actor, input.ops, by, 'apply', idAt);
      }
      if (plan.lockSpaces.some((id) => !locked.has(id))) throw new HarborError('internal', 'the org chart kept changing under this change: try again');
      await this.write(ctx, by, plan, batches, added);
      if (proposal) await this.markApplied(ctx, proposal, by);
      this.k.chartChanged();
      return plan.created;
    });
    for (const { space, batch } of batches.values()) this.feed.settle(space, batch);
    for (const m of added) this.k.hub.publishToMember(m.memberId, { kind: 'space_added', spaceId: m.spaceId, spaceKind: 'shared', by: ctx.memberId, at: m.joinedAt });
    return { chart: await this.chartFor(ctx.memberId), created };
  }

  /**
   * Chart changes for a person to apply. The batch is worked out as applying
   * it would be, but for who may apply it, so one that could never apply is
   * refused here with why; then its card is posted in the space.
   */
  async propose(ctx: ActorCtx, spaceId: string, input: ProposeChart): Promise<{ proposal: ChartProposal; message: Message; invocations: Invocation[] }> {
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const proposer = (await this.k.store.getMember(ctx.memberId))!;
    const by = this.k.attributionOf(ctx, input);
    const ops = input.ops ?? chartTemplate(input.template!, input.leads!);
    await this.plan(proposer, ops, by, 'propose', () => this.k.ulid());

    const batch = this.feed.newBatch();
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const root = input.threadRoot ? await this.feed.resolveRoot(spaceId, input.threadRoot) : undefined;
      const id = this.k.ulid();
      const at = this.k.now();
      const posted = await this.feed.postWithin(
        ctx,
        space,
        { body: chartProposalBody(ops, input.note), ...(root ? { threadRoot: root.id } : {}), actingMode: input.actingMode, ...(input.agentName ? { agentName: input.agentName } : {}) },
        { chartProposal: (messageId) => ({ id, spaceId, messageId, ops, ...(input.note ? { note: input.note } : {}), state: 'open', by, at }) },
        batch,
      );
      const proposal = posted.message.chartProposal!;
      await this.k.store.putChartProposal(proposal);
      return { proposal, message: posted.message, invocations: posted.invocations };
    });
    this.feed.settle(space, batch);
    return result;
  }

  async dismiss(ctx: ActorCtx, spaceId: string, proposalId: string, input: DismissChartProposalInput): Promise<ChartProposal> {
    await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    return this.k.lockedAs(ctx, spaceId, async () => {
      const current = await this.k.store.getChartProposal(spaceId, proposalId);
      if (!current) throw new HarborError('not_found', 'no such chart proposal');
      if (current.state !== 'open') return current; // idempotent, no event
      enforce(canDismissChartProposal(ctx, input.actingMode, current));
      const at = this.k.now();
      const proposal: ChartProposal = { ...current, state: 'dismissed', decidedBy: by, decidedAt: at };
      await this.k.store.putChartProposal(proposal);
      await this.k.appendNext(spaceId, at, { type: 'chart_proposal', proposal, by });
      return proposal;
    });
  }

  // --- reading ------------------------------------------------------------------

  private async chartFor(memberId: string): Promise<Chart> {
    const [state, spaces, mine] = await Promise.all([loadChart(this.k), this.k.store.listAllSpaces(), this.k.store.listSpacesFor(memberId)]);
    const spaceById = new Map(spaces.map((s) => [s.id, s]));
    const member = new Set(mine.map((s) => s.id));
    // A position with no channel (the default team, in an org with no default space) is everyone's to see.
    const readable = (spaceId: string | undefined): boolean => {
      if (spaceId === undefined) return true;
      const space = spaceById.get(spaceId);
      return !!space && space.kind === 'shared' && (member.has(spaceId) || space.visibility === 'open');
    };
    const channel = new Map<string, string | undefined>();
    for (const p of state.positions.values()) channel.set(p.id, channelOf(state, p.id));
    const seen = [...state.positions.values()].filter((p) => readable(channel.get(p.id)));
    const seenIds = new Set(seen.map((p) => p.id));
    const seenTeams = [...state.teams.values()].filter((t) => spaceById.has(t.spaceId) && readable(t.spaceId));
    const liveSpaces = [...new Set([...seen.flatMap((p) => (channel.get(p.id) ? [channel.get(p.id)!] : [])), ...seenTeams.map((t) => t.spaceId)])];
    const live = await this.k.store.countLiveTasks(liveSpaces);

    const work = new Map<string, { live: number; current?: Task }>();
    for (const task of await this.k.store.listLiveTasksWithPosition(liveSpaces, WORK_MAX)) {
      // A task counts for its position only in that position's channel: one left behind by a move is not its work.
      if (channel.get(task.position!) !== task.spaceId) continue;
      const at = work.get(task.position!) ?? { live: 0 };
      at.live += 1;
      if (!at.current || CURRENT_RANK[task.status] < CURRENT_RANK[at.current.status]) at.current = task;
      work.set(task.position!, at);
    }

    const positions: Position[] = [];
    for (const p of seen) {
      const ch = channel.get(p.id);
      const manual = p.manual && ch ? await this.k.store.getAssetById(ch, p.manual) : undefined;
      const doing = work.get(p.id);
      const team = teamAt(state, p.id);
      positions.push({
        id: p.id,
        title: p.title,
        ...(p.holder ? { holder: p.holder } : {}),
        ...(manual && manual.state === 'live' ? { manual: { assetId: manual.id, path: manual.path } } : {}),
        ...(p.reportsTo !== undefined ? (seenIds.has(p.reportsTo) ? { reportsTo: p.reportsTo } : { reportsToHidden: true }) : {}),
        ...(team ? { teamId: team.id } : {}),
        ...(ch ? { spaceId: ch } : {}),
        liveTasks: doing?.live ?? 0,
        ...(doing?.current ? { current: { taskId: doing.current.id, title: doing.current.title, status: doing.current.status } } : {}),
        createdBy: p.createdBy,
        createdAt: p.createdAt,
        ...(p.updatedBy ? { updatedBy: p.updatedBy } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
      });
    }
    const teams: Team[] = seenTeams.map((t) => {
      const space = spaceById.get(t.spaceId)!;
      return {
        id: t.id,
        headId: t.headId,
        name: t.name,
        ...(t.purpose ? { purpose: t.purpose } : {}),
        spaceId: t.spaceId,
        spaceName: space.name,
        visibility: space.visibility,
        archived: space.archived,
        autonomous: space.autonomous === true,
        ...(space.autonomous && space.dri ? { dri: space.dri } : {}),
        liveTasks: live.get(t.spaceId) ?? 0,
        createdBy: t.createdBy,
        createdAt: t.createdAt,
        ...(t.updatedBy ? { updatedBy: t.updatedBy } : {}),
        ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}),
      };
    });
    const fallback = state.defaultSpaceId ? spaceById.get(state.defaultSpaceId) : undefined;
    return { positions, teams, ...(fallback ? { defaultSpace: { spaceId: fallback.id, name: fallback.name } } : {}) };
  }

  // --- working a batch out --------------------------------------------------------

  /**
   * What a batch does to the chart, or why it cannot: nothing is written.
   * Applying checks who may (`apply`); proposing checks everything else
   * (`propose`), since the proposer is not the one who will apply it. Either
   * way a member names only what they can see, and what they cannot see
   * answers as not there. `idAt` gives the n-th new id, the same each time
   * the plan is worked out.
   */
  private async plan(actor: Member, ops: readonly ChartOp[], by: Attribution, mode: 'apply' | 'propose', idAt: (n: number) => string): Promise<Plan> {
    const at = this.k.now();
    let nextId = 0;
    const newId = (): string => idAt(nextId++);
    const [stored, allSpaces, mine] = await Promise.all([loadChart(this.k), this.k.store.listAllSpaces(), this.k.store.listSpacesFor(actor.id)]);
    const spaces = new Map(allSpaces.map((s) => [s.id, s]));
    const memberOf = new Set(mine.map((s) => s.id));
    const readable = (spaceId: string | undefined): boolean => {
      if (spaceId === undefined) return true;
      const space = spaces.get(spaceId);
      return !!space && space.kind === 'shared' && (memberOf.has(spaceId) || space.visibility === 'open');
    };

    const before: ChartState = stored;
    const positions = new Map<string, WorkingPosition>([...stored.positions.values()].map((p) => [p.id, { ...p }]));
    const teams = new Map<string, WorkingTeam>([...stored.teams.values()].map((t) => [t.id, { ...t, fresh: false }]));
    const state: Plan['state'] = { positions, teams, ...(stored.defaultSpaceId ? { defaultSpaceId: stored.defaultSpaceId } : {}) };
    const plan: Plan = {
      state, before, spaces,
      newSpaces: new Map(),
      removedPositions: new Set(), removedTeams: new Set(),
      dirtyPositions: new Set(), dirtyTeams: new Set(), renamedTeams: new Set(),
      touched: new Set(), moved: new Set(),
      actSpaces: new Set(), writeSpaces: new Set(),
      created: { positions: {}, teams: {} },
      lockSpaces: [],
    };
    const positionRefs = new Map<string, string>();
    const teamRefs = new Map<string, string>();
    const isNew = (spaceId: string): boolean => plan.newSpaces.has(spaceId);

    /** Does the member hold this position (when `self`) or one above it, on the chart as it stood before the batch? */
    const holdsAbove = (positionId: string, self: boolean): boolean => {
      let up: string | undefined = self ? positionId : before.positions.get(positionId)?.reportsTo;
      for (let depth = 0; up !== undefined && depth < DEPTH_MAX; depth++) {
        if (before.positions.get(up)?.holder === actor.id) return true;
        up = before.positions.get(up)?.reportsTo;
      }
      return false;
    };
    /** Changing a position, or a team named on it: an admin, or a person above it (a manager edits their subtree). */
    const manages = (p: WorkingPosition): void => {
      if (mode === 'propose' || p.fresh) return;
      enforce(canManagePosition(actor, holdsAbove(p.id, false), p.title));
    };
    /** Putting a position under another: an admin, or the person who holds that one or a position above it. */
    const placeUnder = (parentId: string | undefined): void => {
      if (mode === 'propose') return;
      if (parentId === undefined) return enforce(canPlaceAtTop(actor));
      const parent = positions.get(parentId)!;
      if (parent.fresh) return;
      enforce(canManagePosition(actor, holdsAbove(parentId, true), `${parent.title}, or ${parent.title} itself`));
    };
    const atTop = (): void => {
      if (mode === 'apply') enforce(canPlaceAtTop(actor));
    };
    const canSee = (p: WorkingPosition): boolean => !!p.fresh || readable(channelOf(before, p.id));
    const positionOf = (ref: string): WorkingPosition => {
      const id = isRef(ref) ? positionRefs.get(ref) : ref;
      const p = id !== undefined ? positions.get(id) : undefined;
      if (!p || !canSee(p)) throw new HarborError('invalid_request', isRef(ref) ? `no position ${ref} earlier in these changes` : `no position ${ref} that you can see`);
      return p;
    };
    const teamOf = (ref: string): WorkingTeam => {
      const id = isRef(ref) ? teamRefs.get(ref) : ref;
      const t = id !== undefined ? teams.get(id) : undefined;
      if (!t || !(t.fresh || readable(before.teams.get(t.id)?.spaceId))) throw new HarborError('invalid_request', isRef(ref) ? `no team ${ref} earlier in these changes` : `no team ${ref} that you can see`);
      return t;
    };
    const nameRef = (ref: string): void => {
      if (positionRefs.has(ref) || teamRefs.has(ref)) throw new HarborError('invalid_request', `${ref} is used twice`);
    };
    /** Nothing in an archived channel changes until it is unarchived. */
    const live = (spaceId: string | undefined, what: string): void => {
      const space = spaceId !== undefined ? spaces.get(spaceId) : undefined;
      if (space?.archived) throw new HarborError('invalid_request', `${what} is in ${space.name}, which is archived: unarchive it to change it`);
    };
    const liveAt = (p: WorkingPosition): void => live(channelOf(state, p.id), p.title);
    /**
     * A team's channel a change names: an existing shared space, which the
     * member applying it must be in (one proposing it, able to read), or the
     * channel of a team named earlier in the batch, by that team's ref.
     */
    const channelRef = (ref: string): string => {
      if (isRef(ref)) {
        const id = teamRefs.get(ref);
        const t = id !== undefined ? teams.get(id) : undefined;
        if (!t) throw new HarborError('invalid_request', `no team ${ref} earlier in these changes`);
        return t.spaceId;
      }
      const space = spaces.get(ref);
      // Putting a team in a space is an act in it, so its members do it; anyone else is told no more than that it is not there.
      if (!space || space.kind !== 'shared' || !(mode === 'apply' ? memberOf.has(space.id) : readable(space.id))) throw new HarborError('invalid_request', `no space ${ref} that you are a member of`);
      if (space.archived) throw new HarborError('invalid_request', `${space.name} is archived: unarchive it to put a team in it`);
      return space.id;
    };
    const change = (p: WorkingPosition): void => {
      p.updatedBy = by;
      p.updatedAt = at;
      plan.dirtyPositions.add(p.id);
      plan.touched.add(p.id);
    };
    const removeTeam = (t: WorkingTeam): void => {
      teams.delete(t.id);
      plan.dirtyTeams.delete(t.id);
      plan.renamedTeams.delete(t.id);
      if (t.fresh) {
        for (const [ref, id] of teamRefs) if (id === t.id) delete plan.created.teams[ref];
        return;
      }
      plan.removedTeams.add(t.id);
    };

    for (const op of ops) {
      switch (op.op) {
        case 'create_position': {
          const parent = op.reportsTo !== undefined ? positionOf(op.reportsTo) : undefined;
          if (parent) liveAt(parent);
          placeUnder(parent?.id);
          const count = op.count ?? 1;
          if (count > 1 && (op.holder !== undefined || op.ref !== undefined)) throw new HarborError('invalid_request', 'several positions at once take no holder and no ref: fill them one by one');
          if (op.ref !== undefined) nameRef(op.ref);
          for (let i = 0; i < count; i++) {
            const p: WorkingPosition = {
              id: newId(),
              title: op.title,
              ...(parent ? { reportsTo: parent.id } : {}),
              ...(op.holder ? { holder: op.holder } : {}),
              ...(op.manual ? { manualSpec: op.manual } : {}),
              createdBy: by,
              createdAt: at,
              fresh: true,
            };
            positions.set(p.id, p);
            plan.dirtyPositions.add(p.id);
            plan.touched.add(p.id);
            if (op.ref !== undefined) {
              positionRefs.set(op.ref, p.id);
              plan.created.positions[op.ref] = p.id;
            }
          }
          break;
        }
        case 'update_position': {
          const p = positionOf(op.position);
          liveAt(p);
          if (op.title !== undefined || op.holder !== undefined || op.manual !== undefined) manages(p);
          if (op.title !== undefined) p.title = op.title;
          if (op.holder !== undefined) {
            if (op.holder === null) delete p.holder;
            else p.holder = op.holder;
          }
          if (op.manual !== undefined) p.manualSpec = op.manual;
          if (op.reportsTo !== undefined) {
            const parent = op.reportsTo === null ? undefined : positionOf(op.reportsTo);
            if (parent?.id === p.id) throw new HarborError('invalid_request', 'a position cannot report to itself');
            if (parent?.id !== p.reportsTo) {
              // Moving a position is an act of whoever manages where it was and where it goes: its own holder cannot lift it out.
              if (mode === 'apply' && !p.fresh) {
                if (p.reportsTo === undefined) atTop();
                else manages(p);
              }
              if (parent) liveAt(parent);
              placeUnder(parent?.id);
              if (parent) p.reportsTo = parent.id;
              else delete p.reportsTo;
              plan.moved.add(p.id);
            }
          }
          change(p);
          break;
        }
        case 'remove_position': {
          const p = positionOf(op.position);
          if (mode === 'apply' && !p.fresh) {
            if (p.reportsTo === undefined) atTop();
            else manages(p);
          }
          // Its direct reports move up to its manager (a root's become roots), so nothing is left reporting to no one by accident.
          for (const r of positions.values()) {
            if (r.reportsTo !== p.id) continue;
            if (p.reportsTo !== undefined) r.reportsTo = p.reportsTo;
            else delete r.reportsTo;
            plan.moved.add(r.id);
            change(r);
          }
          for (const t of [...teams.values()]) if (t.headId === p.id) removeTeam(t);
          positions.delete(p.id);
          plan.dirtyPositions.delete(p.id);
          plan.touched.delete(p.id);
          plan.moved.delete(p.id);
          if (p.fresh) {
            // One the batch made and then removed was never there: its ref names nothing in the answer.
            for (const [ref, id] of positionRefs) if (id === p.id) delete plan.created.positions[ref];
          } else plan.removedPositions.add(p.id);
          break;
        }
        case 'name_team': {
          const head = positionOf(op.position);
          liveAt(head);
          manages(head);
          const already = [...teams.values()].find((t) => t.headId === head.id);
          if (already) throw new HarborError('invalid_request', `${head.title} already heads ${already.name}`);
          if (op.ref !== undefined) nameRef(op.ref);
          const id = newId();
          let spaceId: string;
          if (op.space !== undefined) {
            // A shared channel is the space's own: who can find it and whether it is autonomous are set there.
            if (op.visibility !== undefined || op.autonomous !== undefined) throw new HarborError('invalid_request', `${op.name} shares a channel: its visibility and autonomy are that space's, so leave them out`);
            spaceId = channelRef(op.space);
          } else {
            spaceId = newId();
            plan.newSpaces.set(spaceId, { id: spaceId, name: op.name, visibility: op.visibility ?? 'open', autonomous: op.autonomous !== false, forTeam: id });
          }
          const team: WorkingTeam = { id, headId: head.id, name: op.name, spaceId, ...(op.purpose ? { purpose: op.purpose } : {}), createdBy: by, createdAt: at, fresh: true };
          teams.set(id, team);
          plan.dirtyTeams.add(id);
          if (op.ref !== undefined) {
            teamRefs.set(op.ref, id);
            plan.created.teams[op.ref] = id;
          }
          break;
        }
        case 'update_team': {
          const t = teamOf(op.team);
          live(t.spaceId, t.name);
          manages(positions.get(t.headId)!);
          if (op.name !== undefined && op.name !== t.name) {
            t.name = op.name;
            plan.renamedTeams.add(t.id);
          }
          if (op.purpose !== undefined) {
            if (op.purpose === null) delete t.purpose;
            else t.purpose = op.purpose;
          }
          if (op.space !== undefined) t.spaceId = channelRef(op.space);
          t.updatedBy = by;
          t.updatedAt = at;
          plan.dirtyTeams.add(t.id);
          break;
        }
        case 'unname_team': {
          const t = teamOf(op.team);
          manages(positions.get(t.headId)!);
          removeTeam(t);
          break;
        }
      }
    }

    // A channel the batch made that no team is left in was never needed (a team named, then moved or unnamed).
    const inUse = new Set([...teams.values()].map((t) => t.spaceId));
    for (const id of [...plan.newSpaces.keys()]) if (!inUse.has(id)) plan.newSpaces.delete(id);
    // A new channel is named after the team it was made for, as that team is named when the batch ends.
    for (const space of plan.newSpaces.values()) {
      const t = teams.get(space.forTeam);
      if (t && t.spaceId === space.id) space.name = t.name;
    }

    // --- the chart the batch leaves must still be a chart -------------------------
    for (const id of plan.moved) {
      let up = positions.get(id)?.reportsTo;
      for (let depth = 0; up !== undefined; depth++) {
        if (up === id || depth > DEPTH_MAX) throw new HarborError('invalid_request', `${positions.get(id)!.title} would report to itself, through the positions under it`);
        up = positions.get(up)?.reportsTo;
      }
    }
    // No member holds a box below another they hold (2026-12-04): checked for every box whose holder or line of
    // reporting the batch changed, which is what it touched and everything under what it touched or moved.
    const affected = new Set<string>(plan.touched);
    const under = (id: string): void => {
      for (const r of positions.values()) if (r.reportsTo === id && !affected.has(r.id)) { affected.add(r.id); under(r.id); }
    };
    for (const id of [...plan.touched, ...plan.moved]) under(id);
    for (const id of affected) {
      const p = positions.get(id);
      if (!p?.holder) continue;
      const above: string[] = [];
      for (let up = p.reportsTo, depth = 0; up !== undefined && depth < DEPTH_MAX; depth++) {
        const holder = positions.get(up)?.holder;
        if (holder !== undefined) above.push(holder);
        up = positions.get(up)?.reportsTo;
      }
      if (!above.includes(p.holder)) continue;
      const nameOf = async (memberId: string | undefined, fallback: string): Promise<string> => (memberId ? (await this.k.store.getMember(memberId))?.displayName ?? memberId : fallback);
      const manager = p.reportsTo !== undefined ? positions.get(p.reportsTo) : undefined;
      enforce(canHoldAlongChain({ id: p.holder, name: await nameOf(p.holder, p.title) }, above, { ...(manager?.holder ? { id: manager.holder } : {}), name: await nameOf(manager?.holder, manager?.title ?? p.title) }));
    }
    for (const id of plan.touched) {
      const p = positions.get(id);
      if (!p) continue;
      const was = before.positions.get(id);
      if (p.holder !== undefined && (!was || was.holder !== p.holder)) enforce(canHoldPosition(await this.k.store.getMember(p.holder), p.holder));
      if (p.reportsTo === undefined) {
        // No one above to take what it cannot settle (spec §5 The org chart and teams): a chain of who reports to whom ends at a person.
        const holder = p.holder !== undefined ? await this.k.store.getMember(p.holder) : undefined;
        if (!holder || holder.kind !== 'human') throw new HarborError('invalid_request', `a position at the top of the chart is held by a person: ${p.title} needs one`);
      }
      if (p.manualSpec && channelOf(state, id) === undefined) throw new HarborError('invalid_request', `${p.title} has no channel for its manual: name a team at or above it, or make a space the org's default`);
    }

    // --- the spaces it acts in and writes to ---------------------------------------
    const exists = (spaceId: string | undefined): spaceId is string => spaceId !== undefined && !isNew(spaceId) && spaces.has(spaceId);
    const lock = new Set<string>();
    const act = (spaceId: string | undefined, write: boolean): void => {
      if (!exists(spaceId)) return;
      plan.actSpaces.add(spaceId);
      if (write) plan.writeSpaces.add(spaceId);
      lock.add(spaceId);
    };
    // Changing a position is an act in its channel, the one it had and the one it gets.
    for (const id of plan.touched) {
      if (before.positions.has(id)) act(channelOf(before, id), false);
      act(channelOf(state, id), true);
    }
    for (const id of plan.removedPositions) act(channelOf(before, id), false);
    // Naming, changing or unnaming a team is an act in its channel, the one it had and the one it gets.
    for (const id of plan.dirtyTeams) {
      const was = before.teams.get(id);
      if (was) act(was.spaceId, false);
      act(teams.get(id)!.spaceId, true);
    }
    for (const id of plan.removedTeams) act(before.teams.get(id)!.spaceId, false);
    // What else it writes: the channels positions arrive in or leave, with their tasks and holders, and the channels a head above joins.
    for (const p of positions.values()) {
      const was = before.positions.get(p.id);
      const from = was ? channelOf(before, p.id) : undefined;
      const to = channelOf(state, p.id);
      if (was && from === to && was.holder === p.holder) continue;
      for (const s of [from, to]) if (exists(s)) lock.add(s);
    }
    for (const t of teams.values()) {
      const was = before.teams.get(t.id);
      const above = headAbove(state, t);
      const wasAbove = was ? headAbove(before, was) : {};
      if (!was || was.spaceId !== t.spaceId || above.teamId !== wasAbove.teamId || above.holder !== wasAbove.holder) if (exists(t.spaceId)) lock.add(t.spaceId);
    }
    plan.lockSpaces = [...lock].sort();
    return plan;
  }

  // --- writing a batch ------------------------------------------------------------

  /** Inside the chart lock, with every space the plan names locked. */
  private async write(ctx: ActorCtx, by: Attribution, plan: Plan, batches: Map<string, { space: Space; batch: PostBatch }>, added: Membership[]): Promise<void> {
    const at = this.k.now();
    const { state, before } = plan;
    const { positions, teams } = state;
    const store = this.k.store;

    // A change to the chart is an act in each channel it changes, so the member must be in it, and it must take writes (kernel.ts lockedAs, for each).
    for (const id of plan.actSpaces) {
      const space = plan.spaces.get(id)!;
      enforce(canChangeChartIn(space, await store.getMembership(id, ctx.memberId)));
      if (plan.writeSpaces.has(id)) enforce(canWriteSpace(space));
    }

    // New channels first: open and autonomous unless asked otherwise, the member applying it their first member.
    const spaces = new Map(plan.spaces);
    for (const made of plan.newSpaces.values()) {
      let dri: string | undefined;
      if (made.autonomous) {
        // The DRI is the head's holder when that is an agent that can run a space; a person heads it as any member, and it runs with no DRI until one is named.
        const head = positions.get(teams.get(made.forTeam)!.headId);
        const member = head?.holder !== undefined ? await store.getMember(head.holder) : undefined;
        if (head?.holder !== undefined && canBeDri(member, head.holder) === null) dri = head.holder;
      }
      const space: Space = { id: made.id, name: made.name, createdAt: at, kind: 'shared', visibility: made.visibility, archived: false, graph: false, isDefault: false, autonomous: made.autonomous, ...(dri ? { dri } : {}) };
      await store.putSpace(space);
      spaces.set(space.id, space);
      await this.join(space.id, ctx.memberId, at, undefined, added);
    }

    // A team's new name is its channel's too, when it is that channel's only team and the channel is not the default space.
    for (const id of plan.renamedTeams) {
      const t = teams.get(id);
      if (!t || plan.newSpaces.has(t.spaceId)) continue;
      const space = spaces.get(t.spaceId);
      if (!space || space.isDefault || space.name === t.name) continue;
      if ([...teams.values()].some((o) => o.spaceId === space.id && o.id !== id)) continue;
      const renamed: Space = { ...space, name: t.name };
      await store.putSpace(renamed);
      spaces.set(space.id, renamed);
      await this.k.appendNext(space.id, at, { type: 'space_renamed', space: renamed, by });
    }

    // Manuals: a file in the position's own channel, written here or already there; one whose channel changed is copied there.
    const manualPaths = new Map<string, string>();
    for (const p of positions.values()) {
      const ch = channelOf(state, p.id);
      const was = before.positions.get(p.id);
      const wasCh = was ? channelOf(before, p.id) : undefined;
      if (p.manualSpec === null) delete p.manual;
      else if (p.manualSpec !== undefined) {
        const spec = p.manualSpec;
        if ('assetId' in spec) {
          const file = await store.getAssetById(ch!, spec.assetId);
          if (!file || file.state !== 'live') throw new HarborError('invalid_request', `no file ${spec.assetId} in ${spaces.get(ch!)?.name ?? 'its channel'}: a manual is a file in the position's own channel`);
          p.manual = file.id;
          manualPaths.set(p.id, file.path);
        } else {
          const file = await this.assets.createTextWithin(ch!, { path: spec.path, content: spec.content, reason: `Manual for ${p.title}` }, by);
          p.manual = file.id;
          manualPaths.set(p.id, file.path);
        }
      } else if (was && wasCh !== ch && p.manual !== undefined) {
        if (wasCh !== undefined && ch !== undefined) await this.copyManual(p, wasCh, p.manual, ch, by, manualPaths);
        else delete p.manual;
        p.updatedBy = by;
        p.updatedAt = at;
        plan.dirtyPositions.add(p.id);
      }
      delete p.manualSpec;
    }

    // The chart's own rows, in an order the keys allow: teams that go first; a position whose new manager is new waits for it (written
    // at the top first, then given its manager); positions removed once their reports have moved up; teams after their heads.
    for (const id of plan.removedTeams) await store.deleteTeam(id);
    const dirty = [...plan.dirtyPositions].flatMap((id) => (positions.has(id) ? [positions.get(id)!] : []));
    const stored = (p: WorkingPosition): StoredPosition => {
      const { manualSpec: _spec, fresh: _fresh, ...rest } = p;
      return rest;
    };
    const waits = (p: WorkingPosition): boolean => p.reportsTo !== undefined && !before.positions.has(p.reportsTo);
    for (const p of dirty) {
      const { reportsTo: _up, ...top } = stored(p);
      await store.putPosition(waits(p) ? top : stored(p));
    }
    for (const p of dirty) if (waits(p)) await store.putPosition(stored(p));
    for (const id of plan.removedPositions) await store.deletePosition(id);
    for (const id of plan.dirtyTeams) {
      const { fresh: _fresh, ...t } = teams.get(id)!;
      await store.putTeam(t);
    }

    // Who each channel gains: the holders these changes put in it, and the head of the team above a team (spec §5: membership flows down).
    const arrived = (p: StoredPosition): boolean => {
      if (p.holder === undefined) return false;
      const was = before.positions.get(p.id);
      return !was || was.holder !== p.holder || channelOf(before, p.id) !== channelOf(state, p.id);
    };
    for (const p of positions.values()) {
      const ch = channelOf(state, p.id);
      if (ch !== undefined && arrived(p)) await this.join(ch, p.holder!, at, by, added);
    }
    for (const t of teams.values()) {
      const was = before.teams.get(t.id);
      const above = headAbove(state, t);
      const wasAbove = was ? headAbove(before, was) : {};
      // Not on every change, or a head who left would be put back: when the team is new, changes channel, or the head above changes.
      if (above.holder !== undefined && (!was || was.spaceId !== t.spaceId || above.teamId !== wasAbove.teamId || above.holder !== wasAbove.holder)) await this.join(t.spaceId, above.holder, at, by, added);
    }

    // Tasks follow their position (spec §7 Tasks), in the channel they are in: a position that leaves it leaves them with whoever has them.
    const came = new Map<string, number>();
    const retask = async (task: Task, set: { assignee?: string | null; position?: string | null }): Promise<void> => {
      const { assignee, position, ...rest } = task;
      const nextAssignee = set.assignee === undefined ? assignee : (set.assignee ?? undefined);
      const nextPosition = set.position === undefined ? position : (set.position ?? undefined);
      if (nextAssignee === assignee && nextPosition === position) return;
      const next: Task = { ...rest, ...(nextAssignee ? { assignee: nextAssignee } : {}), ...(nextPosition ? { position: nextPosition } : {}), updatedBy: by, updatedAt: at };
      await store.putTask(next);
      await this.k.appendNext(task.spaceId, at, { type: 'task', task: next, action: 'updated', by });
    };
    for (const id of plan.removedPositions) {
      const from = channelOf(before, id);
      if (!from || !spaces.has(from)) continue;
      for (const task of await store.listTasksByPositions(from, [id])) if (taskIsLive(task.status)) await retask(task, { position: null });
    }
    for (const p of positions.values()) {
      const was = before.positions.get(p.id);
      if (!was) continue;
      const from = channelOf(before, p.id);
      const to = channelOf(state, p.id);
      if (from !== to) {
        if (from && spaces.has(from)) for (const task of await store.listTasksByPositions(from, [p.id])) if (taskIsLive(task.status)) await retask(task, { position: null });
      } else if (was.holder !== p.holder && to) {
        let n = 0;
        for (const task of await store.listTasksByPositions(to, [p.id])) {
          if (!taskIsLive(task.status)) continue;
          await retask(task, { assignee: p.holder ?? null });
          n += 1;
        }
        if (p.holder !== undefined) came.set(p.id, n);
      }
    }
    // What a new holder brings: the live tasks they already had in the channel, following no position, now follow this one.
    for (const p of positions.values()) {
      const ch = channelOf(state, p.id);
      if (!ch || !arrived(p)) continue;
      for (const task of await store.listTasks(ch, { assignee: p.holder! }, WORK_MAX)) {
        if (taskIsLive(task.status) && task.position === undefined) await retask(task, { position: p.id });
      }
    }

    // One message in each channel for the members these changes put in a position there. An agent is named, not mentioned: it starts nothing.
    const teamsIn = new Map<string, number>();
    for (const t of teams.values()) teamsIn.set(t.spaceId, (teamsIn.get(t.spaceId) ?? 0) + 1);
    const bySpace = new Map<string, NewHolder[]>();
    for (const p of positions.values()) {
      const ch = channelOf(state, p.id);
      if (!ch || !arrived(p) || p.holder === ctx.memberId) continue;
      const member = await store.getMember(p.holder!);
      const path = manualPaths.get(p.id) ?? (p.manual ? (await store.getAssetById(ch, p.manual))?.path : undefined);
      const team = teamAt(state, p.id);
      const list = bySpace.get(ch) ?? [];
      list.push({ memberId: p.holder!, name: member?.displayName ?? p.holder!, agent: member?.kind === 'agent', title: p.title, ...(path ? { manual: path } : {}), tasks: came.get(p.id) ?? 0, ...(team && (teamsIn.get(ch) ?? 0) > 1 ? { team: team.name } : {}) });
      bySpace.set(ch, list);
    }
    for (const [spaceId, holders] of bySpace) {
      const space = spaces.get(spaceId);
      if (!space) continue;
      const batch = this.feed.newBatch();
      batches.set(spaceId, { space, batch });
      await this.feed.postWithin(ctx, space, { body: positionsFilledBody(holders), actingMode: by.actingMode, ...(by.agentName ? { agentName: by.agentName } : {}) }, {}, batch);
    }
  }

  /** A file belongs to one space, so a position that changes channel takes a copy of its manual; the history stays where it was. */
  private async copyManual(p: WorkingPosition, from: string, manual: string, to: string, by: Attribution, manualPaths: Map<string, string>): Promise<void> {
    const store = this.k.store;
    const file = await store.getAssetById(from, manual);
    const text = file && file.state === 'live' ? (await store.getAssetVersion(from, file.id, file.version))?.content : undefined;
    if (file && typeof text === 'string') {
      const copy = await this.assets.createTextWithin(to, { path: file.path, content: text, reason: `Manual for ${p.title}, copied with the position` }, by);
      p.manual = copy.id;
      manualPaths.set(p.id, copy.path);
    } else delete p.manual;
  }

  /** Put a member in a space, when they are not in it already. */
  private async join(spaceId: string, memberId: string, at: string, by: Attribution | undefined, added: Membership[]): Promise<void> {
    if (await this.k.store.getMembership(spaceId, memberId)) return;
    const membership: Membership = { spaceId, memberId, joinedAt: at };
    await this.k.store.putMembership(membership);
    await this.k.appendNext(spaceId, at, { type: 'membership', membership, action: 'joined', ...(by ? { by } : {}) });
    added.push(membership);
  }

  /** The proposal these changes came from is applied: its card says so. Its space is locked with the rest. */
  private async markApplied(ctx: ActorCtx, ref: { spaceId: string; id: string }, by: Attribution): Promise<void> {
    const space = await this.k.requireSpace(ref.spaceId);
    enforce(canAccessSpace(space, await this.k.store.getMembership(ref.spaceId, ctx.memberId)));
    const current = await this.k.store.getChartProposal(ref.spaceId, ref.id);
    if (!current) throw new HarborError('not_found', 'no such chart proposal');
    if (current.state !== 'open') throw new HarborError('invalid_request', `this proposal was already ${current.state}`);
    const at = this.k.now();
    const proposal: ChartProposal = { ...current, state: 'applied', decidedBy: by, decidedAt: at };
    await this.k.store.putChartProposal(proposal);
    await this.k.appendNext(ref.spaceId, at, { type: 'chart_proposal', proposal, by });
  }
}
