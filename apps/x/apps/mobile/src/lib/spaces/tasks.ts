import { useSyncExternalStore } from 'react';
import { taskIsLive, taskWaitsOn, type Member, type NewTask, type Task, type TaskPatch, type TaskRef, type TaskRefInfo, type TaskStatus } from '@rowboat/spaces-protocol';
import type { SpacesClient } from '@x/spaces-client';

// Tasks on the phone (2026-12-01, "pods, org charts and tasks"; harbor spec
// §7 Tasks; the desktop's lib/spaces-tasks.ts). Tasks live in one module
// store per space, fed three ways: a read (a space's tasks, one task, or
// your own), the answer of a write, and the `task` event a screen's live
// socket delivers. The Tasks screen, the task screen and every card in a
// stream read the same store, so a task taken on one screen has moved on the
// one under it, and its card follows.
//
// Reimplemented here rather than shared, as lib/spaces/threads.ts is: the
// desktop's copy lives in renderer files this app can't import. The two
// questions Harbor also asks are not reimplemented: whether a task is live
// and what it still waits on come from the protocol package (`taskIsLive`,
// `taskWaitsOn`), so the phone and the server cannot disagree.
//
// No React Native import in this file: its tests run in Node.

type Ref = TaskRefInfo;
/** The task routes of the shared client, which is all this file asks of one. */
type TasksClient = Pick<SpacesClient, 'listTasks' | 'getTask' | 'createTask' | 'updateTask' | 'takeTask' | 'myTasks' | 'allTasks'>;

const bySpace = new Map<string, Map<string, Task>>();
const listSnapshots = new Map<string, Task[]>();
/** What reads said of named tasks, per org, by `spaceId/taskId`. A task may name one in another space. */
const readRefs = new Map<string, Map<string, Ref>>();
const refSnapshots = new Map<string, Ref[]>();
const listeners = new Set<() => void>();
/** Moves on with every change, so a screen drawing tasks from several orgs at once knows to look again. */
let storeVersion = 0;
const EMPTY: Task[] = [];
const NO_REFS: Ref[] = [];

const keyOf = (org: string, spaceId: string): string => `${org}/${spaceId}`;
export const taskRefKey = (ref: TaskRef): string => `${ref.spaceId}/${ref.taskId}`;

/** When a task last changed; a new task's is its creation. */
export function taskStamp(task: Task): string {
  return task.updatedAt ?? task.createdAt;
}

/**
 * When a finished task was finished. Harbor records it (`finishedAt`,
 * 2026-12-01), so a finished task that is edited afterwards stays where it
 * was in a list of what got done; a task from before Harbor kept it falls
 * back to its last change.
 */
export function finishedStamp(task: Task): string {
  return task.finishedAt ?? taskStamp(task);
}

/**
 * The newer of two copies of one task. A card's copy can be older than the
 * store's (the message was read before the task moved) or newer (the store
 * only knows what a screen last read). On a tie the copy that knows the
 * thread wins: a task gets its thread with the first message about it.
 */
export function newerTask(a: Task, b: Task): Task {
  const [x, y] = [taskStamp(a), taskStamp(b)];
  if (x !== y) return x > y ? a : b;
  return b.threadRoot && !a.threadRoot ? b : a;
}

function changed(org: string, spaceKeys: Iterable<string>): void {
  storeVersion += 1;
  for (const key of spaceKeys) listSnapshots.delete(key);
  refSnapshots.delete(org);
  for (const listener of listeners) listener();
}

/** Fold tasks into the store, keeping the newer copy of each. Each goes to its own space. */
export function noteTasks(org: string, tasks: readonly Task[]): void {
  const touched = new Set<string>();
  for (const task of tasks) {
    const key = keyOf(org, task.spaceId);
    const known = bySpace.get(key) ?? new Map<string, Task>();
    const current = known.get(task.id);
    const next = current ? newerTask(current, task) : task;
    if (next === current) continue;
    known.set(task.id, next);
    bySpace.set(key, known);
    touched.add(key);
  }
  if (touched.size > 0) changed(org, touched);
}

/** Keep what a read said of the tasks its tasks name. The latest read of a ref wins. */
export function noteTaskRefs(org: string, refs: readonly Ref[]): void {
  if (refs.length === 0) return;
  const known = readRefs.get(org) ?? new Map<string, Ref>();
  for (const ref of refs) known.set(taskRefKey(ref), ref);
  readRefs.set(org, known);
  changed(org, []);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every task of the space the store knows, newest first, as Harbor lists them. Ids are ULIDs, so they break a tie in the same order. */
export function spaceTasks(org: string, spaceId: string): Task[] {
  const key = keyOf(org, spaceId);
  let list = listSnapshots.get(key);
  if (!list) {
    list = [...(bySpace.get(key)?.values() ?? [])].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
    listSnapshots.set(key, list);
  }
  return list.length > 0 ? list : EMPTY;
}

/** One task of a space, when the store knows it. */
export function knownTask(org: string, spaceId: string, taskId: string): Task | undefined {
  return bySpace.get(keyOf(org, spaceId))?.get(taskId);
}

/**
 * What this reader knows of every task in the org that another may name:
 * the store's own copy where it has one, since that follows live events,
 * and otherwise what the last read said. A task neither has is left out,
 * which `taskWaitsOn` counts as still waited on.
 */
export function taskRefs(org: string): Ref[] {
  let refs = refSnapshots.get(org);
  if (!refs) {
    const out = new Map<string, Ref>(readRefs.get(org) ?? []);
    for (const [key, tasks] of bySpace) {
      if (!key.startsWith(`${org}/`)) continue;
      for (const task of tasks.values()) out.set(taskRefKey({ spaceId: task.spaceId, taskId: task.id }), { spaceId: task.spaceId, taskId: task.id, title: task.title, status: task.status });
    }
    refs = [...out.values()];
    refSnapshots.set(org, refs);
  }
  return refs.length > 0 ? refs : NO_REFS;
}

export function useSpaceTasks(org: string, spaceId: string): Task[] {
  return useSyncExternalStore(subscribe, () => spaceTasks(org, spaceId));
}

export function useKnownTask(org: string, spaceId: string, taskId: string | undefined): Task | undefined {
  return useSyncExternalStore(subscribe, () => (taskId ? knownTask(org, spaceId, taskId) : undefined));
}

/** A card's task as it stands: the store's copy when it is newer than the message's. */
export function useTask(org: string, task: Task): Task {
  const known = useKnownTask(org, task.spaceId, task.id);
  return known ? newerTask(known, task) : task;
}

/** What this reader knows of the tasks others name, across the org. */
export function useTaskRefs(org: string): Ref[] {
  return useSyncExternalStore(subscribe, () => taskRefs(org));
}

// --- what a task says ----------------------------------------------------------------

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  blocked: 'Blocked',
  in_review: 'In review',
  done: 'Done',
  cancelled: 'Cancelled',
};
export const TASK_STATUSES = Object.keys(TASK_STATUS_LABEL) as TaskStatus[];

export type TaskGroupId = 'open' | 'in_progress' | 'blocked' | 'in_review' | 'done';

/** The Tasks screen's sections, top to bottom. The two ends share the last one: both are work that is over. */
export const TASK_GROUPS: readonly { id: TaskGroupId; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'in_review', label: 'In review' },
  { id: 'done', label: 'Done' },
];

/**
 * Tasks by section. The live sections keep the order given (newest first);
 * Done is the most recently finished first (`finishedStamp`), since that is
 * what was asked about last.
 */
export function groupTasks(tasks: readonly Task[]): Record<TaskGroupId, Task[]> {
  const out: Record<TaskGroupId, Task[]> = { open: [], in_progress: [], blocked: [], in_review: [], done: [] };
  for (const task of tasks) out[task.status === 'cancelled' ? 'done' : task.status].push(task);
  out.done.sort((a, b) => (finishedStamp(a) < finishedStamp(b) ? 1 : finishedStamp(a) > finishedStamp(b) ? -1 : 0));
  return out;
}

/** "Today 3:12 PM", "Yesterday 9:40 AM", "Nov 28", and the year once it is not this one: when a task was finished, for the Done list. */
export function finishedWhen(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime()) / 86_400_000);
  const time = at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

/**
 * Who brought a finished task to its end, in words: its reviewer approved
 * it, or whoever Harbor recorded marked it done or cancelled it
 * (`finishedBy`, falling back to its last change for a task from before
 * Harbor kept it). The desktop's Done view, word for word.
 */
export function finishedByLine(task: Pick<Task, 'status' | 'reviewer' | 'finishedBy' | 'updatedBy'>, nameOf: (memberId: string) => string): string | null {
  const cancelled = task.status === 'cancelled';
  if (task.reviewer && !cancelled) return `Approved by ${nameOf(task.reviewer)}`;
  const finisher = task.finishedBy ?? task.updatedBy;
  return finisher ? `${cancelled ? 'Cancelled' : 'Marked done'} by ${nameOf(finisher.memberId)}` : null;
}

/** What a finished task's entry says when nothing was written of what came of it. */
export function noResultLine(task: Pick<Task, 'status'>): string {
  return task.status === 'cancelled' ? 'Cancelled, with nothing to show for it.' : 'No result was written.';
}

/** Whose tasks the screen shows: everyone's, no one's, or one member's. */
export type AssigneeFilter = 'all' | 'unassigned' | (string & {});

export function filterTasks(tasks: readonly Task[], assignee: AssigneeFilter): Task[] {
  if (assignee === 'all') return [...tasks];
  return tasks.filter((task) => (assignee === 'unassigned' ? task.assignee === undefined : task.assignee === assignee));
}

/** The tasks this one still waits on, as this reader may know them: the protocol's answer, with a title where they can see one. */
export function waitingOn(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): Ref[] {
  const byKey = new Map(refs.map((ref) => [taskRefKey(ref), ref]));
  return taskWaitsOn(task, refs).map((ref) => byKey.get(taskRefKey(ref)) ?? ref);
}

/**
 * Whether something is known of every task this one waits on: a read said
 * what the reader may know of it (its title, or that they cannot see it), or
 * the store holds the task itself. A card met in a stream carries only its
 * own task, so until a read has covered the tasks it names nothing can be
 * said of them, least of all that the reader cannot see them.
 */
export function refsCover(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): boolean {
  if (task.waitsOn.length === 0) return true;
  const known = new Set(refs.map(taskRefKey));
  return task.waitsOn.every((ref) => known.has(taskRefKey(ref)));
}

/** "Waits on: Draft the note", or null when it waits on nothing. A task the reader cannot see has no title to give. */
export function waitsOnLine(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): string | null {
  const waiting = waitingOn(task, refs);
  if (waiting.length === 0) return null;
  const titles = waiting.flatMap((ref) => (ref.title ? [ref.title] : []));
  if (titles.length === 0) return waiting.length === 1 ? 'Waits on a task you can’t see' : `Waits on ${waiting.length} tasks you can’t see`;
  const more = waiting.length - 1;
  return `Waits on: ${titles[0]}${more > 0 ? ` and ${more} more` : ''}`;
}

const pad = (n: number): string => String(n).padStart(2, '0');
/** A day on the reader's own calendar, YYYY-MM-DD: today's, or the one a date picker answered. */
export const dateOf = (at = new Date()): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
/**
 * The day a moment falls on in UTC. Android's date dialog answers the picked
 * day as its midnight in UTC (Material's `selectedDateMillis`), so west of
 * Greenwich the phone's own calendar would read it as the day before.
 */
export const utcDateOf = (at: Date): string => at.toISOString().slice(0, 10);
/** A task's due date as a moment the picker can show: noon, so no zone moves it to the day before. */
export const dueAsDate = (due: string): Date => new Date(`${due}T12:00:00`);

/** A due date in words, and whether it has passed for a task still to be done. A date, not a moment: nothing happens when it passes. */
export function dueLabel(task: Pick<Task, 'due' | 'status'>, today = dateOf()): { text: string; overdue: boolean } | null {
  if (!task.due) return null;
  const sameYear = task.due.slice(0, 4) === today.slice(0, 4);
  const text = task.due === today ? 'Due today' : `Due ${dueAsDate(task.due).toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })}`;
  return { text, overdue: taskIsLive(task.status) && task.due < today };
}

/** Your tasks by the space they are in, in the order the spaces are given; a space not named comes last. */
export function tasksBySpace(tasks: readonly Task[], spaceOrder: readonly string[]): { spaceId: string; tasks: Task[] }[] {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) groups.set(task.spaceId, [...(groups.get(task.spaceId) ?? []), task]);
  const rank = (spaceId: string): number => {
    const at = spaceOrder.indexOf(spaceId);
    return at === -1 ? spaceOrder.length : at;
  };
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([spaceId, list]) => ({ spaceId, tasks: list }));
}

/** In My tasks: yours to check, not to do. The one kind of row there that is not assigned to you. */
export function isToReview(task: Pick<Task, 'status' | 'reviewer' | 'assignee'>, me: string): boolean {
  return task.status === 'in_review' && task.reviewer === me && task.assignee !== me;
}

// --- what a member may do -------------------------------------------------------------

export interface TaskActions {
  take: boolean;
  handOn: boolean;
  block: boolean;
  sendForReview: boolean;
  /** The reviewer's, on a task waiting for them. */
  approve: boolean;
  sendBack: boolean;
  /** Finishing a task no one reviews, or the reviewer finishing theirs before it was sent to them. */
  markDone: boolean;
  cancel: boolean;
  reopen: boolean;
}

/**
 * The actions the task screen offers this member, following Harbor's rules
 * (CONTRACT.md Tasks) so a button that is shown is one Harbor accepts: a
 * task with a reviewer is finished by the reviewer alone, taking needs a
 * live task no one has, and either end reopens. The desktop's `taskActions`,
 * rule for rule. Harbor still decides; a refusal is shown as it comes back.
 */
export function taskActions(task: Task, me: string | undefined): TaskActions {
  const live = taskIsLive(task.status);
  const reviewing = task.reviewer !== undefined && task.reviewer === me;
  const inReview = task.status === 'in_review';
  return {
    take: live && task.assignee === undefined,
    handOn: live,
    block: live && task.status !== 'blocked',
    sendForReview: live && !inReview,
    approve: inReview && reviewing,
    sendBack: inReview && reviewing,
    markDone: live && !inReview && (task.reviewer === undefined || reviewing),
    cancel: live,
    reopen: !live,
  };
}

/** Where a reopened task goes back to: in progress when a member still has it, open when no one does. */
export function reopenedStatus(task: Pick<Task, 'assignee'>): TaskStatus {
  return task.assignee ? 'in_progress' : 'open';
}

/** Once named, the reviewer is changed only by the reviewer, the member who opened the task, or an admin (CONTRACT.md Tasks, The reviewer). */
export function maySetReviewer(task: Pick<Task, 'reviewer' | 'createdBy'>, me: string | undefined, isAdmin: boolean): boolean {
  return task.reviewer === undefined || task.reviewer === me || task.createdBy.memberId === me || isAdmin;
}

/**
 * The members a task can be asked of, or checked by: people and agents are
 * one list, by name. Someone who has left, or Jev, cannot be asked for
 * anything; `exclude` is a member who cannot be picked here, the one who
 * already has it in a hand-off.
 */
export function taskCandidates<M extends Pick<Member, 'id' | 'displayName' | 'deactivatedAt' | 'removedAt' | 'agentKind'>>(members: Iterable<M>, exclude?: string): M[] {
  return [...members]
    .filter((m) => m.id !== exclude && !m.deactivatedAt && !m.removedAt && m.agentKind !== 'jev')
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export type TaskDraft = Omit<NewTask, 'actingMode' | 'agentName'>;
export type TaskChange = Omit<TaskPatch, 'actingMode' | 'agentName'>;

// The changes to a task that need words (the desktop's task-actions.tsx).
// Harbor will not block a task without the reason, finish one without what
// came of it, or put one in review with no reviewer, and a hand-off carries a
// note so the thread is the task's history in the words of the members who
// did the work. Each is one sheet on the phone.
export type TaskPromptKind = 'hand_on' | 'block' | 'review' | 'done' | 'send_back' | 'cancel';

export interface TaskPromptCopy {
  title: string;
  about: string;
  field: string;
  placeholder: string;
  /** The words cannot be left out. */
  required: boolean;
  confirm: string;
  /** The most Harbor takes for these words. */
  maxLength: number;
}

/** What a sheet says. The desktop's copy, word for word. */
export function taskPromptCopy(kind: TaskPromptKind, task: Pick<Task, 'reviewer'>, me: string | undefined): TaskPromptCopy {
  switch (kind) {
    case 'hand_on':
      return { title: 'Hand on', about: 'Pass this task to another member. Your note goes in the task’s thread, where they are told.', field: 'Note', placeholder: 'What is done, what is left, and where the outputs are', required: true, confirm: 'Hand on', maxLength: 4000 };
    case 'block':
      return { title: 'Mark blocked', about: 'Say what you need and from whom. The member who asked for this task is told.', field: 'Why is it blocked?', placeholder: 'What you need to move again', required: true, confirm: 'Mark blocked', maxLength: 1000 };
    case 'review':
      return { title: 'Send for review', about: task.reviewer ? 'The reviewer is told in the task’s thread. Only they can mark it done.' : 'A task needs a reviewer to be in review. Only they can mark it done.', field: 'Note', placeholder: 'What to look at, and where the outputs are (optional)', required: false, confirm: 'Send for review', maxLength: 4000 };
    case 'done':
      return task.reviewer !== undefined && task.reviewer === me
        ? { title: 'Approve', about: 'Marks the task done. The member who asked and the one who had it are told.', field: 'What came of it?', placeholder: 'What was done, in a line or two', required: true, confirm: 'Approve', maxLength: 4000 }
        : { title: 'Mark done', about: 'The member who asked is told.', field: 'What came of it?', placeholder: 'What was done, in a line or two', required: true, confirm: 'Mark done', maxLength: 4000 };
    case 'send_back':
      return { title: 'Send back', about: 'Returns the task to in progress. The member who has it is told, with your note.', field: 'Note', placeholder: 'What needs to change before it is done', required: true, confirm: 'Send back', maxLength: 4000 };
    case 'cancel':
      return { title: 'Cancel task', about: 'A task is cancelled, not deleted: it stays in Done and can be reopened.', field: 'Note', placeholder: 'Why it is not needed (optional)', required: false, confirm: 'Cancel task', maxLength: 4000 };
  }
}

/** Whether the sheet also asks for a member: who it is handed to, or the reviewer a task without one needs. */
export function promptPicksMember(kind: TaskPromptKind, task: Pick<Task, 'reviewer'>): boolean {
  return kind === 'hand_on' || (kind === 'review' && task.reviewer === undefined);
}

/** Whether what the sheet holds is enough to send. */
export function promptReady(kind: TaskPromptKind, task: Pick<Task, 'reviewer'>, me: string | undefined, input: { words: string; member?: string }): boolean {
  if (taskPromptCopy(kind, task, me).required && input.words.trim().length === 0) return false;
  return !promptPicksMember(kind, task) || input.member !== undefined;
}

/** What a filled sheet sends. The words are the reason, the result, or the note that rides the line in the task's thread. */
export function promptChange(kind: TaskPromptKind, task: Pick<Task, 'reviewer'>, input: { words: string; member?: string }): TaskChange {
  const words = input.words.trim();
  const note = words ? { note: words } : {};
  switch (kind) {
    case 'hand_on':
      return { assignee: input.member!, ...note };
    case 'block':
      return { status: 'blocked', blocked: words };
    case 'review':
      return { status: 'in_review', ...(task.reviewer === undefined ? { reviewer: input.member! } : {}), ...note };
    case 'done':
      return { status: 'done', result: words };
    case 'send_back':
      return { status: 'in_progress', ...note };
    case 'cancel':
      return { status: 'cancelled', ...note };
  }
}

/**
 * Moving a task to a status from the status menu: the statuses that need
 * words name their sheet, the rest are a change written at once, and the
 * status it already has is nothing. Out of review by the reviewer is sending
 * it back, which carries a note.
 */
export function moveTo(task: Pick<Task, 'status' | 'reviewer'>, status: TaskStatus, me: string | undefined): { prompt: TaskPromptKind } | { change: TaskChange } | null {
  if (status === task.status) return null;
  if (status === 'blocked') return { prompt: 'block' };
  if (status === 'in_review') return { prompt: 'review' };
  if (status === 'done') return { prompt: 'done' };
  if (status === 'cancelled') return { prompt: 'cancel' };
  if (task.status === 'in_review' && status === 'in_progress' && task.reviewer !== undefined && task.reviewer === me) return { prompt: 'send_back' };
  return { change: { status } };
}

/** An output is a link. What the add-a-link sheet holds as an output, or null when the link is not one Harbor takes. */
export function outputOf(input: { title: string; url: string }): { title: string; url: string } | null {
  const url = input.url.trim();
  if (!/^https?:\/\/\S+$/.test(url)) return null;
  return { title: input.title.trim() || url, url };
}

// --- reading and writing ---------------------------------------------------------------

/** Read a space's tasks into the store, with what this reader may know of the tasks they name. */
export async function loadSpaceTasks(client: TasksClient, org: string, spaceId: string): Promise<{ tasks: Task[]; refs: Ref[] }> {
  const read = await client.listTasks(spaceId);
  noteTasks(org, read.tasks);
  noteTaskRefs(org, read.refs);
  return read;
}

const cardReads = new Map<string, Promise<void>>();

/**
 * A card in a stream names tasks nothing has been read about: read its
 * space's tasks, once per space, so the card can say what it waits on. A
 * read that failed is asked for again by the next card that needs it.
 */
export function readForCards(client: TasksClient, org: string, spaceId: string): Promise<void> {
  const key = keyOf(org, spaceId);
  const running = cardReads.get(key);
  if (running) return running;
  const read = loadSpaceTasks(client, org, spaceId).then(
    () => {},
    () => {
      cardReads.delete(key);
    },
  );
  cardReads.set(key, read);
  return read;
}

/** Read one task into the store and answer the tasks that are part of it, which only this read knows. */
export async function loadTask(client: TasksClient, org: string, spaceId: string, taskId: string): Promise<{ task: Task; children: Ref[] }> {
  const read = await client.getTask(spaceId, taskId);
  noteTasks(org, [read.task]);
  noteTaskRefs(org, read.refs);
  return { task: read.task, children: read.children };
}

/** Open a task. The store has it before the `task` event arrives. `message` is the card Harbor posted, when it is for someone else. */
export async function createTask(client: TasksClient, org: string, spaceId: string, draft: TaskDraft): Promise<Awaited<ReturnType<TasksClient['createTask']>>> {
  const written = await client.createTask(spaceId, draft);
  noteTasks(org, [written.task]);
  return written;
}

/** Change a task. A refusal is thrown as Harbor worded it, for whoever asked to show. */
export async function changeTask(client: TasksClient, org: string, task: Pick<Task, 'id' | 'spaceId'>, change: TaskChange): Promise<Task> {
  const written = await client.updateTask(task.spaceId, task.id, change);
  noteTasks(org, [written.task]);
  return written.task;
}

/** Take a task no one has. `taken` false is an outcome: another member got there first, and the task says who. */
export async function takeTask(client: TasksClient, org: string, task: Pick<Task, 'id' | 'spaceId'>): Promise<{ task: Task; taken: boolean }> {
  const answer = await client.takeTask(task.spaceId, task.id);
  noteTasks(org, [answer.task]);
  return { task: answer.task, taken: answer.taken };
}

// --- your tasks, and everyone's ---------------------------------------------------------

// Your tasks in an org (harbor myTasks; the desktop's lib/spaces-my-tasks.ts):
// the live tasks you have, and the ones waiting for your review, in every
// space you are in. Harbor decides the list, so it is kept as Harbor last
// answered it and asked for again when something may have moved; the store
// above only gets the tasks folded in, so one opened from the list is drawn
// before its space has been asked.
//
// Everyone's since 2026-12-22 (#1777, #1786; the desktop's Activity Tasks tab
// from #1776 and #1783): `all` is harbor allTasks, every task still to be done
// in the spaces you are in, whoever has it, and the ones finished in the last
// FINISHED_DAYS. Activity's Tasks tab draws it, Everyone or Mine. One store,
// keyed by which list and org.

export type TaskScope = 'mine' | 'all';

export interface MyTasks {
  tasks: Task[];
  loaded: boolean;
}

/**
 * How far back Everyone's finished tasks are read (the desktop's FINISHED_DAYS,
 * #1783): enough for Done to say what got done lately without asking Harbor
 * for every task ever closed. Older ones are in their own space's Tasks.
 */
export const FINISHED_DAYS = 30;

/** The start of the day FINISHED_DAYS ago, on this phone's clock. */
export function finishedSince(now = new Date()): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - FINISHED_DAYS).toISOString();
}

const NONE: MyTasks = { tasks: [], loaded: false };
/** Replaced, never changed in place, so it is its own snapshot for a screen across orgs. */
let lists = new Map<string, MyTasks>();
const listsListeners = new Set<() => void>();
const listsInFlight = new Map<string, Promise<void>>();
const listKey = (scope: TaskScope, org: string): string => `${scope}:${org}`;

function setList(scope: TaskScope, org: string, list: MyTasks): void {
  lists = new Map(lists).set(listKey(scope, org), list);
  for (const listener of listsListeners) listener();
}

function refreshList(scope: TaskScope, client: TasksClient, org: string, now?: Date): Promise<void> {
  const key = listKey(scope, org);
  const running = listsInFlight.get(key);
  if (running) return running;
  const run = (scope === 'all' ? client.allTasks({ finishedSince: finishedSince(now) }) : client.myTasks())
    .then(({ tasks, refs }) => {
      noteTasks(org, tasks);
      noteTaskRefs(org, refs);
      setList(scope, org, { tasks, loaded: true });
    })
    .finally(() => listsInFlight.delete(key));
  listsInFlight.set(key, run);
  return run;
}

/** Ask Harbor for your tasks. One request per org at a time; a failure is thrown for the screen to say. */
export function refreshMyTasks(client: TasksClient, org: string): Promise<void> {
  return refreshList('mine', client, org);
}

/** Ask Harbor for everyone's tasks across the org's spaces, finished ones since FINISHED_DAYS ago included. As `refreshMyTasks`. */
export function refreshAllTasks(client: TasksClient, org: string, now?: Date): Promise<void> {
  return refreshList('all', client, org, now);
}

const subscribeLists = (listener: () => void) => {
  listsListeners.add(listener);
  return () => {
    listsListeners.delete(listener);
  };
};

/** Your tasks as Harbor last answered them. */
export function useMyTasks(org: string | undefined): MyTasks {
  return useSyncExternalStore(subscribeLists, () => (org ? lists.get(listKey('mine', org)) ?? NONE : NONE));
}

/** Both lists of every org as Harbor last answered them, for a screen across orgs: read one with `taskList`. */
export function useTaskLists(): ReadonlyMap<string, MyTasks> {
  return useSyncExternalStore(subscribeLists, () => lists);
}

/** One list out of `useTaskLists`. */
export function taskList(all: ReadonlyMap<string, MyTasks>, scope: TaskScope, org: string): MyTasks {
  return all.get(listKey(scope, org)) ?? NONE;
}

/** Moves on with every change to the task store, in any org. */
export function useTaskStoreVersion(): number {
  return useSyncExternalStore(subscribe, () => storeVersion);
}

/**
 * Everyone's list with yours folded in: Harbor lists at most 500 of
 * everyone's, so one of yours may be missing from it (the desktop's
 * Activity Tasks, #1783).
 */
export function listedTasks(all: readonly Task[], mine: readonly Task[]): Task[] {
  const seen = new Set(all.map((t) => t.id));
  return [...all, ...mine.filter((t) => !seen.has(t.id))];
}

/** Each task as the store has it now, so one changed here, or by anyone, moves at once. */
export function latestTasks(org: string, tasks: readonly Task[]): Task[] {
  return tasks.map((task) => {
    const known = knownTask(org, task.spaceId, task.id);
    return known ? newerTask(known, task) : task;
  });
}

/** Mine across spaces: what is yours to do or to check, as a space's Mine is (the desktop's Activity Tasks, #1783). */
export function isMine(task: Pick<Task, 'assignee' | 'reviewer'>, me: string): boolean {
  return task.assignee === me || task.reviewer === me;
}

/** Forget everything: on sign-out (the store holds task titles and texts), and in tests. */
export function resetTaskStore(): void {
  bySpace.clear();
  listSnapshots.clear();
  readRefs.clear();
  refSnapshots.clear();
  lists = new Map();
  listsInFlight.clear();
  cardReads.clear();
  storeVersion += 1;
  for (const listener of listeners) listener();
  for (const listener of listsListeners) listener();
}
