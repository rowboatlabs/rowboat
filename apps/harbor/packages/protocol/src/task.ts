import { z } from 'zod';
import { ActingMode, Task, TaskOutput, TaskRef, TaskStatus } from './core.js';
import { MemberId, MessageId } from './ids.js';

// Tasks (2026-12-01, "pods, org charts and tasks" in rowboat): what a member
// sends to write one, what a reader is told about the tasks a task names, and
// the two questions Harbor and the app both ask of a task, answered here so
// they can never come out differently on the two sides.

// --- what a member sends --------------------------------------------------------

const taskFields = {
  title: z.string().trim().min(1).max(200),
  /** Markdown. */
  description: z.string().trim().max(10_000),
  assignee: MemberId,
  reviewer: MemberId,
  parent: TaskRef,
  waitsOn: z.array(TaskRef).max(20),
  due: z.iso.date(),
  outputs: z.array(TaskOutput).max(20),
  result: z.string().trim().min(1).max(4_000),
  blocked: z.string().trim().min(1).max(1_000),
};

/**
 * A new task, open. `threadRoot` names a thread that already exists as the
 * task's own: the one it was asked for in, so what follows about it lands
 * there and no second thread starts. Without it, Harbor posts the task's card
 * as a new root when the task is given to someone other than its creator.
 */
export const NewTask = z.object({
  title: taskFields.title,
  description: taskFields.description.optional(),
  assignee: taskFields.assignee.optional(),
  reviewer: taskFields.reviewer.optional(),
  parent: taskFields.parent.optional(),
  waitsOn: taskFields.waitsOn.optional(),
  due: taskFields.due.optional(),
  threadRoot: MessageId.optional(),
  /** The message in this space it was made from (2026-12-30): kept on the task, whose thread is then that message's. */
  source: MessageId.optional(),
  /**
   * The caller's own name for this one creation (2026-12-30, a save that timed
   * out must not make a second task): sent again with the same task, it
   * answers the task already made and tells no one twice. Per member and space.
   */
  key: z.string().trim().min(1).max(64).optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
});
export type NewTask = z.infer<typeof NewTask>;

/**
 * What changes on a task: only the fields present. `null` clears the
 * description, the assignee, the reviewer, the parent or the due date. `note`
 * is not kept on the task: it is what the member says with the change (what
 * is done, what is left, where the outputs are), written into the task's
 * thread with it.
 */
export const TaskPatch = z.object({
  title: taskFields.title.optional(),
  description: taskFields.description.nullable().optional(),
  status: TaskStatus.optional(),
  assignee: taskFields.assignee.nullable().optional(),
  reviewer: taskFields.reviewer.nullable().optional(),
  parent: taskFields.parent.nullable().optional(),
  waitsOn: taskFields.waitsOn.optional(),
  due: taskFields.due.nullable().optional(),
  outputs: taskFields.outputs.optional(),
  result: taskFields.result.optional(),
  blocked: taskFields.blocked.optional(),
  note: z.string().trim().min(1).max(4_000).optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
});
export type TaskPatch = z.infer<typeof TaskPatch>;

// --- what a reader is told ------------------------------------------------------

/**
 * A task another task names (its parent, one it waits on, or one that is part
 * of it), as this reader may see it: `title` and `status` are present only
 * when the reader can read the task's space and the task exists. A task in a
 * space they cannot read is its two ids and nothing else.
 */
export const TaskRefInfo = TaskRef.extend({ title: z.string().optional(), status: TaskStatus.optional() });
export type TaskRefInfo = z.infer<typeof TaskRefInfo>;

/** The most tasks one listing answers: a space's, or a member's own. */
export const TASK_LIST_MAX = 500;

// --- the two questions ----------------------------------------------------------

/** Is the task still to be done? Everything but the two ends. */
export function taskIsLive(status: TaskStatus): boolean {
  return status !== 'done' && status !== 'cancelled';
}

const refKey = (ref: TaskRef): string => `${ref.spaceId}/${ref.taskId}`;

/**
 * The tasks this one still waits on, as far as this reader can tell: each
 * `waitsOn` whose task is live, or which the reader cannot see (no status in
 * `refs`). Worked out on read and never stored, so finishing a task in one
 * space writes nothing in another.
 */
export function taskWaitsOn(task: Pick<Task, 'waitsOn'>, refs: readonly TaskRefInfo[]): TaskRef[] {
  const byKey = new Map(refs.map((r) => [refKey(r), r]));
  return task.waitsOn.filter((ref) => {
    const status = byKey.get(refKey(ref))?.status;
    return status === undefined || taskIsLive(status);
  });
}
