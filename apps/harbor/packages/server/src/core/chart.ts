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
  type Pod,
  type Position,
  type ProposeChart,
  type Routes,
  type Space,
  type Task,
} from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import { canAccessSpace, canApplyChart, canChangePodIn, canDismissChartProposal, canHoldPosition, canManagePod, canPlaceAtTop, canWriteSpace, enforce } from '../policy.js';
import type { StoredPod, StoredPosition } from '../store.js';
import type { Assets } from './assets.js';
import { chartProposalBody, positionsFilledBody, type NewHolder } from './chart-card.js';
import type { Feed, PostBatch } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat): pods,
// which are spaces with a place on the chart, and the positions in them.
//
// The chart is an org fact, as roles and profiles are, and not on any
// space's log: a member sees the pods whose spaces they can read, so one
// change looks different to each of them, and every member is told only that
// the chart changed (`chart_changed`) and reads it again.
//
// It changes one way: a batch of changes applied in order, all or none
// (`apply`). A form that makes one pod, a canvas draft, an agent's proposal
// and a template are all a batch. A change can reach several spaces at once
// (a new pod's space, the spaces its holders join, the tasks that follow a
// position), so it runs under the chart lock (kernel.ts `lockedChart`): the
// plan is worked out from what is read, every space it will write is locked,
// the plan is worked out again against what is now fixed, and only then is
// anything written.
//
// Applying is a person's act (policy.ts `canApplyChart`). An agent proposes
// (`propose`): the proposal is a card in a space, and a person who manages
// the pods it touches applies it, adjusted or as it is.

export type DismissChartProposalInput = z.infer<Routes['dismissChartProposal']['request']>;

export interface ApplyChartResult {
  chart: Chart;
  created: { pods: Record<string, string>; positions: Record<string, string> };
}

/** A pod while a batch is worked out: what is stored, and the facts of its space the batch may set or needs. */
interface WorkingPod extends StoredPod {
  name: string;
  visibility: Space['visibility'];
  /** Made or adopted by this batch, so the member applying it manages it. */
  fresh: boolean;
  /** Its space does not exist yet. */
  newSpace: boolean;
}

/** A position while a batch is worked out. `manualSpec` is a manual the batch set: null clears it. */
interface WorkingPosition extends StoredPosition {
  manualSpec?: ManualSpec | null;
}

interface Plan {
  pods: Map<string, WorkingPod>;
  positions: Map<string, WorkingPosition>;
  before: { pods: Map<string, StoredPod>; positions: Map<string, StoredPosition> };
  spaces: Map<string, Space>;
  removedPods: Set<string>;
  dirtyPods: Set<string>;
  renamed: Set<string>;
  dirtyPositions: Set<string>;
  /** The pod spaces the batch changes directly: the member applying it must be in each that already exists. */
  touched: Set<string>;
  created: { pods: Record<string, string>; positions: Record<string, string> };
  /** The pods the batch made, adopted or moved: each has a new pod above it, or none. */
  reparented: Set<string>;
  /** Every space the batch writes to. */
  lockSpaces: string[];
}

/** How far up the chart Harbor looks before giving up on a chain of pods. */
const DEPTH_MAX = 100;
/** The most live tasks read to say what each position is working on. */
const WORK_MAX = 2_000;
/** Which of a position's live tasks the chart shows as its current one. */
const CURRENT_RANK: Record<Task['status'], number> = { in_progress: 0, in_review: 1, blocked: 2, open: 3, done: 9, cancelled: 9 };

const isRef = (value: string): boolean => value.startsWith('new:');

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
    // A new pod's space has its id before the lock, so the plan names the same spaces each time it is worked out.
    const podIds = new Map<string, string>();
    for (const op of input.ops) if (op.op === 'create_pod' && !podIds.has(op.ref)) podIds.set(op.ref, this.k.ulid());

    const batches = new Map<string, { space: Space; batch: PostBatch }>();
    const added: Membership[] = [];
    const created = await this.k.lockedChart(async (lockSpaces) => {
      let plan = await this.plan(actor, input.ops, podIds, by, 'apply');
      const proposal = input.proposal;
      const locked = new Set<string>();
      // Lock, then work the plan out again: a member may have left a pod while this waited for its space.
      for (let round = 0; round < 3; round++) {
        const wanted = [...plan.lockSpaces, ...(proposal ? [proposal.spaceId] : [])].filter((id) => !locked.has(id));
        if (wanted.length === 0) break;
        await lockSpaces(wanted);
        for (const id of wanted) locked.add(id);
        plan = await this.plan(actor, input.ops, podIds, by, 'apply');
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
    const podIds = new Map<string, string>();
    for (const op of ops) if (op.op === 'create_pod' && !podIds.has(op.ref)) podIds.set(op.ref, this.k.ulid());
    await this.plan(proposer, ops, podIds, by, 'propose');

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
    const [pods, positions, spaces, mine] = await Promise.all([this.k.store.listPods(), this.k.store.listPositions(), this.k.store.listAllSpaces(), this.k.store.listSpacesFor(memberId)]);
    const spaceById = new Map(spaces.map((s) => [s.id, s]));
    const member = new Set(mine.map((s) => s.id));
    const readable = (spaceId: string): boolean => {
      const space = spaceById.get(spaceId);
      return !!space && space.kind === 'shared' && (member.has(spaceId) || space.visibility === 'open');
    };
    const seen = pods.filter((p) => readable(p.spaceId));
    const seenIds = seen.map((p) => p.spaceId);
    const live = await this.k.store.countLiveTasks(seenIds);

    const work = new Map<string, { live: number; current?: Task }>();
    for (const task of await this.k.store.listLiveTasksWithPosition(seenIds, WORK_MAX)) {
      const at = work.get(task.position!) ?? { live: 0 };
      at.live += 1;
      if (!at.current || CURRENT_RANK[task.status] < CURRENT_RANK[at.current.status]) at.current = task;
      work.set(task.position!, at);
    }

    const outPods: Pod[] = seen.map((p) => {
      const space = spaceById.get(p.spaceId)!;
      const above = p.parent !== undefined && readable(p.parent) && pods.some((x) => x.spaceId === p.parent);
      return {
        spaceId: p.spaceId,
        name: space.name,
        visibility: space.visibility,
        archived: space.archived,
        ...(p.purpose ? { purpose: p.purpose } : {}),
        ...(above ? { parent: p.parent } : p.parent !== undefined ? { parentHidden: true } : {}),
        liveTasks: live.get(p.spaceId) ?? 0,
        createdBy: p.createdBy,
        createdAt: p.createdAt,
        ...(p.updatedBy ? { updatedBy: p.updatedBy } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
      };
    });
    const outPositions: Position[] = [];
    for (const p of positions) {
      if (!readable(p.podId)) continue;
      const manual = p.manual ? await this.k.store.getAssetById(p.podId, p.manual) : undefined;
      const doing = work.get(p.id);
      outPositions.push({
        id: p.id,
        podId: p.podId,
        title: p.title,
        lead: p.lead,
        ...(p.holder ? { holder: p.holder } : {}),
        ...(manual && manual.state === 'live' ? { manual: { assetId: manual.id, path: manual.path } } : {}),
        liveTasks: doing?.live ?? 0,
        ...(doing?.current ? { current: { taskId: doing.current.id, title: doing.current.title, status: doing.current.status } } : {}),
        createdBy: p.createdBy,
        createdAt: p.createdAt,
        ...(p.updatedBy ? { updatedBy: p.updatedBy } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
      });
    }
    return { pods: outPods, positions: outPositions };
  }

  // --- working a batch out --------------------------------------------------------

  /**
   * What a batch does to the chart, or why it cannot: nothing is written.
   * Applying checks who may (`apply`); proposing checks everything else
   * (`propose`), since the proposer is not the one who will apply it. Either
   * way a member names only pods they can see, and one they cannot see
   * answers as one that is not there.
   */
  private async plan(actor: Member, ops: readonly ChartOp[], podIds: ReadonlyMap<string, string>, by: Attribution, mode: 'apply' | 'propose'): Promise<Plan> {
    const at = this.k.now();
    const [storedPods, storedPositions, allSpaces, mine] = await Promise.all([this.k.store.listPods(), this.k.store.listPositions(), this.k.store.listAllSpaces(), this.k.store.listSpacesFor(actor.id)]);
    const spaces = new Map(allSpaces.map((s) => [s.id, s]));
    const memberOf = new Set(mine.map((s) => s.id));
    const readable = (spaceId: string): boolean => {
      const space = spaces.get(spaceId);
      return !!space && space.kind === 'shared' && (memberOf.has(spaceId) || space.visibility === 'open');
    };

    const before = { pods: new Map(storedPods.map((p) => [p.spaceId, p])), positions: new Map(storedPositions.map((p) => [p.id, p])) };
    const pods = new Map<string, WorkingPod>();
    for (const p of storedPods) {
      const space = spaces.get(p.spaceId);
      if (space) pods.set(p.spaceId, { ...p, name: space.name, visibility: space.visibility, fresh: false, newSpace: false });
    }
    const positions = new Map<string, WorkingPosition>(storedPositions.map((p) => [p.id, { ...p }]));
    const plan: Plan = { pods, positions, before, spaces, removedPods: new Set(), dirtyPods: new Set(), renamed: new Set(), dirtyPositions: new Set(), touched: new Set(), created: { pods: {}, positions: {} }, reparented: new Set(), lockSpaces: [] };
    const positionRefs = new Map<string, string>();
    const reparented = plan.reparented;

    const leadHolder = (state: ReadonlyMap<string, StoredPosition>, podId: string): string | undefined => {
      for (const p of state.values()) if (p.podId === podId && p.lead) return p.holder;
      return undefined;
    };
    /** Does the member lead this pod, or one above it, on the chart as it stood before the batch? */
    const leadsOrAbove = (podId: string): boolean => {
      let at: string | undefined = podId;
      for (let depth = 0; at !== undefined && depth < DEPTH_MAX; depth++) {
        if (leadHolder(before.positions, at) === actor.id) return true;
        at = before.pods.get(at)?.parent;
      }
      return false;
    };
    const manages = (pod: WorkingPod): void => {
      if (mode === 'propose' || pod.fresh) return;
      enforce(canManagePod(actor, leadsOrAbove(pod.spaceId), pod.name));
    };
    /**
     * Managing the pod a pod is under, to move or remove it. Judged by id on
     * the chart as it stood, so it holds whether or not the member can see
     * that pod (an admin moves a pod out from under a private one they are
     * not in) and whether or not the batch has already removed it (a pod and
     * the pods under it go in one batch, in any order). It never names it.
     */
    const managesAbove = (parentId: string): void => {
      if (mode === 'propose' || pods.get(parentId)?.fresh) return;
      enforce(canManagePod(actor, leadsOrAbove(parentId), 'the pod it is under'));
    };
    const atTop = (): void => {
      if (mode === 'apply') enforce(canPlaceAtTop(actor));
    };
    /** A pod a change names: one this batch made, by its ref, or one on the chart the member can see. */
    const podOf = (ref: string): WorkingPod => {
      const id = isRef(ref) ? podIds.get(ref) : ref;
      const pod = id !== undefined ? pods.get(id) : undefined;
      if (!pod || (!pod.fresh && !readable(pod.spaceId))) throw new HarborError('invalid_request', isRef(ref) ? `no pod ${ref} earlier in these changes` : `no pod ${ref} that you can see`);
      return pod;
    };
    const live = (pod: WorkingPod): WorkingPod => {
      if (spaces.get(pod.spaceId)?.archived) throw new HarborError('invalid_request', `${pod.name} is archived: unarchive its space to change it`);
      return pod;
    };
    const positionOf = (ref: string): WorkingPosition => {
      const id = isRef(ref) ? positionRefs.get(ref) : ref;
      const position = id !== undefined ? positions.get(id) : undefined;
      const pod = position ? pods.get(position.podId) : undefined;
      if (!position || !pod || (!pod.fresh && !readable(pod.spaceId))) throw new HarborError('invalid_request', isRef(ref) ? `no position ${ref} earlier in these changes` : `no position ${ref} that you can see`);
      return position;
    };
    const addPosition = (pod: WorkingPod, fields: { title: string; lead: boolean; holder?: string; manual?: ManualSpec }): WorkingPosition => {
      const position: WorkingPosition = {
        id: this.k.ulid(),
        podId: pod.spaceId,
        title: fields.title,
        lead: fields.lead,
        ...(fields.holder ? { holder: fields.holder } : {}),
        ...(fields.manual ? { manualSpec: fields.manual } : {}),
        createdBy: by,
        createdAt: at,
      };
      positions.set(position.id, position);
      plan.dirtyPositions.add(position.id);
      return position;
    };
    const namePosition = (ref: string, position: WorkingPosition): void => {
      if (positionRefs.has(ref)) throw new HarborError('invalid_request', `${ref} is used twice`);
      positionRefs.set(ref, position.id);
      plan.created.positions[ref] = position.id;
    };
    const change = (position: WorkingPosition): void => {
      position.updatedBy = by;
      position.updatedAt = at;
      plan.dirtyPositions.add(position.id);
    };
    const place = (parent: string | undefined): void => {
      if (parent === undefined) atTop();
      else manages(podOf(parent));
    };
    const addPod = (pod: WorkingPod, lead: { ref?: string; title?: string; holder?: string; manual?: ManualSpec } | undefined): void => {
      pods.set(pod.spaceId, pod);
      plan.dirtyPods.add(pod.spaceId);
      plan.touched.add(pod.spaceId);
      reparented.add(pod.spaceId);
      const made = addPosition(pod, { title: lead?.title ?? 'Lead', lead: true, ...(lead?.holder ? { holder: lead.holder } : {}), ...(lead?.manual ? { manual: lead.manual } : {}) });
      if (lead?.ref !== undefined) namePosition(lead.ref, made);
    };

    for (const op of ops) {
      switch (op.op) {
        case 'create_pod': {
          const id = podIds.get(op.ref)!;
          if (pods.has(id)) throw new HarborError('invalid_request', `${op.ref} is used twice`);
          const parent = op.parent !== undefined ? podOf(op.parent).spaceId : undefined;
          const pod: WorkingPod = { spaceId: id, ...(parent ? { parent } : {}), ...(op.purpose ? { purpose: op.purpose } : {}), createdBy: by, createdAt: at, name: op.name, visibility: op.visibility ?? 'open', fresh: true, newSpace: true };
          place(parent);
          addPod(pod, op.lead);
          plan.created.pods[op.ref] = id;
          break;
        }
        case 'adopt_space': {
          const space = spaces.get(op.spaceId);
          // Putting a space on the chart is an act in it, so its members do it; anyone else is told no more than that it is not there.
          if (!space || space.kind !== 'shared' || !(mode === 'apply' ? memberOf.has(space.id) : readable(space.id))) throw new HarborError('invalid_request', `no space ${op.spaceId} that you are a member of`);
          if (space.archived) throw new HarborError('invalid_request', `${space.name} is archived: unarchive it to put it on the chart`);
          if (pods.has(space.id)) throw new HarborError('invalid_request', `${space.name} is already a pod`);
          const parent = op.parent !== undefined ? podOf(op.parent).spaceId : undefined;
          const pod: WorkingPod = { spaceId: space.id, ...(parent ? { parent } : {}), ...(op.purpose ? { purpose: op.purpose } : {}), createdBy: by, createdAt: at, name: space.name, visibility: space.visibility, fresh: true, newSpace: false };
          place(parent);
          addPod(pod, op.lead);
          break;
        }
        case 'update_pod': {
          const pod = live(podOf(op.pod));
          if (op.name !== undefined || op.purpose !== undefined) manages(pod);
          if (op.name !== undefined && op.name !== pod.name) {
            pod.name = op.name;
            plan.renamed.add(pod.spaceId);
          }
          if (op.purpose !== undefined) {
            if (op.purpose === null) delete pod.purpose;
            else pod.purpose = op.purpose;
          }
          if (op.parent !== undefined) {
            const parent = op.parent === null ? undefined : podOf(op.parent).spaceId;
            if (parent === pod.spaceId) throw new HarborError('invalid_request', 'a pod cannot be under itself');
            if (parent !== pod.parent) {
              // Moving a pod is an act of whoever manages where it was and where it goes: its own lead cannot lift it out.
              if (mode === 'apply' && !pod.fresh) {
                if (pod.parent === undefined) atTop();
                else managesAbove(pod.parent);
              }
              place(parent);
              if (parent === undefined) delete pod.parent;
              else pod.parent = parent;
              reparented.add(pod.spaceId);
            }
          }
          pod.updatedBy = by;
          pod.updatedAt = at;
          plan.dirtyPods.add(pod.spaceId);
          plan.touched.add(pod.spaceId);
          break;
        }
        case 'remove_pod': {
          const pod = podOf(op.pod);
          if (mode === 'apply' && !pod.fresh) {
            if (pod.parent === undefined) atTop();
            else managesAbove(pod.parent);
          }
          for (const position of [...positions.values()]) {
            if (position.podId !== pod.spaceId) continue;
            positions.delete(position.id);
            plan.dirtyPositions.delete(position.id);
          }
          pods.delete(pod.spaceId);
          plan.dirtyPods.delete(pod.spaceId);
          if (pod.newSpace) {
            // Made and removed in one batch: there was never a space, so there is nothing to write or lock.
            plan.touched.delete(pod.spaceId);
            reparented.delete(pod.spaceId);
            for (const [ref, id] of podIds) if (id === pod.spaceId) delete plan.created.pods[ref];
            break;
          }
          plan.removedPods.add(pod.spaceId);
          plan.touched.add(pod.spaceId);
          break;
        }
        case 'create_position': {
          const pod = live(podOf(op.pod));
          manages(pod);
          const count = op.count ?? 1;
          if (count > 1 && (op.holder !== undefined || op.ref !== undefined)) throw new HarborError('invalid_request', 'several positions at once take no holder and no ref: fill them one by one');
          for (let i = 0; i < count; i++) {
            const position = addPosition(pod, { title: op.title, lead: false, ...(op.holder ? { holder: op.holder } : {}), ...(op.manual ? { manual: op.manual } : {}) });
            if (op.ref !== undefined) namePosition(op.ref, position);
          }
          plan.touched.add(pod.spaceId);
          break;
        }
        case 'update_position': {
          const position = positionOf(op.position);
          const from = live(pods.get(position.podId)!);
          manages(from);
          plan.touched.add(from.spaceId);
          if (op.title !== undefined) position.title = op.title;
          if (op.holder !== undefined) {
            if (op.holder === null) delete position.holder;
            else position.holder = op.holder;
          }
          if (op.manual !== undefined) position.manualSpec = op.manual;
          if (op.pod !== undefined) {
            const to = live(podOf(op.pod));
            if (to.spaceId !== from.spaceId) {
              manages(to);
              position.podId = to.spaceId;
              // It leads the pod it was in, not the one it goes to.
              position.lead = false;
              plan.touched.add(to.spaceId);
            }
          }
          if (op.lead) {
            for (const other of positions.values()) {
              if (other.podId === position.podId && other.lead && other.id !== position.id) {
                other.lead = false;
                change(other);
              }
            }
            position.lead = true;
          }
          change(position);
          break;
        }
        case 'remove_position': {
          const position = positionOf(op.position);
          const pod = live(pods.get(position.podId)!);
          manages(pod);
          positions.delete(position.id);
          plan.dirtyPositions.delete(position.id);
          // One the batch made and then removed was never there: its ref names nothing in the answer.
          for (const [ref, id] of positionRefs) if (id === position.id) delete plan.created.positions[ref];
          plan.touched.add(pod.spaceId);
          break;
        }
      }
    }

    // --- the chart the batch leaves must still be a chart -------------------------
    for (const pod of pods.values()) {
      if (pod.parent !== undefined && !pods.has(pod.parent)) throw new HarborError('invalid_request', `${pod.name} is under a pod these changes remove: move or remove it first`);
    }
    for (const id of reparented) {
      let up = pods.get(id)?.parent;
      for (let depth = 0; up !== undefined; depth++) {
        if (up === id || depth > DEPTH_MAX) throw new HarborError('invalid_request', `${pods.get(id)!.name} would be under itself`);
        up = pods.get(up)?.parent;
      }
    }
    for (const id of plan.touched) {
      const pod = pods.get(id);
      if (!pod) continue;
      const inPod = [...positions.values()].filter((p) => p.podId === id);
      const leads = inPod.filter((p) => p.lead);
      if (leads.length !== 1) throw new HarborError('invalid_request', leads.length === 0 ? `${pod.name} would have no lead position: make another position its lead first` : `${pod.name} would have more than one lead position`);
      const holders = new Set<string>();
      for (const position of inPod) {
        if (position.holder === undefined) continue;
        if (holders.has(position.holder)) throw new HarborError('invalid_request', `a member holds one position in a pod: ${position.holder} would hold two in ${pod.name}`);
        holders.add(position.holder);
        const was = before.positions.get(position.id);
        if (!was || was.holder !== position.holder || was.podId !== position.podId) enforce(canHoldPosition(await this.k.store.getMember(position.holder), position.holder));
      }
      if (pod.parent === undefined) {
        // No lead above to take what it cannot settle (spec §5 Pods and the org chart): the chain of who reports to whom ends at a person.
        const holder = leads[0]!.holder !== undefined ? await this.k.store.getMember(leads[0]!.holder) : undefined;
        if (!holder || holder.kind !== 'human') throw new HarborError('invalid_request', `the lead of a top-level pod must be a person: ${pod.name} needs one`);
      }
    }

    // --- the spaces it writes to ---------------------------------------------------
    const lock = new Set(plan.touched);
    for (const id of plan.touched) {
      // A pod's new lead joins the pods under it, so those are written too.
      if (!pods.has(id) || leadHolder(before.positions, id) === leadHolder(positions, id)) continue;
      for (const pod of pods.values()) if (pod.parent === id) lock.add(pod.spaceId);
    }
    plan.lockSpaces = [...lock].sort();
    return plan;
  }

  // --- writing a batch ------------------------------------------------------------

  /** Inside the chart lock, with every space the plan names locked. */
  private async write(ctx: ActorCtx, by: Attribution, plan: Plan, batches: Map<string, { space: Space; batch: PostBatch }>, added: Membership[]): Promise<void> {
    const at = this.k.now();
    const { pods, positions, before } = plan;
    const store = this.k.store;

    // Spaces first: a new pod's, and a pod's new name, which is its space's.
    const spaces = new Map(plan.spaces);
    for (const pod of pods.values()) {
      if (!pod.newSpace) continue;
      const space: Space = { id: pod.spaceId, name: pod.name, createdAt: at, kind: 'shared', visibility: pod.visibility, archived: false, graph: false, isDefault: false };
      await store.putSpace(space);
      spaces.set(space.id, space);
      await this.join(space.id, ctx.memberId, at, undefined, added);
    }
    // Changing a pod is an act in its space, so the member must be in it, and it must take writes (kernel.ts lockedAs, for each).
    for (const id of plan.touched) {
      const pod = pods.get(id);
      if (pod?.newSpace) continue;
      const space = spaces.get(id);
      if (!space) continue;
      enforce(canChangePodIn(space, await store.getMembership(id, ctx.memberId)));
      if (!plan.removedPods.has(id)) enforce(canWriteSpace(space));
    }
    for (const id of plan.renamed) {
      const pod = pods.get(id);
      const space = spaces.get(id);
      if (!pod || !space || pod.newSpace || space.name === pod.name) continue;
      const renamed: Space = { ...space, name: pod.name };
      await store.putSpace(renamed);
      spaces.set(id, renamed);
      await this.k.appendNext(id, at, { type: 'space_renamed', space: renamed, by });
    }

    // Manuals: a file in the position's own pod, written here or already there.
    const manualPaths = new Map<string, string>();
    for (const id of plan.dirtyPositions) {
      const position = positions.get(id);
      if (!position) continue;
      const was = before.positions.get(id);
      if (position.manualSpec === null) delete position.manual;
      else if (position.manualSpec !== undefined) {
        const spec = position.manualSpec;
        if ('assetId' in spec) {
          const file = await store.getAssetById(position.podId, spec.assetId);
          if (!file || file.state !== 'live') throw new HarborError('invalid_request', `no file ${spec.assetId} in ${pods.get(position.podId)!.name}: a manual is a file in the pod's own space`);
          position.manual = file.id;
          manualPaths.set(position.id, file.path);
        } else {
          const file = await this.assets.createTextWithin(position.podId, { path: spec.path, content: spec.content, reason: `Manual for ${position.title}` }, by);
          position.manual = file.id;
          manualPaths.set(position.id, file.path);
        }
      } else if (was && was.podId !== position.podId && was.manual !== undefined) {
        // A file belongs to one space, so a position that moves takes a copy of its manual; the history stays where it was.
        const file = await store.getAssetById(was.podId, was.manual);
        const text = file && file.state === 'live' ? (await store.getAssetVersion(was.podId, file.id, file.version))?.content : undefined;
        if (file && typeof text === 'string') {
          const copy = await this.assets.createTextWithin(position.podId, { path: file.path, content: text, reason: `Manual for ${position.title}, copied with the position` }, by);
          position.manual = copy.id;
          manualPaths.set(position.id, copy.path);
        } else delete position.manual;
      }
      delete position.manualSpec;
    }

    // The chart's own rows. Holders are cleared before they are set, so two positions can swap theirs.
    const gone = [...before.positions.values()].filter((p) => !positions.has(p.id));
    for (const id of plan.removedPods) await store.deletePod(id);
    for (const p of gone) if (!plan.removedPods.has(p.podId)) await store.deletePosition(p.podId, p.id);
    const changed = [...plan.dirtyPositions].flatMap((id) => (positions.has(id) ? [positions.get(id)!] : []));
    for (const position of changed) {
      const was = before.positions.get(position.id);
      if (!was) continue;
      if (was.podId !== position.podId) await store.deletePosition(was.podId, was.id);
      else if (was.holder !== undefined && was.holder !== position.holder) {
        const { holder: _holder, ...empty } = was;
        await store.putPosition(empty);
      }
    }
    for (const id of plan.dirtyPods) {
      const pod = pods.get(id);
      if (!pod) continue;
      const { name: _name, visibility: _visibility, fresh: _fresh, newSpace: _newSpace, ...stored } = pod;
      await store.putPod(stored);
    }
    for (const position of changed) await store.putPosition(position);

    // Who each space gains: the holders these changes put in it, and the lead of the pod above (spec §5 Pods and the org chart: membership flows down).
    const leadOf = (state: ReadonlyMap<string, StoredPosition>, podId: string): StoredPosition | undefined => [...state.values()].find((p) => p.podId === podId && p.lead);
    const arrived = (position: StoredPosition): boolean => {
      const was = before.positions.get(position.id);
      return position.holder !== undefined && (!was || was.holder !== position.holder || was.podId !== position.podId);
    };
    for (const id of plan.lockSpaces) {
      const pod = pods.get(id);
      if (!pod) continue;
      for (const position of changed) if (position.podId === id && arrived(position)) await this.join(id, position.holder!, at, by, added);
      // The lead above joins when the pod comes under it, or when it becomes the lead: not on every change, or a lead who left would be put back.
      const under = pod.parent !== undefined && (pod.fresh || plan.reparented.has(id) || leadOf(before.positions, pod.parent)?.holder !== leadOf(positions, pod.parent)?.holder);
      const above = under ? leadOf(positions, pod.parent!)?.holder : undefined;
      if (above !== undefined) await this.join(id, above, at, by, added);
    }

    // Tasks follow their position (spec §7 Tasks).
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
    // What a position leaves: removed, its tasks stay with whoever has them; moved, they stay in the pod, for anyone to take.
    for (const was of gone) {
      if (plan.removedPods.has(was.podId) && !plan.spaces.has(was.podId)) continue;
      for (const task of await store.listTasksByPositions(was.podId, [was.id])) if (taskIsLive(task.status)) await retask(task, { position: null });
    }
    for (const position of changed) {
      const was = before.positions.get(position.id);
      if (!was) continue;
      if (was.podId !== position.podId) {
        for (const task of await store.listTasksByPositions(was.podId, [was.id])) if (taskIsLive(task.status)) await retask(task, { position: null, assignee: null });
      } else if (was.holder !== position.holder) {
        let n = 0;
        for (const task of await store.listTasksByPositions(position.podId, [position.id])) {
          if (!taskIsLive(task.status)) continue;
          await retask(task, { assignee: position.holder ?? null });
          n += 1;
        }
        if (position.holder !== undefined) came.set(position.id, n);
      }
    }
    // What a new holder brings: the live tasks they already had in the pod now follow the position.
    for (const position of changed) {
      if (!arrived(position)) continue;
      for (const task of await store.listTasks(position.podId, { assignee: position.holder! }, WORK_MAX)) {
        if (taskIsLive(task.status) && task.position === undefined) await retask(task, { position: position.id });
      }
    }

    // One message in each pod for the members these changes put in a position there.
    for (const id of plan.touched) {
      const pod = pods.get(id);
      const space = spaces.get(id);
      if (!pod || !space) continue;
      const holders: NewHolder[] = [];
      for (const position of changed) {
        if (position.podId !== id || !arrived(position) || position.holder === ctx.memberId) continue;
        const member = await store.getMember(position.holder!);
        const path = manualPaths.get(position.id) ?? (position.manual ? (await store.getAssetById(id, position.manual))?.path : undefined);
        holders.push({ memberId: position.holder!, name: member?.displayName ?? position.holder!, agent: member?.kind === 'agent', title: position.title, ...(path ? { manual: path } : {}), tasks: came.get(position.id) ?? 0 });
      }
      if (holders.length === 0) continue;
      const batch = this.feed.newBatch();
      batches.set(id, { space, batch });
      await this.feed.postWithin(ctx, space, { body: positionsFilledBody(holders), actingMode: by.actingMode, ...(by.agentName ? { agentName: by.agentName } : {}) }, {}, batch);
    }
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
