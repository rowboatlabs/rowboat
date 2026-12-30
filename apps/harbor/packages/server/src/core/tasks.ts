import { createHash } from 'node:crypto';
import { positionsHeldIn } from './positions.js';
import {
  TASK_LIST_MAX,
  taskIsLive,
  type Invocation,
  type Message,
  type NewTask,
  type Routes,
  type Space,
  type Task,
  type TaskPatch,
  type TaskRef,
  type TaskRefInfo,
  type TaskStatus,
} from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { HarborError } from '../errors.js';
import { canFinishTask, canSetTaskReviewer, enforce } from '../policy.js';
import type { Feed, NewMessage, PostBatch } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';
import { taskCardBody, taskChangeBody, type TaskChange } from './task-card.js';

// Tasks (2026-12-01, "pods, org charts and tasks" in rowboat): work a member
// asks for in a space, who has it, and where it stands, written by people
// and agents alike. Like the calendar it is a record: Harbor runs nothing.
// What Harbor does is tell. A task given to someone other than the member
// acting posts its card in the space as that member, mentioning the
// assignee, and from then on a hand-off or a change of status is one line in
// the same thread, to the members it concerns. A task a member keeps for
// themselves is silent, so agents tracking their own work do not fill the
// channel. Any member may change any task (the content plane is role-flat,
// spec §4), but for the two rules about a reviewer in policy.ts.
//
// Every write that posts does so in its own transaction (Feed.postWithin), so
// a task and the message about it land together or not at all. A task may
// name tasks in other spaces as its parent or as ones it waits on; those are
// read, never written, so nothing here crosses a space lock.

export type TakeTaskInput = z.infer<Routes['takeTask']['request']>;

/** What a task write answers: the task, and the message Harbor posted about it, if any. */
export interface TaskWrite {
  task: Task;
  message?: Message;
  invocations: Invocation[];
}

/** How the member acts, as a message Harbor posts for them carries it. */
type Acting = Pick<NewMessage, 'actingMode' | 'agentName'>;

function actingOf(input: Acting): Acting {
  return { actingMode: input.actingMode, ...(input.agentName ? { agentName: input.agentName } : {}) };
}

const refKey = (ref: TaskRef): string => `${ref.spaceId}/${ref.taskId}`;
const sameRef = (a: TaskRef | undefined, b: TaskRef | undefined): boolean => (a ? refKey(a) : '') === (b ? refKey(b) : '');
const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/** How far up a chain of parents Harbor looks for a loop before giving up on the chain. */
const PARENT_DEPTH_MAX = 50;
/** The most tasks answered as part of one. */
const CHILDREN_MAX = 200;

/** What a creation asked for, as one string: the fields that make the task, in one order, without how the member acted. */
function hashOf({ key: _key, actingMode: _mode, agentName: _agent, ...asked }: NewTask): string {
  const sorted = Object.fromEntries(Object.entries(asked).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

export class Tasks {
  constructor(
    private readonly k: Kernel,
    private readonly feed: Feed,
  ) {}

  async list(ctx: ActorCtx, spaceId: string, filter: { status?: TaskStatus[]; assignee?: string }): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const tasks = await this.k.store.listTasks(spaceId, { ...(filter.status ? { statuses: filter.status } : {}), ...(filter.assignee ? { assignee: filter.assignee } : {}) }, TASK_LIST_MAX);
    return { tasks, refs: await this.refsOf(ctx, tasks) };
  }

  async get(ctx: ActorCtx, spaceId: string, taskId: string): Promise<{ task: Task; refs: TaskRefInfo[]; children: TaskRefInfo[] }> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const task = await this.k.store.getTask(spaceId, taskId);
    if (!task) throw new HarborError('not_found', 'no such task');
    const readable = this.reader(ctx);
    const children: TaskRefInfo[] = [];
    for (const child of await this.k.store.listTaskChildren(spaceId, taskId, CHILDREN_MAX)) {
      // A part of this task in a space the reader cannot read is not theirs to know of.
      if (await readable(child.spaceId)) children.push({ spaceId: child.spaceId, taskId: child.id, title: child.title, status: child.status });
    }
    return { task, refs: await this.refsOf(ctx, [task], readable), children };
  }

  /** The member's own tasks in every space they are in. */
  async mine(ctx: ActorCtx): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    const spaces = await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true });
    const tasks = await this.k.store.listTasksForMember(ctx.memberId, spaces.map((s) => s.id), TASK_LIST_MAX);
    return { tasks, refs: await this.refsOf(ctx, tasks) };
  }

  /** Everyone's tasks still to be done in every space the member is in (2026-12-19, "common cal and tasks"): the spaces of `Calendar.everywhere`. */
  async everywhere(ctx: ActorCtx, opts: { finishedSince?: string } = {}): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    const spaces = (await this.k.store.listSpacesFor(ctx.memberId, { includeDirect: true })).filter((s) => !s.archived);
    // Normalized to UTC: the store compares it as text with the stamps Harbor wrote.
    const since = opts.finishedSince ? new Date(opts.finishedSince).toISOString() : undefined;
    const tasks = await this.k.store.listLiveTasks(spaces.map((s) => s.id), TASK_LIST_MAX, since);
    return { tasks, refs: await this.refsOf(ctx, tasks) };
  }

  async create(ctx: ActorCtx, spaceId: string, input: NewTask): Promise<TaskWrite> {
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const acting = actingOf(input);
    // Tasks in other spaces are read before the lock: they are facts about this request, not this space.
    const parent = input.parent ? await this.nameable(ctx, input.parent) : undefined;
    const waitsOn = await this.nameableAll(ctx, input.waitsOn ?? [], []);

    const batch = this.feed.newBatch();
    const requestHash = input.key ? hashOf(input) : undefined;
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      // Inside the lock, so of two saves with one key the second finds the first's task (2026-12-30).
      const made = input.key ? await this.k.store.getTaskCreation(spaceId, ctx.memberId, input.key) : undefined;
      if (made) {
        if (made.requestHash !== requestHash) throw new HarborError('invalid_request', 'this task was already created, before your last change to it: open it to change it');
        const task = await this.k.store.getTask(spaceId, made.taskId);
        if (!task) throw new HarborError('internal', 'a creation key points at a missing task');
        return { task, invocations: [] };
      }
      if (input.assignee) await this.inSpace(spaceId, input.assignee);
      if (input.reviewer) await this.inSpace(spaceId, input.reviewer);
      // The thread the task was asked for in becomes its own; a reply names its root.
      const asked = input.threadRoot ? await this.feed.resolveRoot(spaceId, input.threadRoot) : undefined;
      const root = input.source ? await this.feed.resolveRoot(spaceId, input.source) : asked;
      if (asked && root && asked.id !== root.id) throw new HarborError('invalid_request', '`source` is a message in another thread than `threadRoot`');
      const at = this.k.now();
      let task: Task = {
        id: this.k.ulid(),
        spaceId,
        title: input.title,
        ...(input.description ? { description: input.description } : {}),
        status: 'open',
        ...(input.assignee ? { assignee: input.assignee } : {}),
        ...(input.reviewer ? { reviewer: input.reviewer } : {}),
        ...(parent ? { parent } : {}),
        waitsOn,
        ...(input.due ? { due: input.due } : {}),
        outputs: [],
        ...(root ? { threadRoot: root.id } : {}),
        ...(input.source ? { source: input.source } : {}),
        ...(await this.positionOf(spaceId, input.assignee)),
        createdBy: by,
        createdAt: at,
      };
      // The assignee, when it is someone else; a task for no one in an autonomous space goes to its DRI (2026-12-02).
      const forDri = !task.assignee && (await this.driOf(space, ctx));
      const told = task.assignee && task.assignee !== ctx.memberId ? [task.assignee] : forDri ? [forDri] : [];
      const posted = told.length > 0 ? await this.postCard(ctx, space, task, told, acting, batch, root?.id) : undefined;
      if (posted && !root) task = { ...task, threadRoot: posted.message.id };
      await this.k.store.putTask(task);
      if (input.key && requestHash) await this.k.store.putTaskCreation(spaceId, ctx.memberId, input.key, { taskId: task.id, requestHash });
      await this.k.appendNext(spaceId, at, { type: 'task', task, action: 'created', by });
      return this.written(task, posted);
    });
    this.feed.settle(space, batch);
    return result;
  }

  async update(ctx: ActorCtx, spaceId: string, taskId: string, input: TaskPatch): Promise<TaskWrite> {
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const acting = actingOf(input);
    const actor = await this.k.store.getMember(ctx.memberId);
    if (!actor) throw new HarborError('not_a_member', 'you are not a member of this org');
    const before = await this.k.store.getTask(spaceId, taskId);
    if (!before) throw new HarborError('not_found', 'no such task');
    // Newly named tasks are read before the lock, as on create.
    const namedParent = input.parent && !sameRef(input.parent, before.parent) ? await this.nameable(ctx, input.parent, { spaceId, taskId }) : undefined;
    const namedWaits = input.waitsOn ? await this.nameableAll(ctx, input.waitsOn, before.waitsOn, { spaceId, taskId }) : undefined;

    const batch = this.feed.newBatch();
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const current = (await this.k.store.getTask(spaceId, taskId)) ?? before;

      const title = input.title ?? current.title;
      const description = input.description === undefined ? current.description : input.description || undefined;
      const assignee = input.assignee === undefined ? current.assignee : (input.assignee ?? undefined);
      const reviewer = input.reviewer === undefined ? current.reviewer : (input.reviewer ?? undefined);
      const parent = input.parent === undefined ? current.parent : input.parent === null ? undefined : (namedParent ?? current.parent);
      const waitsOn = namedWaits ?? current.waitsOn;
      const due = input.due === undefined ? current.due : (input.due ?? undefined);
      const outputs = input.outputs ?? current.outputs;
      const status = input.status ?? current.status;
      const result = input.result ?? current.result;
      // The reason lives only while the task is blocked.
      const blocked = status === 'blocked' ? (input.blocked ?? current.blocked) : undefined;

      const handed = assignee !== current.assignee;
      const reviewed = reviewer !== current.reviewer;
      const movedOn = status !== current.status;

      if (assignee && handed) await this.inSpace(spaceId, assignee);
      if (reviewer && reviewed) await this.inSpace(spaceId, reviewer);
      if (reviewed) enforce(canSetTaskReviewer(actor, current));
      if (input.blocked !== undefined && status !== 'blocked') throw new HarborError('invalid_request', '`blocked` is why a task is blocked: set status to blocked with it');
      if (status === 'blocked' && !blocked) throw new HarborError('invalid_request', 'say why it is blocked: pass `blocked`');
      if (status === 'in_review' && !reviewer) throw new HarborError('invalid_request', 'a task needs a reviewer to be in review');
      if (status === 'done' && movedOn) {
        // The reviewer as it stands after this change: a creator cannot drop the reviewer and finish in one step past them.
        enforce(canFinishTask(ctx, { reviewer: current.reviewer }));
        enforce(canFinishTask(ctx, { reviewer }));
        if (!result) throw new HarborError('invalid_request', 'say what came of it: pass `result`');
      }

      const same =
        !handed && !reviewed && !movedOn &&
        title === current.title && description === current.description && due === current.due &&
        result === current.result && blocked === current.blocked &&
        sameRef(parent, current.parent) && sameList(waitsOn, current.waitsOn) && sameList(outputs, current.outputs);
      if (same && !input.note) return { task: current, invocations: [] }; // idempotent, no event

      const at = this.k.now();
      const { description: _d, assignee: _a, reviewer: _r, parent: _p, due: _due, result: _res, blocked: _b, position: _pos, finishedAt: _fAt, finishedBy: _fBy, ...kept } = current;
      // When it reached an end, and by whom: set on the move there, kept through later edits, gone when it reopens.
      const finished = taskIsLive(status)
        ? {}
        : movedOn || !current.finishedAt
          ? { finishedAt: at, finishedBy: by }
          : { finishedAt: current.finishedAt, ...(current.finishedBy ? { finishedBy: current.finishedBy } : {}) };
      // A task follows the position its assignee holds here (pods, 2026-12-01): a new assignee brings theirs, the same one keeps what it had.
      const position = handed ? await this.positionOf(spaceId, assignee) : current.position ? { position: current.position } : {};
      let task: Task = {
        ...kept,
        title,
        ...(description ? { description } : {}),
        status,
        ...(assignee ? { assignee } : {}),
        ...(reviewer ? { reviewer } : {}),
        ...(parent ? { parent } : {}),
        waitsOn,
        ...(due ? { due } : {}),
        outputs,
        ...(result ? { result } : {}),
        ...(blocked ? { blocked } : {}),
        ...position,
        ...finished,
        ...(same ? {} : { updatedBy: by, updatedAt: at }),
      };

      const change: TaskChange = {
        ...(handed ? { assignee: assignee ?? null } : {}),
        ...(movedOn ? { status: { from: current.status, to: status } } : {}),
      };
      const posted = await this.tell(ctx, space, task, change, await this.concerned(ctx, space, task, current, { handed, reviewed, movedOn }), acting, batch, input.note);
      if (posted && !task.threadRoot) task = { ...task, threadRoot: posted.threadRoot };
      if (!same || task.threadRoot !== current.threadRoot) {
        await this.k.store.putTask(task);
        await this.k.appendNext(spaceId, at, { type: 'task', task, action: 'updated', by });
      }
      return this.written(task, posted);
    });
    this.feed.settle(space, batch);
    return result;
  }

  /**
   * Take a task no one has. Decided inside the space lock, so of two members
   * taking at once exactly one gets it; the other is answered `taken: false`
   * with the task as it stands, an outcome and not an error.
   */
  async take(ctx: ActorCtx, spaceId: string, taskId: string, input: TakeTaskInput): Promise<TaskWrite & { taken: boolean }> {
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const acting = actingOf(input);

    const batch = this.feed.newBatch();
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const current = await this.k.store.getTask(spaceId, taskId);
      if (!current) throw new HarborError('not_found', 'no such task');
      if (current.assignee === ctx.memberId) return { task: current, taken: true, invocations: [] }; // idempotent, no event
      if (current.assignee) return { task: current, taken: false, invocations: [] };
      if (!taskIsLive(current.status)) throw new HarborError('invalid_request', `this task is ${current.status}: reopen it to take it`);

      const at = this.k.now();
      const started = current.status === 'open';
      const { position: _unfilled, ...unheld } = current;
      // A task a position's last holder left behind keeps that position only for whoever holds it now.
      let task: Task = { ...unheld, assignee: ctx.memberId, ...(await this.positionOf(spaceId, ctx.memberId)), ...(started ? { status: 'in_progress' as const } : {}), updatedBy: by, updatedAt: at };
      // Taking concerns no one else; a task that already has a thread still says who took it.
      const posted = await this.tell(ctx, space, task, { assignee: ctx.memberId, taken: true }, [], acting, batch);
      if (posted && !task.threadRoot) task = { ...task, threadRoot: posted.threadRoot };
      await this.k.store.putTask(task);
      await this.k.appendNext(spaceId, at, { type: 'task', task, action: 'updated', by });
      return { ...this.written(task, posted), taken: true };
    });
    this.feed.settle(space, batch);
    return result;
  }

  /**
   * A message about a task (NewMessage.taskId): a reply in the task's thread.
   * A task with none gets its card first, posted by the same member and
   * telling no one, since the reply that follows is the news.
   */
  async post(ctx: ActorCtx, spaceId: string, input: NewMessage & { taskId: string }): Promise<{ message: Message; invocations: Invocation[] }> {
    const { taskId, ...message } = input;
    if (message.threadRoot || message.calendarEntryId) throw new HarborError('invalid_request', 'pass one of taskId, calendarEntryId or threadRoot');
    if (message.session || message.anchorChangeSetId) throw new HarborError('invalid_request', "a message about a task is a reply in the task's thread");
    const space = await this.k.requireMember(ctx, spaceId);
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    const acting = actingOf(input);

    const batch = this.feed.newBatch();
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const task = await this.k.store.getTask(spaceId, taskId);
      if (!task) throw new HarborError('not_found', 'no such task');
      const threadRoot = task.threadRoot ?? (await this.startThread(ctx, space, task, acting, batch, by));
      return this.feed.postWithin(ctx, space, { ...message, threadRoot }, {}, batch);
    });
    this.feed.settle(space, batch);
    return result;
  }

  /**
   * The members a change concerns, other than the one acting, who are still
   * in the space: a new assignee; the reviewer when it is ready for them; and
   * the member who asked for it and the one who has it when it is done,
   * cancelled, blocked, or sent back from review. In an autonomous space its
   * DRI too, when the task is done, blocked or ready for review, or handed
   * to no one (2026-12-02): it runs the space, so it hears where work stands
   * without having asked for it.
   */
  private async concerned(ctx: ActorCtx, space: Space, task: Task, was: Task, changed: { handed: boolean; reviewed: boolean; movedOn: boolean }): Promise<string[]> {
    const told = new Set<string>();
    if (changed.handed && task.assignee) told.add(task.assignee);
    if (task.status === 'in_review' && task.reviewer && (changed.movedOn || changed.reviewed)) told.add(task.reviewer);
    if (changed.movedOn) {
      if (task.status === 'done' || task.status === 'cancelled' || task.status === 'blocked') {
        told.add(task.createdBy.memberId);
        if (task.assignee) told.add(task.assignee);
      }
      if (was.status === 'in_review' && task.status === 'in_progress' && task.assignee) told.add(task.assignee);
    }
    const dri = await this.driOf(space, ctx);
    if (dri && ((changed.movedOn && (task.status === 'done' || task.status === 'blocked' || task.status === 'in_review')) || (changed.handed && !task.assignee))) told.add(dri);
    told.delete(ctx.memberId);
    const present: string[] = [];
    for (const id of told) if (await this.k.store.getMembership(task.spaceId, id)) present.push(id);
    return present;
  }

  /**
   * Say a change in the task's thread, when there is something to say: a
   * member it concerns, a note, or a thread that already follows the task
   * and a hand-off or a new status to put in it. A task with no thread gets
   * its card first, quietly, so the line that follows is the news.
   */
  private async tell(
    ctx: ActorCtx,
    space: Space,
    task: Task,
    change: TaskChange,
    told: string[],
    acting: Acting,
    batch: PostBatch,
    note?: string,
  ): Promise<{ message: Message; invocations: Invocation[]; threadRoot: string } | undefined> {
    const happened = change.assignee !== undefined || change.status !== undefined;
    if (told.length === 0 && !note && !(task.threadRoot && happened)) return undefined;
    const threadRoot = task.threadRoot ?? (await this.postCard(ctx, space, task, [], acting, batch, undefined, true)).message.id;
    const nameOf = await this.namesOf([...told, ...(task.assignee ? [task.assignee] : [])]);
    const posted = await this.feed.postWithin(ctx, space, { body: taskChangeBody(task, change, told, nameOf, note), threadRoot, ...acting }, {}, batch);
    return { ...posted, threadRoot };
  }

  /** Start a task's thread with its card, telling no one, and record it on the task. */
  private async startThread(ctx: ActorCtx, space: Space, task: Task, acting: Acting, batch: PostBatch, by: Task['createdBy']): Promise<string> {
    const card = await this.postCard(ctx, space, task, [], acting, batch, undefined, true);
    const threaded: Task = { ...task, threadRoot: card.message.id };
    await this.k.store.putTask(threaded);
    await this.k.appendNext(space.id, this.k.now(), { type: 'task', task: threaded, action: 'updated', by });
    return card.message.id;
  }

  /** The task's card, as a new root or a reply in the thread it was asked for in. */
  private async postCard(
    ctx: ActorCtx,
    space: Space,
    task: Task,
    told: string[],
    acting: Acting,
    batch: PostBatch,
    threadRoot?: string,
    quiet = false,
  ): Promise<{ message: Message; invocations: Invocation[] }> {
    const body = taskCardBody(task, told, await this.namesOf([task.assignee, task.reviewer, ...told].filter((id): id is string => id !== undefined)));
    return this.feed.postWithin(ctx, space, { body, ...(threadRoot ? { threadRoot } : {}), ...acting }, { task, quiet }, batch);
  }

  /** The answer of a write: the message carries the task as it ended up, thread and all. */
  private written(task: Task, posted: { message: Message; invocations: Invocation[] } | undefined): TaskWrite {
    if (!posted) return { task, invocations: [] };
    const message = posted.message.task ? { ...posted.message, task } : posted.message;
    return { task, message, invocations: posted.invocations };
  }

  /**
   * The position a member holds whose channel is this space, as a task
   * records it; nothing when they hold none there. Holding several there
   * (2026-12-02), it is the one highest on the chart.
   */
  private async positionOf(spaceId: string, memberId: string | undefined): Promise<{ position?: string }> {
    const held = memberId ? (await positionsHeldIn(this.k, spaceId, memberId))[0] : undefined;
    return held ? { position: held.id } : {};
  }

  /**
   * An autonomous space's DRI, to be told of a task (2026-12-02): while it is
   * a member, and never of its own act.
   */
  private async driOf(space: Space, ctx: ActorCtx): Promise<string | undefined> {
    if (space.kind !== 'shared' || !space.autonomous || !space.dri || space.dri === ctx.memberId) return undefined;
    return (await this.k.store.getMembership(space.id, space.dri)) ? space.dri : undefined;
  }

  /** A member newly given a task, or asked to review one, must be in its space, as a mention must (spec §5). */
  private async inSpace(spaceId: string, memberId: string): Promise<void> {
    if (!(await this.k.store.getMembership(spaceId, memberId))) throw new HarborError('invalid_request', `${memberId} is not a member of this space`);
  }

  /** Whether this actor can read a space, asked once per space. */
  private reader(ctx: ActorCtx): (spaceId: string) => Promise<boolean> {
    const known = new Map<string, boolean>();
    return async (spaceId) => {
      let can = known.get(spaceId);
      if (can === undefined) {
        can = await this.k.requireReadableSpace(ctx, spaceId).then(() => true, () => false);
        known.set(spaceId, can);
      }
      return can;
    };
  }

  /**
   * A task a member may name as a parent or as one to wait on: it exists, in
   * a space they can read, and is not the task itself. A parent that leads
   * back to the task through its own parents is refused; a missing or
   * unreadable one answers the same, so naming never says what is there.
   */
  private async nameable(ctx: ActorCtx, ref: TaskRef, self?: TaskRef, asParent = true): Promise<TaskRef> {
    if (self && refKey(ref) === refKey(self)) throw new HarborError('invalid_request', 'a task cannot name itself');
    const readable = this.reader(ctx);
    const named = (await readable(ref.spaceId)) ? await this.k.store.getTask(ref.spaceId, ref.taskId) : undefined;
    if (!named) throw new HarborError('invalid_request', `no task ${ref.taskId} in a space you can read`);
    if (asParent && self) {
      let up = named.parent;
      for (let depth = 0; up && depth < PARENT_DEPTH_MAX; depth++) {
        if (refKey(up) === refKey(self)) throw new HarborError('invalid_request', 'that task is already part of this one');
        up = (await this.k.store.getTask(up.spaceId, up.taskId))?.parent;
      }
    }
    return { spaceId: ref.spaceId, taskId: ref.taskId };
  }

  /** The tasks to wait on, once each in the order given; ones already waited on are kept without a second look. */
  private async nameableAll(ctx: ActorCtx, refs: readonly TaskRef[], already: readonly TaskRef[], self?: TaskRef): Promise<TaskRef[]> {
    const had = new Set(already.map(refKey));
    const out = new Map<string, TaskRef>();
    for (const ref of refs) {
      if (out.has(refKey(ref))) continue;
      out.set(refKey(ref), had.has(refKey(ref)) ? { spaceId: ref.spaceId, taskId: ref.taskId } : await this.nameable(ctx, ref, self, false));
    }
    return [...out.values()];
  }

  /** What this reader may know of every task these name: a title and status where they can read it, the ids alone where not. */
  private async refsOf(ctx: ActorCtx, tasks: readonly Task[], readable = this.reader(ctx)): Promise<TaskRefInfo[]> {
    const wanted = new Map<string, TaskRef>();
    for (const task of tasks) for (const ref of [...(task.parent ? [task.parent] : []), ...task.waitsOn]) wanted.set(refKey(ref), ref);
    const bySpace = new Map<string, string[]>();
    for (const ref of wanted.values()) bySpace.set(ref.spaceId, [...(bySpace.get(ref.spaceId) ?? []), ref.taskId]);
    const found = new Map<string, Task>();
    for (const [spaceId, ids] of bySpace) {
      if (!(await readable(spaceId))) continue;
      for (const task of await this.k.store.listTasksByIds(spaceId, ids)) found.set(refKey({ spaceId, taskId: task.id }), task);
    }
    return [...wanted.values()].map((ref) => {
      const task = found.get(refKey(ref));
      return task ? { ...ref, title: task.title, status: task.status } : ref;
    });
  }

  private async namesOf(ids: readonly string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    for (const id of new Set(ids)) {
      const member = await this.k.store.getMember(id);
      if (member) names.set(id, member.displayName);
    }
    return names;
  }
}
