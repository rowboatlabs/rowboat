import { taskIsLive, type Attribution, type Task } from '@rowboat/spaces-protocol';
import type { StoredPosition, StoredTeam } from '../store.js';
import type { Kernel } from './kernel.js';

// Positions, their channels, and the members who hold them (2026-12-01,
// "pods, org charts and tasks" in rowboat; one tree of positions with named
// teams since 2026-12-02). A position's channel is worked out, never stored:
// the space of the nearest named team at or above it, else the org's
// default space (Arjun, 2026-12-02: "a named team could default to a
// separate channel"; positions under no named team are the default team).
// Storing it would go stale whenever a team is named, moved or unnamed, or
// an admin changes the default space. Every holder is a member of their
// position's channel, so a member who leaves a space no longer holds a
// position whose channel it is. This is the one place those rules are kept.

/** How far up the chart Harbor looks before giving up on a chain of positions. */
export const DEPTH_MAX = 200;

/** The chart as stored, indexed for working out channels. */
export interface ChartState {
  positions: ReadonlyMap<string, StoredPosition>;
  teams: ReadonlyMap<string, StoredTeam>;
  /** The default team's channel: the org's first default space that is not archived. */
  defaultSpaceId?: string;
}

/** The named team at or above a position, nearest first. */
export function teamAt(state: Pick<ChartState, 'positions' | 'teams'>, positionId: string): StoredTeam | undefined {
  const byHead = new Map<string, StoredTeam>();
  for (const t of state.teams.values()) byHead.set(t.headId, t);
  let at: string | undefined = positionId;
  for (let depth = 0; at !== undefined && depth < DEPTH_MAX; depth++) {
    const team = byHead.get(at);
    if (team) return team;
    at = state.positions.get(at)?.reportsTo;
  }
  return undefined;
}

/** A position's channel: its team's space, else the default space; undefined when there is neither. */
export function channelOf(state: ChartState, positionId: string): string | undefined {
  return teamAt(state, positionId)?.spaceId ?? state.defaultSpaceId;
}

/** How many positions are above this one. */
export function depthOf(state: Pick<ChartState, 'positions'>, positionId: string): number {
  let n = 0;
  let at = state.positions.get(positionId)?.reportsTo;
  while (at !== undefined && n < DEPTH_MAX) {
    n += 1;
    at = state.positions.get(at)?.reportsTo;
  }
  return n;
}

export async function loadChart(k: Kernel): Promise<ChartState> {
  const [positions, teams, defaults] = await Promise.all([k.store.listPositions(), k.store.listTeams(), k.store.listDefaultSpaces()]);
  const fallback = defaults.find((s) => !s.archived);
  return {
    positions: new Map(positions.map((p) => [p.id, p])),
    teams: new Map(teams.map((t) => [t.id, t])),
    ...(fallback ? { defaultSpaceId: fallback.id } : {}),
  };
}

/** The positions a member holds whose channel is this space, the one highest on the chart first. */
export async function positionsHeldIn(k: Kernel, spaceId: string, memberId: string): Promise<StoredPosition[]> {
  const state = await loadChart(k);
  return [...state.positions.values()]
    .filter((p) => p.holder === memberId && channelOf(state, p.id) === spaceId)
    .sort((a, b) => depthOf(state, a.id) - depthOf(state, b.id) || (a.id < b.id ? -1 : 1));
}

/**
 * Inside the space lock. Empty the positions the member held whose channel
 * is this space. The live tasks that came with them wait, unassigned, for
 * the next holder (spec §7 Tasks: a task follows its position).
 */
export async function vacateOnLeave(k: Kernel, spaceId: string, memberId: string, by: Attribution, at: string): Promise<void> {
  const held = await positionsHeldIn(k, spaceId, memberId);
  if (held.length === 0) return;
  for (const p of held) {
    const { holder: _holder, ...empty } = p;
    await k.store.putPosition({ ...empty, updatedBy: by, updatedAt: at });
  }
  for (const task of await k.store.listTasksByPositions(spaceId, held.map((p) => p.id))) {
    if (!taskIsLive(task.status) || task.assignee !== memberId) continue;
    const { assignee: _assignee, ...rest } = task;
    const next: Task = { ...rest, updatedBy: by, updatedAt: at };
    await k.store.putTask(next);
    await k.appendNext(spaceId, at, { type: 'task', task: next, action: 'updated', by });
  }
  k.chartChanged();
}

/**
 * Inside the space lock. A team's channel's name, who can find it, whether
 * it is archived, and its autonomy are read with the team, and a deleted
 * space takes its teams with it; the default space is the default team's
 * channel. A change to any of them is a change to the chart.
 */
export async function chartSpaceChanged(k: Kernel, spaceId: string): Promise<void> {
  if ((await k.store.listTeamsIn(spaceId)).length > 0) return k.chartChanged();
  const space = await k.store.getSpace(spaceId);
  if (space?.isDefault && (await k.store.listPositions()).length > 0) k.chartChanged();
}

/** Inside the space lock: which space is the default changed, and with it the default team's channel. */
export async function defaultSpaceChanged(k: Kernel): Promise<void> {
  if ((await k.store.listPositions()).length > 0) k.chartChanged();
}
