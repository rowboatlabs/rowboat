import { taskIsLive, type Attribution, type Task } from '@rowboat/spaces-protocol';
import type { Kernel } from './kernel.js';

// Positions and the members who hold them (2026-12-01, "pods, org charts and
// tasks" in rowboat). Every holder is a member of the pod's space, so a
// member who leaves that space, by their own act, an admin's, or with their
// account, no longer holds a position there: in any pod whose channel it is,
// since several pods may share one (2026-12-02). This is the one place that
// rule is kept, called from every way out of a space (spaces.ts).

/**
 * Inside the space lock. Empty the positions the member held in the pods in this space.
 * The live tasks that came with them wait, unassigned, for the next holder
 * (spec §7 Tasks: a task follows its position).
 */
export async function vacateOnLeave(k: Kernel, spaceId: string, memberId: string, by: Attribution, at: string): Promise<void> {
  const vacated = await k.store.vacatePositions(spaceId, memberId);
  if (vacated.length === 0) return;
  for (const task of await k.store.listTasksByPositions(spaceId, vacated.map((p) => p.id))) {
    if (!taskIsLive(task.status) || task.assignee !== memberId) continue;
    const { assignee: _assignee, ...rest } = task;
    const next: Task = { ...rest, updatedBy: by, updatedAt: at };
    await k.store.putTask(next);
    await k.appendNext(spaceId, at, { type: 'task', task: next, action: 'updated', by });
  }
  k.chartChanged();
}

/**
 * Inside the space lock. A pod's channel's name, who can find it, whether it
 * is archived, and its autonomy are the space's own, and a deleted space
 * takes its pods with it: a change to any of them is a change to the chart,
 * when the space is some pod's channel.
 */
export async function podSpaceChanged(k: Kernel, spaceId: string): Promise<void> {
  if ((await k.store.listPodsIn(spaceId)).length > 0) k.chartChanged();
}
