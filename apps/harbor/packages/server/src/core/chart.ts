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
import { canAccessSpace, canApplyChart, canBeDri, canChangePodIn, canDismissChartProposal, canHoldPosition, canManagePod, canPlaceAtTop, canWriteSpace, enforce } from '../policy.js';
import type { StoredPod, StoredPosition } from '../store.js';
import type { Assets } from './assets.js';
import { chartProposalBody, positionsFilledBody, type NewHolder } from './chart-card.js';
import type { Feed, PostBatch } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat): pods,
// the teams, and the positions in them.
//
// A pod is its own record that points at a space, its channel (2026-12-02,
// Arjun: "by default each pod is a separate autonomous channel, but the user
// can change that so pods share the same channel"). A new pod gets a channel
// of its own, open and autonomous, run by its lead when the lead is an agent
// that can be a DRI; it may instead share a space that exists, or one a pod
// made earlier in the batch. The DRI is the channel's setting (spec §5
// Autonomous spaces): a chart change sets it only when it makes the space,
// and never changes it after.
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

/** A pod while a batch is worked out. */
interface WorkingPod extends StoredPod {
  /** Made or adopted by this batch, so the member applying it manages it. */
  fresh: boolean;
}

/** A space this batch makes, for a new pod's own channel. */
interface NewSpace {
  id: string;
  name: string;
  visibility: Space['visibility'];
  autonomous: boolean;
  /** The pod it was made for: its lead's holder is the DRI, when it can be one. */
  forPod: string;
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
  /** The channels this batch makes, by space id: only those a pod still points at when the batch ends. */
  newSpaces: Map<string, NewSpace>;
  removedPods: Set<string>;
  dirtyPods: Set<string>;
  renamed: Set<string>;
  dirtyPositions: Set<string>;
  /** The pods the batch changes directly. */
  touched: Set<string>;
  /** The existing spaces the batch acts in: the member applying it must be in each. A pod moved to another channel touches both. */
  touchedSpaces: Set<string>;
  /** Of those, the ones it writes more than a pod's removal to: each must take writes. */
  writeSpaces: Set<string>;
  created: { pods: Record<string, string>; positions: Record<string, string> };
  /** The pods the batch made, adopted or moved under another: each has a new pod above it, or none. */
  reparented: Set<string>;
  /** The pods the batch moved to another channel. */
  rechanneled: Set<string>;
  /** Every existing space the batch writes to. */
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

    const batches = new Map<string, { space: Space; batch: PostBatch }>();
    const added: Membership[] = [];
    const created = await this.k.lockedChart(async (lockSpaces) => {
      let plan = await this.plan(actor, input.ops, by, 'apply');
      const proposal = input.proposal;
      const locked = new Set<string>();
      // Lock, then work the plan out again: a member may have left a pod's space while this waited for it.
      for (let round = 0; round < 3; round++) {
        const wanted = [...plan.lockSpaces, ...(proposal ? [proposal.spaceId] : [])].filter((id) => !locked.has(id));
        if (wanted.length === 0) break;
        await lockSpaces(wanted);
        for (const id of wanted) locked.add(id);
        plan = await this.plan(actor, input.ops, by, 'apply');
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
    await this.plan(proposer, ops, by, 'propose');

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
    const podById = new Map(pods.map((p) => [p.id, p]));
    const seen = pods.filter((p) => readable(p.spaceId));
    const seenIds = new Set(seen.map((p) => p.id));
    const seenSpaces = [...new Set(seen.map((p) => p.spaceId))];
    const live = await this.k.store.countLiveTasks(seenSpaces);

    const work = new Map<string, { live: number; current?: Task }>();
    for (const task of await this.k.store.listLiveTasksWithPosition(seenSpaces, WORK_MAX)) {
      const at = work.get(task.position!) ?? { live: 0 };
      at.live += 1;
      if (!at.current || CURRENT_RANK[task.status] < CURRENT_RANK[at.current.status]) at.current = task;
      work.set(task.position!, at);
    }

    const outPods: Pod[] = seen.map((p) => {
      const space = spaceById.get(p.spaceId)!;
      const above = p.parent !== undefined ? podById.get(p.parent) : undefined;
      const parentSeen = above !== undefined && readable(above.spaceId);
      return {
        id: p.id,
        name: p.name,
        spaceId: p.spaceId,
        spaceName: space.name,
        visibility: space.visibility,
        archived: space.archived,
        autonomous: space.autonomous === true,
        ...(space.autonomous && space.dri ? { dri: space.dri } : {}),
        ...(p.purpose ? { purpose: p.purpose } : {}),
        ...(parentSeen ? { parent: p.parent } : p.parent !== undefined ? { parentHidden: true } : {}),
        liveTasks: live.get(p.spaceId) ?? 0,
        createdBy: p.createdBy,
        createdAt: p.createdAt,
        ...(p.updatedBy ? { updatedBy: p.updatedBy } : {}),
        ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}),
      };
    });
    const outPositions: Position[] = [];
    for (const p of positions) {
      if (!seenIds.has(p.podId)) continue;
      const spaceId = podById.get(p.podId)!.spaceId;
      const manual = p.manual ? await this.k.store.getAssetById(spaceId, p.manual) : undefined;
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
  private async plan(actor: Member, ops: readonly ChartOp[], by: Attribution, mode: 'apply' | 'propose'): Promise<Plan> {
    const at = this.k.now();
    const [storedPods, storedPositions, allSpaces, mine] = await Promise.all([this.k.store.listPods(), this.k.store.listPositions(), this.k.store.listAllSpaces(), this.k.store.listSpacesFor(actor.id)]);
    const spaces = new Map(allSpaces.map((s) => [s.id, s]));
    const memberOf = new Set(mine.map((s) => s.id));
    const readable = (spaceId: string): boolean => {
      const space = spaces.get(spaceId);
      return !!space && space.kind === 'shared' && (memberOf.has(spaceId) || space.visibility === 'open');
    };

    const before = { pods: new Map(storedPods.map((p) => [p.id, p])), positions: new Map(storedPositions.map((p) => [p.id, p])) };
    const pods = new Map<string, WorkingPod>();
    for (const p of storedPods) if (spaces.has(p.spaceId)) pods.set(p.id, { ...p, fresh: false });
    const positions = new Map<string, WorkingPosition>(storedPositions.map((p) => [p.id, { ...p }]));
    const plan: Plan = {
      pods, positions, before, spaces,
      newSpaces: new Map(),
      removedPods: new Set(), dirtyPods: new Set(), renamed: new Set(), dirtyPositions: new Set(),
      touched: new Set(), touchedSpaces: new Set(), writeSpaces: new Set(),
      created: { pods: {}, positions: {} },
      reparented: new Set(), rechanneled: new Set(),
      lockSpaces: [],
    };
    const podRefs = new Map<string, string>();
    const positionRefs = new Map<string, string>();
    const reparented = plan.reparented;

    const leadHolder = (state: ReadonlyMap<string, StoredPosition>, podId: string): string | undefined => {
      for (const p of state.values()) if (p.podId === podId && p.lead) return p.holder;
      return undefined;
    };
    /** Does the member lead this pod, or one above it, on the chart as it stood before the batch? */
    const leadsOrAbove = (podId: string): boolean => {
      let up: string | undefined = podId;
      for (let depth = 0; up !== undefined && depth < DEPTH_MAX; depth++) {
        if (leadHolder(before.positions, up) === actor.id) return true;
        up = before.pods.get(up)?.parent;
      }
      return false;
    };
    const manages = (pod: WorkingPod): void => {
      if (mode === 'propose' || pod.fresh) return;
      enforce(canManagePod(actor, leadsOrAbove(pod.id), pod.name));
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
    /** Whether a pod's channel is one this batch makes. */
    const isNew = (spaceId: string): boolean => plan.newSpaces.has(spaceId);
    const canSee = (pod: WorkingPod): boolean => pod.fresh || isNew(pod.spaceId) || readable(pod.spaceId);
    /** A pod a change names: one this batch made, by its ref, or one on the chart the member can see. */
    const podOf = (ref: string): WorkingPod => {
      const id = isRef(ref) ? podRefs.get(ref) : ref;
      const pod = id !== undefined ? pods.get(id) : undefined;
      if (!pod || !canSee(pod)) throw new HarborError('invalid_request', isRef(ref) ? `no pod ${ref} earlier in these changes` : `no pod ${ref} that you can see`);
      return pod;
    };
    const live = (pod: WorkingPod): WorkingPod => {
      if (spaces.get(pod.spaceId)?.archived) throw new HarborError('invalid_request', `${pod.name} is archived: unarchive its space to change it`);
      return pod;
    };
    /**
     * A channel a change names (2026-12-02): an existing shared space, which
     * the member applying it must be in (one proposing it, able to read), or
     * the channel of a pod made earlier in the batch, by that pod's ref.
     */
    const channelOf = (ref: string): string => {
      if (isRef(ref)) {
        const id = podRefs.get(ref);
        const pod = id !== undefined ? pods.get(id) : undefined;
        if (!pod) throw new HarborError('invalid_request', `no pod ${ref} earlier in these changes`);
        return pod.spaceId;
      }
      const space = spaces.get(ref);
      // Putting a pod in a space is an act in it, so its members do it; anyone else is told no more than that it is not there.
      if (!space || space.kind !== 'shared' || !(mode === 'apply' ? memberOf.has(space.id) : readable(space.id))) throw new HarborError('invalid_request', `no space ${ref} that you are a member of`);
      if (space.archived) throw new HarborError('invalid_request', `${space.name} is archived: unarchive it to put a pod in it`);
      return space.id;
    };
    const touch = (pod: WorkingPod): void => {
      plan.touched.add(pod.id);
      if (isNew(pod.spaceId)) return;
      plan.touchedSpaces.add(pod.spaceId);
      plan.writeSpaces.add(pod.spaceId);
    };
    const positionOf = (ref: string): WorkingPosition => {
      const id = isRef(ref) ? positionRefs.get(ref) : ref;
      const position = id !== undefined ? positions.get(id) : undefined;
      const pod = position ? pods.get(position.podId) : undefined;
      if (!position || !pod || !canSee(pod)) throw new HarborError('invalid_request', isRef(ref) ? `no position ${ref} earlier in these changes` : `no position ${ref} that you can see`);
      return position;
    };
    const addPosition = (pod: WorkingPod, fields: { title: string; lead: boolean; holder?: string; manual?: ManualSpec }): WorkingPosition => {
      const position: WorkingPosition = {
        id: this.k.ulid(),
        podId: pod.id,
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
      else manages(pods.get(parent)!);
    };
    const addPod = (pod: WorkingPod, lead: { ref?: string; title?: string; holder?: string; manual?: ManualSpec } | undefined): void => {
      pods.set(pod.id, pod);
      plan.dirtyPods.add(pod.id);
      touch(pod);
      reparented.add(pod.id);
      const made = addPosition(pod, { title: lead?.title ?? 'Lead', lead: true, ...(lead?.holder ? { holder: lead.holder } : {}), ...(lead?.manual ? { manual: lead.manual } : {}) });
      if (lead?.ref !== undefined) namePosition(lead.ref, made);
    };

    for (const op of ops) {
      switch (op.op) {
        case 'create_pod': {
          if (podRefs.has(op.ref)) throw new HarborError('invalid_request', `${op.ref} is used twice`);
          const id = this.k.ulid();
          const parent = op.parent !== undefined ? podOf(op.parent).id : undefined;
          let spaceId: string;
          if (op.space !== undefined) {
            // A shared channel is the space's own: who can find it and whether it is autonomous are set there.
            if (op.visibility !== undefined || op.autonomous !== undefined) throw new HarborError('invalid_request', `${op.name} shares a channel: its visibility and autonomy are that space's, so leave them out`);
            spaceId = channelOf(op.space);
          } else {
            spaceId = this.k.ulid();
            plan.newSpaces.set(spaceId, { id: spaceId, name: op.name, visibility: op.visibility ?? 'open', autonomous: op.autonomous !== false, forPod: id });
          }
          const pod: WorkingPod = { id, spaceId, name: op.name, ...(parent ? { parent } : {}), ...(op.purpose ? { purpose: op.purpose } : {}), createdBy: by, createdAt: at, fresh: true };
          place(parent);
          podRefs.set(op.ref, id);
          addPod(pod, op.lead);
          plan.created.pods[op.ref] = id;
          break;
        }
        case 'adopt_space': {
          const spaceId = channelOf(op.spaceId);
          const space = spaces.get(spaceId)!;
          const parent = op.parent !== undefined ? podOf(op.parent).id : undefined;
          const pod: WorkingPod = { id: this.k.ulid(), spaceId, name: space.name, ...(parent ? { parent } : {}), ...(op.purpose ? { purpose: op.purpose } : {}), createdBy: by, createdAt: at, fresh: true };
          place(parent);
          addPod(pod, op.lead);
          break;
        }
        case 'update_pod': {
          const pod = live(podOf(op.pod));
          if (op.name !== undefined || op.purpose !== undefined || op.space !== undefined) manages(pod);
          if (op.name !== undefined && op.name !== pod.name) {
            pod.name = op.name;
            plan.renamed.add(pod.id);
          }
          if (op.purpose !== undefined) {
            if (op.purpose === null) delete pod.purpose;
            else pod.purpose = op.purpose;
          }
          if (op.parent !== undefined) {
            const parent = op.parent === null ? undefined : podOf(op.parent).id;
            if (parent === pod.id) throw new HarborError('invalid_request', 'a pod cannot be under itself');
            if (parent !== pod.parent) {
              // Moving a pod is an act of whoever manages where it was and where it goes: its own lead cannot lift it out.
              if (mode === 'apply' && !pod.fresh) {
                if (pod.parent === undefined) atTop();
                else managesAbove(pod.parent);
              }
              place(parent);
              if (parent === undefined) delete pod.parent;
              else pod.parent = parent;
              reparented.add(pod.id);
            }
          }
          touch(pod);
          if (op.space !== undefined) {
            // Another channel (2026-12-02): the pod's holders join it there, and both spaces are written.
            const spaceId = channelOf(op.space);
            if (spaceId !== pod.spaceId) {
              pod.spaceId = spaceId;
              plan.rechanneled.add(pod.id);
              touch(pod);
            }
          }
          pod.updatedBy = by;
          pod.updatedAt = at;
          plan.dirtyPods.add(pod.id);
          break;
        }
        case 'remove_pod': {
          const pod = podOf(op.pod);
          if (mode === 'apply' && !pod.fresh) {
            if (pod.parent === undefined) atTop();
            else managesAbove(pod.parent);
          }
          for (const position of [...positions.values()]) {
            if (position.podId !== pod.id) continue;
            positions.delete(position.id);
            plan.dirtyPositions.delete(position.id);
          }
          pods.delete(pod.id);
          plan.dirtyPods.delete(pod.id);
          plan.renamed.delete(pod.id);
          plan.rechanneled.delete(pod.id);
          reparented.delete(pod.id);
          if (pod.fresh) {
            // Made and removed in one batch: there was never a pod, so there is nothing to write.
            plan.touched.delete(pod.id);
            for (const [ref, id] of podRefs) if (id === pod.id) delete plan.created.pods[ref];
            break;
          }
          // Taking a pod off the chart writes nothing in its space, so an archived one's pod can go.
          plan.removedPods.add(pod.id);
          plan.touched.add(pod.id);
          if (!isNew(pod.spaceId)) plan.touchedSpaces.add(pod.spaceId);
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
          touch(pod);
          break;
        }
        case 'update_position': {
          const position = positionOf(op.position);
          const from = live(pods.get(position.podId)!);
          manages(from);
          touch(from);
          if (op.title !== undefined) position.title = op.title;
          if (op.holder !== undefined) {
            if (op.holder === null) delete position.holder;
            else position.holder = op.holder;
          }
          if (op.manual !== undefined) position.manualSpec = op.manual;
          if (op.pod !== undefined) {
            const to = live(podOf(op.pod));
            if (to.id !== from.id) {
              manages(to);
              position.podId = to.id;
              // It leads the pod it was in, not the one it goes to.
              position.lead = false;
              touch(to);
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
          touch(pod);
          break;
        }
      }
    }

    // A channel the batch made that no pod is left in was never needed (a pod made, then moved or removed).
    const inUse = new Set([...pods.values()].map((p) => p.spaceId));
    for (const id of [...plan.newSpaces.keys()]) if (!inUse.has(id)) plan.newSpaces.delete(id);
    // A new channel is named after the pod it was made for, as that pod is named when the batch ends.
    for (const space of plan.newSpaces.values()) {
      const pod = pods.get(space.forPod);
      if (pod && pod.spaceId === space.id) space.name = pod.name;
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
    const beforeSpaceOf = (podId: string): string | undefined => before.pods.get(podId)?.spaceId;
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
        if (!was || was.holder !== position.holder || was.podId !== position.podId || beforeSpaceOf(was.podId) !== pod.spaceId) enforce(canHoldPosition(await this.k.store.getMember(position.holder), position.holder));
      }
      if (pod.parent === undefined) {
        // No lead above to take what it cannot settle (spec §5 Pods and the org chart): the chain of who reports to whom ends at a person.
        const holder = leads[0]!.holder !== undefined ? await this.k.store.getMember(leads[0]!.holder) : undefined;
        if (!holder || holder.kind !== 'human') throw new HarborError('invalid_request', `the lead of a top-level pod must be a person: ${pod.name} needs one`);
      }
    }

    // --- the spaces it writes to ---------------------------------------------------
    for (const id of plan.removedPods) {
      const space = beforeSpaceOf(id);
      if (space) plan.touchedSpaces.add(space);
    }
    for (const id of plan.rechanneled) {
      const space = beforeSpaceOf(id);
      if (space) {
        plan.touchedSpaces.add(space);
        plan.writeSpaces.add(space);
      }
    }
    const lock = new Set(plan.touchedSpaces);
    for (const id of plan.touched) {
      // A pod's new lead joins the pods under it, so their spaces are written too.
      if (!pods.has(id) || leadHolder(before.positions, id) === leadHolder(positions, id)) continue;
      for (const pod of pods.values()) if (pod.parent === id && !isNew(pod.spaceId)) lock.add(pod.spaceId);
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
    const beforeSpaceOf = (podId: string): string | undefined => before.pods.get(podId)?.spaceId;
    const spaceOfPod = (podId: string): string => pods.get(podId)!.spaceId;

    // Changing a pod is an act in its space, so the member must be in it, and it must take writes (kernel.ts lockedAs, for each).
    for (const id of plan.touchedSpaces) {
      const space = plan.spaces.get(id);
      if (!space) continue;
      enforce(canChangePodIn(space, await store.getMembership(id, ctx.memberId)));
      if (plan.writeSpaces.has(id)) enforce(canWriteSpace(space));
    }

    // New channels first (2026-12-02): open and autonomous unless asked otherwise, the member applying it their first member.
    const spaces = new Map(plan.spaces);
    for (const made of plan.newSpaces.values()) {
      let dri: string | undefined;
      if (made.autonomous) {
        // The DRI is the lead's holder when that is an agent that can run a space; a person leads it as any member, and it runs with no DRI until one is named.
        const holder = leadHolderOf(positions, made.forPod);
        const member = holder !== undefined ? await store.getMember(holder) : undefined;
        if (holder !== undefined && pods.get(made.forPod)?.spaceId === made.id && canBeDri(member, holder) === null) dri = holder;
      }
      const space: Space = { id: made.id, name: made.name, createdAt: at, kind: 'shared', visibility: made.visibility, archived: false, graph: false, isDefault: false, autonomous: made.autonomous, ...(dri ? { dri } : {}) };
      await store.putSpace(space);
      spaces.set(space.id, space);
      await this.join(space.id, ctx.memberId, at, undefined, added);
    }

    // A pod's new name is its channel's too, when it is that channel's only pod.
    for (const id of plan.renamed) {
      const pod = pods.get(id);
      if (!pod || plan.newSpaces.has(pod.spaceId)) continue;
      const space = spaces.get(pod.spaceId);
      if (!space || space.name === pod.name) continue;
      if ([...pods.values()].some((p) => p.spaceId === space.id && p.id !== id)) continue;
      const renamed: Space = { ...space, name: pod.name };
      await store.putSpace(renamed);
      spaces.set(space.id, renamed);
      await this.k.appendNext(space.id, at, { type: 'space_renamed', space: renamed, by });
    }

    // Manuals: a file in the position's own pod's channel, written here or already there.
    const manualPaths = new Map<string, string>();
    for (const id of plan.dirtyPositions) {
      const position = positions.get(id);
      if (!position) continue;
      const spaceId = spaceOfPod(position.podId);
      const was = before.positions.get(id);
      const wasSpace = was ? beforeSpaceOf(was.podId) : undefined;
      if (position.manualSpec === null) delete position.manual;
      else if (position.manualSpec !== undefined) {
        const spec = position.manualSpec;
        if ('assetId' in spec) {
          const file = await store.getAssetById(spaceId, spec.assetId);
          if (!file || file.state !== 'live') throw new HarborError('invalid_request', `no file ${spec.assetId} in ${pods.get(position.podId)!.name}'s space: a manual is a file in the pod's own channel`);
          position.manual = file.id;
          manualPaths.set(position.id, file.path);
        } else {
          const file = await this.assets.createTextWithin(spaceId, { path: spec.path, content: spec.content, reason: `Manual for ${position.title}` }, by);
          position.manual = file.id;
          manualPaths.set(position.id, file.path);
        }
      } else if (was && wasSpace !== undefined && wasSpace !== spaceId && was.manual !== undefined) {
        await this.copyManual(position, wasSpace, was.manual, spaceId, by, manualPaths);
      }
      delete position.manualSpec;
    }
    // A pod moved to another channel takes copies of its positions' manuals, as a moved position does.
    for (const id of plan.rechanneled) {
      const pod = pods.get(id)!;
      const from = beforeSpaceOf(id)!;
      for (const position of positions.values()) {
        if (position.podId !== id || position.manual === undefined || plan.dirtyPositions.has(position.id)) continue;
        await this.copyManual(position, from, position.manual, pod.spaceId, by, manualPaths);
        change(position, by, at, plan);
      }
    }

    // The chart's own rows, in an order the keys allow: what goes is deleted first, holders are cleared before they are set
    // (so two positions can swap theirs), a pod is written before the positions in it, and one above before one under it.
    const gone = [...before.positions.values()].filter((p) => !positions.has(p.id));
    for (const p of gone) await store.deletePosition(p.id);
    const changed = [...plan.dirtyPositions].flatMap((id) => (positions.has(id) ? [positions.get(id)!] : []));
    for (const position of changed) {
      const was = before.positions.get(position.id);
      if (was && was.holder !== undefined && (was.holder !== position.holder || was.podId !== position.podId)) {
        const { holder: _holder, ...empty } = was;
        await store.putPosition(empty);
      }
    }
    const dirty = [...plan.dirtyPods].flatMap((id) => (pods.has(id) ? [pods.get(id)!] : []));
    const stored = (pod: WorkingPod): StoredPod => {
      const { fresh: _fresh, ...rest } = pod;
      return rest;
    };
    for (const pod of dirty) {
      // A new pod under another new one waits for it: written top-level first, then given its parent.
      const { parent: _parent, ...top } = stored(pod);
      await store.putPod(pod.parent !== undefined && !before.pods.has(pod.parent) ? top : stored(pod));
    }
    for (const pod of dirty) if (pod.parent !== undefined && !before.pods.has(pod.parent)) await store.putPod(stored(pod));
    for (const position of changed) await store.putPosition(position);
    for (const id of plan.removedPods) await store.deletePod(id);

    // Who each space gains: the holders these changes put in it, and the lead of the pod above (spec §5 Pods and the org chart: membership flows down).
    const leadOf = (state: ReadonlyMap<string, StoredPosition>, podId: string): StoredPosition | undefined => [...state.values()].find((p) => p.podId === podId && p.lead);
    const arrived = (position: StoredPosition): boolean => {
      if (position.holder === undefined) return false;
      const was = before.positions.get(position.id);
      return !was || was.holder !== position.holder || beforeSpaceOf(was.podId) !== spaceOfPod(position.podId);
    };
    for (const pod of pods.values()) {
      if (!plan.touched.has(pod.id) && !plan.lockSpaces.includes(pod.spaceId) && !plan.newSpaces.has(pod.spaceId)) continue;
      for (const position of positions.values()) if (position.podId === pod.id && arrived(position)) await this.join(pod.spaceId, position.holder!, at, by, added);
      // The lead above joins when the pod comes under it, or moves channel, or when it becomes the lead: not on every change, or a lead who left would be put back.
      const under = pod.parent !== undefined && (pod.fresh || plan.reparented.has(pod.id) || plan.rechanneled.has(pod.id) || leadOf(before.positions, pod.parent)?.holder !== leadOf(positions, pod.parent)?.holder);
      const above = under ? leadOf(positions, pod.parent!)?.holder : undefined;
      if (above !== undefined) await this.join(pod.spaceId, above, at, by, added);
    }

    // Tasks follow their position (spec §7 Tasks). They stay in the space they are in: a position that leaves it leaves them.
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
    // What a position leaves: removed, its tasks stay with whoever has them.
    for (const was of gone) {
      const spaceId = beforeSpaceOf(was.podId);
      if (!spaceId || !spaces.has(spaceId)) continue;
      for (const task of await store.listTasksByPositions(spaceId, [was.id])) if (taskIsLive(task.status)) await retask(task, { position: null });
    }
    for (const position of positions.values()) {
      const was = before.positions.get(position.id);
      if (!was) continue;
      const from = beforeSpaceOf(was.podId);
      const to = spaceOfPod(position.podId);
      if (from !== undefined && from !== to) {
        // Moved to another channel: a moved position's tasks stay for anyone there to take; a moved pod's stay with whoever has them.
        const podMoved = was.podId === position.podId;
        for (const task of await store.listTasksByPositions(from, [was.id])) if (taskIsLive(task.status)) await retask(task, podMoved ? { position: null } : { position: null, assignee: null });
      } else if (was.holder !== position.holder) {
        let n = 0;
        for (const task of await store.listTasksByPositions(to, [position.id])) {
          if (!taskIsLive(task.status)) continue;
          await retask(task, { assignee: position.holder ?? null });
          n += 1;
        }
        if (position.holder !== undefined) came.set(position.id, n);
      }
    }
    // What a new holder brings: the live tasks they already had in the pod's channel now follow the position.
    for (const position of positions.values()) {
      if (!arrived(position)) continue;
      for (const task of await store.listTasks(spaceOfPod(position.podId), { assignee: position.holder! }, WORK_MAX)) {
        if (taskIsLive(task.status) && task.position === undefined) await retask(task, { position: position.id });
      }
    }

    // One message in each channel for the members these changes put in a position there.
    const bySpace = new Map<string, NewHolder[]>();
    for (const position of positions.values()) {
      if (!arrived(position) || position.holder === ctx.memberId) continue;
      const pod = pods.get(position.podId)!;
      const member = await store.getMember(position.holder!);
      const path = manualPaths.get(position.id) ?? (position.manual ? (await store.getAssetById(pod.spaceId, position.manual))?.path : undefined);
      const shared = [...pods.values()].some((p) => p.spaceId === pod.spaceId && p.id !== pod.id);
      const list = bySpace.get(pod.spaceId) ?? [];
      list.push({ memberId: position.holder!, name: member?.displayName ?? position.holder!, agent: member?.kind === 'agent', title: position.title, ...(path ? { manual: path } : {}), tasks: came.get(position.id) ?? 0, ...(shared ? { pod: pod.name } : {}) });
      bySpace.set(pod.spaceId, list);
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
  private async copyManual(position: WorkingPosition, from: string, manual: string, to: string, by: Attribution, manualPaths: Map<string, string>): Promise<void> {
    const store = this.k.store;
    const file = await store.getAssetById(from, manual);
    const text = file && file.state === 'live' ? (await store.getAssetVersion(from, file.id, file.version))?.content : undefined;
    if (file && typeof text === 'string') {
      const copy = await this.assets.createTextWithin(to, { path: file.path, content: text, reason: `Manual for ${position.title}, copied with the position` }, by);
      position.manual = copy.id;
      manualPaths.set(position.id, copy.path);
    } else delete position.manual;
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

function leadHolderOf(state: ReadonlyMap<string, StoredPosition>, podId: string): string | undefined {
  for (const p of state.values()) if (p.podId === podId && p.lead) return p.holder;
  return undefined;
}

/** A position the batch changed outside the ops (a moved pod's manual copied): written with the rest. */
function change(position: WorkingPosition, by: Attribution, at: string, plan: Plan): void {
  position.updatedBy = by;
  position.updatedAt = at;
  plan.dirtyPositions.add(position.id);
}
