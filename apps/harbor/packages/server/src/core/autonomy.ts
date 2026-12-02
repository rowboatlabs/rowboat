import { CHARTER_PATH, taskIsLive, type Attribution, type Chart, type ChartMember, type SetAutonomy, type Space, type Task } from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canBeAutonomous, canBeDri, enforce } from '../policy.js';
import type { Assets } from './assets.js';
import type { ActorCtx, Kernel } from './kernel.js';

// Autonomous spaces (2026-12-02, Arjun: "autonomous channels"; spec §5
// Autonomous spaces). A space its DRI, a team agent, runs without anyone
// having to step in: what the space is for is its charter, the file
// CHARTER.md, and what reaches the DRI is said in invocations.ts (a message
// that mentions no one) and tasks.ts (a task for no one, and every task that
// finishes, blocks or is ready for review). This module makes a space
// autonomous or regular, names its DRI, keeps the DRI a member, and reads
// the chart: every autonomous space a member can read, its DRI, its members
// and what each has in hand. Nothing is stored for the chart.
//
// It replaced an org chart of pods and positions, built the day before and
// never released: a second structure beside the spaces, edited on its own.

/** The most live tasks read to say what each member of the chart's spaces is working on. */
const WORK_MAX = 2_000;
/** Which of a member's live tasks the chart shows as their current one. */
const CURRENT_RANK: Record<Task['status'], number> = { in_progress: 0, in_review: 1, blocked: 2, open: 3, done: 9, cancelled: 9 };

export class Autonomy {
  constructor(
    private readonly k: Kernel,
    private readonly assets: Assets,
  ) {}

  /**
   * Make a space autonomous, give it another DRI, or make it regular again
   * (`dri: null`). Any member of a shared space may, as any member renames
   * it: the space is the team's, and the DRI is its member like any other.
   * A DRI not yet in the space joins it. Being made DRI starts no turn
   * (2026-12-01, Arjun: nothing should start an agent's turn but work given
   * to it). Setting what the space already has is a no-op with no event,
   * though a charter asked for is still written when there is none.
   */
  async setAutonomy(ctx: ActorCtx, spaceId: string, input: SetAutonomy): Promise<Space> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canBeAutonomous(space));
    if (input.dri !== null) enforce(canBeDri(await this.k.store.getMember(input.dri), input.dri, space));
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const at = this.k.now();
    const { updated, joined } = await this.k.lockedAs(ctx, spaceId, async () => {
      const current = (await this.k.store.getSpace(spaceId)) ?? space;
      let joined = false;
      if (input.dri !== null && !(await this.k.store.getMembership(spaceId, input.dri))) {
        const membership = { spaceId, memberId: input.dri, joinedAt: at };
        await this.k.store.putMembership(membership);
        await this.k.appendNext(spaceId, at, { type: 'membership', membership, action: 'joined', by });
        joined = true;
      }
      if (input.charter && input.dri !== null) await this.writeCharter(spaceId, input.charter, by);
      const next: Space = input.dri === null ? withoutDri({ ...current, autonomous: false }) : { ...current, autonomous: true, dri: input.dri };
      if (next.autonomous === current.autonomous && next.dri === current.dri) return { updated: current, joined }; // idempotent, no event
      await this.k.store.putSpace(next);
      await this.k.appendNext(spaceId, at, { type: 'space_autonomy_changed', space: next, by });
      this.k.chartChanged();
      return { updated: next, joined };
    });
    if (joined && input.dri !== null) this.k.hub.publishToMember(input.dri, { kind: 'space_added', spaceId, spaceKind: 'shared', by: ctx.memberId, at });
    return updated;
  }

  /** The charter, written once: a file already at CHARTER.md is the space's, edited as any file. */
  private async writeCharter(spaceId: string, content: string, by: Attribution): Promise<void> {
    await this.assets.createTextWithin(spaceId, { path: CHARTER_PATH, content, reason: 'The charter of this autonomous space' }, by);
  }

  /**
   * The chart (api.ts getChart): every autonomous space the caller can read,
   * a member's or an open one, by name. For each: its DRI and its other
   * members, with how many live tasks each has there and the one in hand,
   * whether its charter is there, and its live tasks.
   */
  async readChart(ctx: ActorCtx): Promise<Chart> {
    const [all, mine] = await Promise.all([this.k.store.listAllSpaces(), this.k.store.listSpacesFor(ctx.memberId)]);
    const member = new Set(mine.map((s) => s.id));
    const seen = all
      .filter((s) => s.kind === 'shared' && s.autonomous && (member.has(s.id) || s.visibility === 'open'))
      .sort((a, b) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
    const ids = seen.map((s) => s.id);
    const live = await this.k.store.countLiveTasks(ids);
    const work = new Map<string, { live: number; current?: Task }>();
    for (const task of await this.k.store.listLiveTasks(ids, WORK_MAX)) {
      if (!task.assignee || !taskIsLive(task.status)) continue;
      const key = `${task.spaceId}/${task.assignee}`;
      const at = work.get(key) ?? { live: 0 };
      at.live += 1;
      if (!at.current || CURRENT_RANK[task.status] < CURRENT_RANK[at.current.status]) at.current = task;
      work.set(key, at);
    }
    const doing = (spaceId: string, memberId: string): ChartMember => {
      const w = work.get(`${spaceId}/${memberId}`);
      return { memberId, liveTasks: w?.live ?? 0, ...(w?.current ? { current: { taskId: w.current.id, title: w.current.title, status: w.current.status } } : {}) };
    };
    const spaces = [];
    for (const space of seen) {
      const members = await this.k.store.listSpaceMembers(space.id);
      const charter = await this.k.store.getLiveAssetByPath(space.id, CHARTER_PATH);
      spaces.push({
        spaceId: space.id,
        name: space.name,
        visibility: space.visibility,
        archived: space.archived,
        ...(space.dri ? { dri: doing(space.id, space.dri) } : {}),
        members: members
          .filter((m) => m.id !== space.dri && !m.removedAt && !m.deactivatedAt)
          .sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.displayName.localeCompare(b.displayName))
          .map((m) => doing(space.id, m.id)),
        charter: charter !== undefined,
        liveTasks: live.get(space.id) ?? 0,
      });
    }
    return { spaces };
  }
}

const withoutDri = (space: Space): Space => {
  const { dri: _dri, ...rest } = space;
  return rest;
};

/**
 * Inside the space lock, from every way a member leaves a space (spaces.ts).
 * A DRI who leaves no longer runs it: the space stays autonomous with no DRI
 * until a member names another, and every member is told by the event.
 */
export async function driLeft(k: Kernel, spaceId: string, memberId: string, by: Attribution | undefined, at: string): Promise<void> {
  const space = await k.store.getSpace(spaceId);
  if (!space || space.dri !== memberId) return;
  const next = withoutDri(space);
  await k.store.putSpace(next);
  await k.appendNext(spaceId, at, { type: 'space_autonomy_changed', space: next, ...(by ? { by } : {}) });
  k.chartChanged();
}

/** Inside the space lock: an autonomous space's name, visibility or archive state changed, or it is being deleted, so the chart reads differently. */
export function autonomousSpaceChanged(k: Kernel, space: Pick<Space, 'autonomous'> | undefined): void {
  if (space?.autonomous) k.chartChanged();
}

/** Refuses a member who cannot be named DRI, before anything is created for them. */
export async function checkDri(k: Kernel, memberId: string): Promise<void> {
  const member = await k.store.getMember(memberId);
  const refused = canBeDri(member, memberId);
  if (refused) throw new HarborError(refused.code, refused.message);
}
