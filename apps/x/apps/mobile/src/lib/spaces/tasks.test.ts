import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task, TaskRefInfo, TaskStatus } from '@rowboat/spaces-protocol';

import {
  changeTask,
  createTask,
  dateOf,
  dueAsDate,
  dueLabel,
  FINISHED_DAYS,
  filterTasks,
  finishedSince,
  finishedByLine,
  finishedStamp,
  finishedWhen,
  groupTasks,
  isMine,
  isToReview,
  knownTask,
  latestTasks,
  listedTasks,
  loadSpaceTasks,
  loadTask,
  maySetReviewer,
  moveTo,
  newerTask,
  noResultLine,
  noteTaskRefs,
  noteTasks,
  outputOf,
  promptChange,
  promptPicksMember,
  promptReady,
  readForCards,
  refreshAllTasks,
  refreshMyTasks,
  refsCover,
  reopenedStatus,
  resetTaskStore,
  spaceTasks,
  takeTask,
  taskActions,
  taskList,
  taskCandidates,
  taskPromptCopy,
  taskRefs,
  tasksBySpace,
  utcDateOf,
  waitsOnLine,
} from './tasks';

const ORG = 'acme.spaces.test';
const SPACE = '01HSPACE0000000000000000AA';
const OTHER = '01HSPACE0000000000000000BB';
const ANA = 'mem_ana';
const BO = 'mem_bo';
const CY = 'mem_cy';

let n = 0;
function aTask(over: Partial<Task> = {}): Task {
  n += 1;
  return {
    id: `01HTASK${String(n).padStart(19, '0')}`,
    spaceId: SPACE,
    title: `Task ${n}`,
    status: 'open',
    waitsOn: [],
    outputs: [],
    createdBy: { memberId: ANA, actingMode: 'direct' },
    createdAt: `2026-12-01T10:00:${String(n % 60).padStart(2, '0')}.000Z`,
    ...over,
  };
}
const refOf = (task: Task): { spaceId: string; taskId: string } => ({ spaceId: task.spaceId, taskId: task.id });

beforeEach(() => {
  resetTaskStore();
  n = 0;
});

describe('the task store', () => {
  it('keeps the newer copy of a task, whichever arrives first', () => {
    const first = aTask();
    const moved: Task = { ...first, status: 'in_progress', assignee: BO, updatedAt: '2026-12-01T11:00:00.000Z' };
    noteTasks(ORG, [moved]);
    // A card read before the task moved carries the older copy: it must not undo the move.
    noteTasks(ORG, [first]);
    expect(knownTask(ORG, SPACE, first.id)).toEqual(moved);
    expect(newerTask(first, moved)).toBe(moved);
    expect(newerTask(moved, first)).toBe(moved);
  });

  it('takes the copy that knows the thread when two are as old as each other', () => {
    const task = aTask();
    const threaded: Task = { ...task, threadRoot: '01HMSG00000000000000000001' };
    noteTasks(ORG, [task]);
    noteTasks(ORG, [threaded]);
    expect(knownTask(ORG, SPACE, task.id)?.threadRoot).toBe(threaded.threadRoot);
    // And never loses it to a copy that does not.
    noteTasks(ORG, [task]);
    expect(knownTask(ORG, SPACE, task.id)?.threadRoot).toBe(threaded.threadRoot);
  });

  it('lists a space newest first and puts each task in its own space', () => {
    const older = aTask({ createdAt: '2026-11-30T09:00:00.000Z' });
    const newer = aTask({ createdAt: '2026-12-01T09:00:00.000Z' });
    const elsewhere = aTask({ spaceId: OTHER });
    noteTasks(ORG, [older, elsewhere, newer]);
    expect(spaceTasks(ORG, SPACE).map((t) => t.id)).toEqual([newer.id, older.id]);
    expect(spaceTasks(ORG, OTHER).map((t) => t.id)).toEqual([elsewhere.id]);
    expect(spaceTasks('another.org', SPACE)).toEqual([]);
  });

  it('hands back the same list until something changes, so a screen does not redraw for nothing', () => {
    const task = aTask();
    noteTasks(ORG, [task]);
    const before = spaceTasks(ORG, SPACE);
    noteTasks(ORG, [task]);
    expect(spaceTasks(ORG, SPACE)).toBe(before);
    noteTasks(ORG, [{ ...task, title: 'Renamed', updatedAt: '2026-12-01T12:00:00.000Z' }]);
    expect(spaceTasks(ORG, SPACE)).not.toBe(before);
  });

  it('says of a named task what the store knows, over what a read said', () => {
    const named = aTask({ title: 'Draft the note', status: 'in_progress' });
    noteTaskRefs(ORG, [{ ...refOf(named), title: 'Draft the note', status: 'open' }, { spaceId: OTHER, taskId: '01HTASKHIDDEN0000000000000' }]);
    noteTasks(ORG, [named]);
    const refs = taskRefs(ORG);
    expect(refs.find((r) => r.taskId === named.id)).toEqual({ ...refOf(named), title: 'Draft the note', status: 'in_progress' });
    // A task in a space the reader cannot read stays its two ids and nothing else.
    expect(refs.find((r) => r.taskId === '01HTASKHIDDEN0000000000000')).toEqual({ spaceId: OTHER, taskId: '01HTASKHIDDEN0000000000000' });
  });

  it('forgets everything on sign-out', () => {
    noteTasks(ORG, [aTask()]);
    noteTaskRefs(ORG, [{ spaceId: OTHER, taskId: 'x' }]);
    resetTaskStore();
    expect(spaceTasks(ORG, SPACE)).toEqual([]);
    expect(taskRefs(ORG)).toEqual([]);
  });
});

describe('what the Tasks screen shows', () => {
  it('groups by status, with done and cancelled together, most recently finished first', () => {
    const open = aTask();
    const doing = aTask({ status: 'in_progress' });
    const blocked = aTask({ status: 'blocked', blocked: 'Need the key' });
    const review = aTask({ status: 'in_review', reviewer: BO });
    const done = aTask({ status: 'done', result: 'Shipped', updatedAt: '2026-12-01T12:00:00.000Z' });
    const cancelled = aTask({ status: 'cancelled', updatedAt: '2026-12-01T13:00:00.000Z' });
    const groups = groupTasks([open, doing, blocked, review, done, cancelled]);
    expect(groups.open).toEqual([open]);
    expect(groups.in_progress).toEqual([doing]);
    expect(groups.blocked).toEqual([blocked]);
    expect(groups.in_review).toEqual([review]);
    expect(groups.done.map((t) => t.id)).toEqual([cancelled.id, done.id]);
  });

  it('orders Done by when Harbor says a task was finished, so a later edit does not move it', () => {
    const first = aTask({ status: 'done', result: 'x', finishedAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T15:00:00.000Z' });
    const second = aTask({ status: 'cancelled', finishedAt: '2026-12-01T11:00:00.000Z', updatedAt: '2026-12-01T11:00:00.000Z' });
    // A task from before Harbor kept the time falls back to its last change.
    const old = aTask({ status: 'done', result: 'y', updatedAt: '2026-12-01T10:00:00.000Z' });
    expect(groupTasks([first, second, old]).done.map((t) => t.id)).toEqual([second.id, old.id, first.id]);
    expect(finishedStamp(first)).toBe('2026-12-01T09:00:00.000Z');
    expect(finishedStamp(old)).toBe('2026-12-01T10:00:00.000Z');
  });

  it('says who brought a finished task to its end, and when', () => {
    const nameOf = (id: string) => ({ [ANA]: 'Ana', [BO]: 'Bo', [CY]: 'Cy' })[id] ?? 'Unknown member';
    const by = (memberId: string) => ({ memberId, actingMode: 'direct' as const });
    // A reviewed task was approved by its reviewer.
    expect(finishedByLine({ status: 'done', reviewer: BO, finishedBy: by(BO) }, nameOf)).toBe('Approved by Bo');
    expect(finishedByLine({ status: 'done', finishedBy: by(ANA) }, nameOf)).toBe('Marked done by Ana');
    // What Harbor recorded, not whoever edited it afterwards.
    expect(finishedByLine({ status: 'done', finishedBy: by(ANA), updatedBy: by(CY) }, nameOf)).toBe('Marked done by Ana');
    expect(finishedByLine({ status: 'cancelled', reviewer: BO, finishedBy: by(CY) }, nameOf)).toBe('Cancelled by Cy');
    expect(finishedByLine({ status: 'done', updatedBy: by(CY) }, nameOf)).toBe('Marked done by Cy');
    expect(finishedByLine({ status: 'done' }, nameOf)).toBeNull();
    expect(noResultLine({ status: 'done' })).toBe('No result was written.');
    expect(noResultLine({ status: 'cancelled' })).toBe('Cancelled, with nothing to show for it.');

    const now = new Date(2026, 11, 1, 18, 0);
    expect(finishedWhen(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toMatch(/^Today /);
    expect(finishedWhen(new Date(2026, 10, 30, 23, 0).toISOString(), now)).toMatch(/^Yesterday /);
    expect(finishedWhen(new Date(2026, 10, 20, 12, 0).toISOString(), now)).not.toMatch(/Today|Yesterday|2026/);
    expect(finishedWhen(new Date(2025, 10, 20, 12, 0).toISOString(), now)).toContain('2025');
  });

  it('filters by whose tasks they are', () => {
    const mine = aTask({ assignee: ANA });
    const theirs = aTask({ assignee: BO });
    const noOnes = aTask();
    const all = [mine, theirs, noOnes];
    expect(filterTasks(all, 'all')).toEqual(all);
    expect(filterTasks(all, ANA)).toEqual([mine]);
    expect(filterTasks(all, 'unassigned')).toEqual([noOnes]);
  });

  it('says what a task waits on, by the protocol’s rule', () => {
    const live = aTask({ title: 'Draft the note', status: 'in_progress' });
    const finished = aTask({ title: 'Book the room', status: 'done' });
    const hidden = { spaceId: OTHER, taskId: '01HTASKHIDDEN0000000000000' };
    const refs: TaskRefInfo[] = [
      { ...refOf(live), title: live.title, status: live.status },
      { ...refOf(finished), title: finished.title, status: finished.status },
      hidden,
    ];
    expect(waitsOnLine({ waitsOn: [] }, refs)).toBeNull();
    // A finished task is not waited on.
    expect(waitsOnLine({ waitsOn: [refOf(finished)] }, refs)).toBeNull();
    expect(waitsOnLine({ waitsOn: [refOf(live)] }, refs)).toBe('Waits on: Draft the note');
    expect(waitsOnLine({ waitsOn: [refOf(live), refOf(finished), hidden] }, refs)).toBe('Waits on: Draft the note and 1 more');
    // One the reader cannot see counts as still waited on, and has no title to give.
    expect(waitsOnLine({ waitsOn: [hidden] }, refs)).toBe('Waits on a task you can’t see');
    expect(waitsOnLine({ waitsOn: [hidden, { spaceId: OTHER, taskId: 'unknown' }] }, refs)).toBe('Waits on 2 tasks you can’t see');
  });

  it('says nothing of what a task waits on until a read has covered the tasks it names', () => {
    const named = aTask({ title: 'Draft the note' });
    const hidden = { spaceId: OTHER, taskId: '01HTASKHIDDEN0000000000000' };
    const waiting = { waitsOn: [refOf(named), hidden] };
    // A card met in a stream carries only its own task: nothing is known of the two it names.
    expect(refsCover(waiting, [])).toBe(false);
    expect(refsCover(waiting, [{ ...refOf(named), title: named.title, status: named.status }])).toBe(false);
    // A read answers both: one with its title, one as the ids alone, which is what "you can't see it" is.
    expect(refsCover(waiting, [{ ...refOf(named), title: named.title, status: named.status }, hidden])).toBe(true);
    expect(refsCover({ waitsOn: [] }, [])).toBe(true);
  });

  it('marks a due date overdue only on a task still to be done', () => {
    const today = '2026-12-01';
    expect(dueLabel({ status: 'open' }, today)).toBeNull();
    expect(dueLabel({ due: '2026-12-01', status: 'open' }, today)).toEqual({ text: 'Due today', overdue: false });
    expect(dueLabel({ due: '2026-11-28', status: 'in_progress' }, today)?.overdue).toBe(true);
    expect(dueLabel({ due: '2026-11-28', status: 'done' }, today)?.overdue).toBe(false);
    expect(dueLabel({ due: '2026-11-28', status: 'cancelled' }, today)?.overdue).toBe(false);
    expect(dueLabel({ due: '2026-12-05', status: 'blocked' }, today)?.overdue).toBe(false);
    // Another year says which.
    expect(dueLabel({ due: '2027-01-05', status: 'open' }, today)?.text).toContain('2027');
    expect(dueLabel({ due: '2026-12-05', status: 'open' }, today)?.text).not.toContain('2026');
  });

  it('reads the day Android’s date dialog answered as the day that was picked, whatever the phone’s zone', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      // Dec 10 picked: the dialog answers its midnight in UTC, which is still the 9th in Los Angeles.
      const answered = new Date('2026-12-10T00:00:00.000Z');
      expect(dateOf(answered)).toBe('2026-12-09');
      expect(utcDateOf(answered)).toBe('2026-12-10');
      // A due date goes to the picker as noon on the phone's own calendar, and reads back as itself.
      expect(dateOf(dueAsDate('2026-12-10'))).toBe('2026-12-10');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('groups your tasks by space in the order the spaces are given', () => {
    const a = aTask();
    const b = aTask({ spaceId: OTHER });
    const c = aTask();
    const unknown = aTask({ spaceId: '01HSPACE0000000000000000ZZ' });
    expect(tasksBySpace([a, unknown, b, c], [OTHER, SPACE])).toEqual([
      { spaceId: OTHER, tasks: [b] },
      { spaceId: SPACE, tasks: [a, c] },
      { spaceId: unknown.spaceId, tasks: [unknown] },
    ]);
  });

  it('marks a task that is yours to check and not to do', () => {
    expect(isToReview({ status: 'in_review', reviewer: ANA, assignee: BO }, ANA)).toBe(true);
    expect(isToReview({ status: 'in_review', reviewer: ANA, assignee: ANA }, ANA)).toBe(false);
    expect(isToReview({ status: 'in_progress', reviewer: ANA, assignee: BO }, ANA)).toBe(false);
    expect(isToReview({ status: 'in_review', reviewer: BO, assignee: ANA }, ANA)).toBe(false);
  });

  it('offers as assignee or reviewer everyone who can be asked, by name', () => {
    const members = [
      { id: 'c', displayName: 'Cy' },
      { id: 'a', displayName: 'Ana' },
      { id: 'gone', displayName: 'Gone', deactivatedAt: '2026-11-01T00:00:00.000Z' },
      { id: 'out', displayName: 'Out', removedAt: '2026-11-01T00:00:00.000Z' },
      { id: 'jev', displayName: 'Jev', agentKind: 'jev' as const },
      { id: 'b', displayName: 'Bot', agentKind: 'hermes' as const },
    ];
    expect(taskCandidates(members).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    // The member who already has it cannot be handed it.
    expect(taskCandidates(members, 'a').map((m) => m.id)).toEqual(['b', 'c']);
  });
});

describe('the actions a member is offered', () => {
  const none = { take: false, handOn: false, block: false, sendForReview: false, approve: false, sendBack: false, markDone: false, cancel: false, reopen: false };

  it('offers Take on a live task no one has', () => {
    expect(taskActions(aTask(), ANA)).toEqual({ ...none, take: true, handOn: true, block: true, sendForReview: true, markDone: true, cancel: true });
    expect(taskActions(aTask({ assignee: BO, status: 'in_progress' }), ANA).take).toBe(false);
  });

  it('leaves finishing a reviewed task to its reviewer', () => {
    const reviewed = aTask({ status: 'in_progress', assignee: ANA, reviewer: BO });
    // The member doing the work sends it for review; they cannot mark it done.
    expect(taskActions(reviewed, ANA)).toEqual({ ...none, handOn: true, block: true, sendForReview: true, cancel: true });
    // The reviewer may finish it before it was sent to them.
    expect(taskActions(reviewed, BO).markDone).toBe(true);
  });

  it('gives a task in review to its reviewer alone: approve, or send back', () => {
    const inReview = aTask({ status: 'in_review', assignee: ANA, reviewer: BO });
    expect(taskActions(inReview, BO)).toEqual({ ...none, handOn: true, block: true, approve: true, sendBack: true, cancel: true });
    expect(taskActions(inReview, ANA)).toEqual({ ...none, handOn: true, block: true, cancel: true });
    expect(taskActions(inReview, undefined).approve).toBe(false);
  });

  it('does not offer Mark blocked on a task that is blocked', () => {
    expect(taskActions(aTask({ status: 'blocked', blocked: 'Need the key', assignee: ANA }), ANA).block).toBe(false);
  });

  it('offers only Reopen on either end', () => {
    for (const status of ['done', 'cancelled'] as TaskStatus[]) {
      expect(taskActions(aTask({ status, assignee: ANA }), ANA)).toEqual({ ...none, reopen: true });
    }
    expect(reopenedStatus({ assignee: ANA })).toBe('in_progress');
    expect(reopenedStatus({})).toBe('open');
  });

  it('lets only the reviewer, the member who opened the task, or an admin change a named reviewer', () => {
    const task = aTask({ reviewer: BO });
    expect(maySetReviewer(aTask(), CY, false)).toBe(true); // naming the first reviewer is any member's
    expect(maySetReviewer(task, BO, false)).toBe(true);
    expect(maySetReviewer(task, ANA, false)).toBe(true); // ANA opened it
    expect(maySetReviewer(task, CY, false)).toBe(false);
    expect(maySetReviewer(task, CY, true)).toBe(true);
  });
});

describe('the changes that need words', () => {
  it('requires the words Harbor requires', () => {
    const task = aTask({ assignee: ANA });
    const required = (kind: Parameters<typeof taskPromptCopy>[0]) => taskPromptCopy(kind, task, ANA).required;
    expect(required('hand_on')).toBe(true);
    expect(required('block')).toBe(true);
    expect(required('done')).toBe(true);
    expect(required('send_back')).toBe(true);
    expect(required('review')).toBe(false);
    expect(required('cancel')).toBe(false);
    // A blocked reason is shorter than a note on the wire.
    expect(taskPromptCopy('block', task, ANA).maxLength).toBe(1000);
    expect(taskPromptCopy('hand_on', task, ANA).maxLength).toBe(4000);
  });

  it('calls finishing Approve for the reviewer and Mark done for anyone else', () => {
    expect(taskPromptCopy('done', aTask({ reviewer: BO }), BO).title).toBe('Approve');
    expect(taskPromptCopy('done', aTask(), ANA).title).toBe('Mark done');
    expect(taskPromptCopy('done', aTask(), undefined).title).toBe('Mark done');
  });

  it('hands on to a picked member, with the note', () => {
    const task = aTask({ assignee: ANA });
    expect(promptPicksMember('hand_on', task)).toBe(true);
    expect(promptReady('hand_on', task, ANA, { words: 'Half done', member: undefined })).toBe(false);
    expect(promptReady('hand_on', task, ANA, { words: '  ', member: BO })).toBe(false);
    expect(promptReady('hand_on', task, ANA, { words: 'Half done', member: BO })).toBe(true);
    expect(promptChange('hand_on', task, { words: '  Half done; PR is open.  ', member: BO })).toEqual({ assignee: BO, note: 'Half done; PR is open.' });
  });

  it('blocks with the reason, and finishes with what came of it', () => {
    const task = aTask({ assignee: ANA });
    expect(promptReady('block', task, ANA, { words: '' })).toBe(false);
    expect(promptChange('block', task, { words: 'Need the key from Bo' })).toEqual({ status: 'blocked', blocked: 'Need the key from Bo' });
    expect(promptReady('done', task, ANA, { words: '' })).toBe(false);
    expect(promptChange('done', task, { words: 'Shipped in #12' })).toEqual({ status: 'done', result: 'Shipped in #12' });
  });

  it('asks for a reviewer only when the task has none', () => {
    const bare = aTask({ assignee: ANA });
    const reviewed = aTask({ assignee: ANA, reviewer: BO });
    expect(promptPicksMember('review', bare)).toBe(true);
    expect(promptPicksMember('review', reviewed)).toBe(false);
    expect(promptReady('review', bare, ANA, { words: '' })).toBe(false);
    expect(promptReady('review', reviewed, ANA, { words: '' })).toBe(true);
    expect(promptChange('review', bare, { words: '', member: BO })).toEqual({ status: 'in_review', reviewer: BO });
    expect(promptChange('review', reviewed, { words: 'See the PR' })).toEqual({ status: 'in_review', note: 'See the PR' });
  });

  it('sends back with a note, and cancels with or without one', () => {
    const task = aTask({ status: 'in_review', assignee: ANA, reviewer: BO });
    expect(promptReady('send_back', task, BO, { words: '' })).toBe(false);
    expect(promptChange('send_back', task, { words: 'Tests are missing' })).toEqual({ status: 'in_progress', note: 'Tests are missing' });
    expect(promptReady('cancel', task, BO, { words: '' })).toBe(true);
    expect(promptChange('cancel', task, { words: '' })).toEqual({ status: 'cancelled' });
    expect(promptChange('cancel', task, { words: 'Not needed' })).toEqual({ status: 'cancelled', note: 'Not needed' });
  });

  it('moves to a status at once, or through the sheet that status needs', () => {
    const task = aTask({ status: 'blocked', blocked: 'Need the key', assignee: ANA });
    expect(moveTo(task, 'blocked', ANA)).toBeNull();
    expect(moveTo(task, 'in_progress', ANA)).toEqual({ change: { status: 'in_progress' } });
    expect(moveTo(task, 'open', ANA)).toEqual({ change: { status: 'open' } });
    expect(moveTo(task, 'in_review', ANA)).toEqual({ prompt: 'review' });
    expect(moveTo(task, 'done', ANA)).toEqual({ prompt: 'done' });
    expect(moveTo(task, 'cancelled', ANA)).toEqual({ prompt: 'cancel' });
    expect(moveTo(aTask(), 'blocked', ANA)).toEqual({ prompt: 'block' });
    // Out of review by the reviewer is sending it back, which carries a note; by anyone else it is a plain move.
    const inReview = aTask({ status: 'in_review', assignee: ANA, reviewer: BO });
    expect(moveTo(inReview, 'in_progress', BO)).toEqual({ prompt: 'send_back' });
    expect(moveTo(inReview, 'in_progress', ANA)).toEqual({ change: { status: 'in_progress' } });
  });

  it('takes an output only when it is a link', () => {
    expect(outputOf({ title: ' The PR ', url: ' https://github.com/acme/app/pull/12 ' })).toEqual({ title: 'The PR', url: 'https://github.com/acme/app/pull/12' });
    // A link with no title is titled by itself.
    expect(outputOf({ title: '', url: 'http://example.com/a' })).toEqual({ title: 'http://example.com/a', url: 'http://example.com/a' });
    expect(outputOf({ title: 'Notes', url: 'example.com/a' })).toBeNull();
    expect(outputOf({ title: 'Notes', url: 'ftp://example.com/a' })).toBeNull();
    expect(outputOf({ title: 'Notes', url: '' })).toBeNull();
  });
});

describe('reading and writing through Harbor', () => {
  function fakeClient(over: Record<string, unknown> = {}) {
    return {
      listTasks: vi.fn(),
      getTask: vi.fn(),
      createTask: vi.fn(),
      updateTask: vi.fn(),
      takeTask: vi.fn(),
      myTasks: vi.fn(),
      allTasks: vi.fn(),
      ...over,
    } as unknown as Parameters<typeof loadSpaceTasks>[0] & Record<string, ReturnType<typeof vi.fn>>;
  }

  it('reads a space’s tasks into the store, with what the reader may know of the tasks they name', async () => {
    const parent = aTask({ spaceId: OTHER, title: 'Launch' });
    const task = aTask({ parent: refOf(parent) });
    const client = fakeClient({ listTasks: vi.fn().mockResolvedValue({ tasks: [task], refs: [{ ...refOf(parent), title: 'Launch', status: 'open' }] }) });
    await loadSpaceTasks(client, ORG, SPACE);
    expect(client.listTasks).toHaveBeenCalledWith(SPACE);
    expect(spaceTasks(ORG, SPACE)).toEqual([task]);
    expect(taskRefs(ORG).find((r) => r.taskId === parent.id)?.title).toBe('Launch');
  });

  it('reads a space’s tasks once for the cards in its stream, and again after a read that failed', async () => {
    const task = aTask();
    const client = fakeClient({ listTasks: vi.fn().mockResolvedValue({ tasks: [task], refs: [] }) });
    const first = readForCards(client, ORG, SPACE);
    expect(readForCards(client, ORG, SPACE)).toBe(first);
    await first;
    await readForCards(client, ORG, SPACE);
    expect(client.listTasks).toHaveBeenCalledTimes(1);
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);

    const failing = fakeClient({ listTasks: vi.fn().mockRejectedValueOnce(new Error('Network request failed')).mockResolvedValueOnce({ tasks: [], refs: [] }) });
    // A card never throws for it: the line about what it waits on just stays unsaid.
    await expect(readForCards(failing, ORG, OTHER)).resolves.toBeUndefined();
    await readForCards(failing, ORG, OTHER);
    expect(failing.listTasks).toHaveBeenCalledTimes(2);
  });

  it('reads one task and answers the tasks that are part of it', async () => {
    const task = aTask();
    const part: TaskRefInfo = { spaceId: SPACE, taskId: '01HTASKPART000000000000000', title: 'A part', status: 'open' };
    const client = fakeClient({ getTask: vi.fn().mockResolvedValue({ task, refs: [], children: [part] }) });
    const read = await loadTask(client, ORG, SPACE, task.id);
    expect(read.children).toEqual([part]);
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);
  });

  it('has a new task in the store before its event arrives', async () => {
    const task = aTask({ title: 'Write the brief', assignee: BO });
    const client = fakeClient({ createTask: vi.fn().mockResolvedValue({ task, invocations: [] }) });
    const written = await createTask(client, ORG, SPACE, { title: 'Write the brief', assignee: BO });
    expect(client.createTask).toHaveBeenCalledWith(SPACE, { title: 'Write the brief', assignee: BO });
    expect(written.task).toEqual(task);
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);
  });

  it('folds a change in, and throws a refusal as Harbor worded it, leaving the task as it was', async () => {
    const task = aTask({ status: 'in_progress', assignee: ANA, reviewer: BO });
    noteTasks(ORG, [task]);
    const refusing = fakeClient({ updateTask: vi.fn().mockRejectedValue(new Error('this task has a reviewer: only they can mark it done')) });
    await expect(changeTask(refusing, ORG, task, { status: 'done', result: 'Shipped' })).rejects.toThrow('this task has a reviewer: only they can mark it done');
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);

    const moved: Task = { ...task, status: 'in_review', updatedAt: '2026-12-01T12:00:00.000Z' };
    const accepting = fakeClient({ updateTask: vi.fn().mockResolvedValue({ task: moved, invocations: [] }) });
    await expect(changeTask(accepting, ORG, task, { status: 'in_review' })).resolves.toEqual(moved);
    expect(accepting.updateTask).toHaveBeenCalledWith(SPACE, task.id, { status: 'in_review' });
    expect(knownTask(ORG, SPACE, task.id)).toEqual(moved);
  });

  it('answers a take that lost the race as an outcome, with who has the task', async () => {
    const task = aTask();
    noteTasks(ORG, [task]);
    const theirs: Task = { ...task, assignee: BO, status: 'in_progress', updatedAt: '2026-12-01T12:00:00.000Z' };
    const client = fakeClient({ takeTask: vi.fn().mockResolvedValue({ task: theirs, taken: false, invocations: [] }) });
    await expect(takeTask(client, ORG, task)).resolves.toEqual({ task: theirs, taken: false });
    expect(knownTask(ORG, SPACE, task.id)?.assignee).toBe(BO);
  });

  it('asks for your tasks once at a time, folds them in, and throws a failure for the screen to say', async () => {
    const task = aTask({ assignee: ANA, status: 'in_progress' });
    let answer!: (value: { tasks: Task[]; refs: TaskRefInfo[] }) => void;
    const client = fakeClient({ myTasks: vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve; })) });
    const first = refreshMyTasks(client, ORG);
    const second = refreshMyTasks(client, ORG);
    expect(second).toBe(first);
    answer({ tasks: [task], refs: [] });
    await first;
    expect(client.myTasks).toHaveBeenCalledTimes(1);
    // A task opened from the list is drawn before its space has been asked.
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);

    const failing = fakeClient({ myTasks: vi.fn().mockRejectedValue(new Error('Network request failed')) });
    await expect(refreshMyTasks(failing, ORG)).rejects.toThrow('Network request failed');
    // And the next ask is a new request, not the failed one.
    await expect(refreshMyTasks(failing, ORG)).rejects.toThrow('Network request failed');
    expect(failing.myTasks).toHaveBeenCalledTimes(2);
  });
});

// Activity's Tasks across spaces (2026-12-22, #1786; the desktop's #1783).
describe('everyone’s tasks', () => {
  function allClient(allTasks: ReturnType<typeof vi.fn>) {
    return { listTasks: vi.fn(), getTask: vi.fn(), createTask: vi.fn(), updateTask: vi.fn(), takeTask: vi.fn(), myTasks: vi.fn(), allTasks } as unknown as Parameters<typeof refreshAllTasks>[0];
  }

  it('asks for the finished ones since the start of the day FINISHED_DAYS ago', () => {
    process.env.TZ = 'UTC';
    expect(FINISHED_DAYS).toBe(30);
    expect(finishedSince(new Date('2026-12-22T15:30:00.000Z'))).toBe('2026-11-22T00:00:00.000Z');
  });

  it('reads everyone’s list into its own slot and the store, one request at a time', async () => {
    const task = aTask({ assignee: BO });
    let answer!: (read: unknown) => void;
    const allTasks = vi.fn().mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const client = allClient(allTasks);
    const first = refreshAllTasks(client, ORG, new Date('2026-12-22T12:00:00.000Z'));
    expect(refreshAllTasks(client, ORG)).toBe(first);
    expect(allTasks).toHaveBeenCalledWith({ finishedSince: finishedSince(new Date('2026-12-22T12:00:00.000Z')) });
    answer({ tasks: [task], refs: [] });
    await first;
    const lists = new Map([[`all:${ORG}`, { tasks: [task], loaded: true }]]);
    expect(taskList(lists, 'all', ORG)).toEqual({ tasks: [task], loaded: true });
    // Mine is its own list, not read yet.
    expect(taskList(lists, 'mine', ORG)).toEqual({ tasks: [], loaded: false });
    expect(knownTask(ORG, SPACE, task.id)).toEqual(task);

    const failing = allClient(vi.fn().mockRejectedValue(new Error('Not found')));
    await expect(refreshAllTasks(failing, 'older.org')).rejects.toThrow('Not found');
  });

  it('folds yours into everyone’s, which Harbor caps, without listing one twice', () => {
    const shared = aTask();
    const onlyMine = aTask();
    const other = aTask();
    expect(listedTasks([shared, other], [shared, onlyMine]).map((t) => t.id)).toEqual([shared.id, other.id, onlyMine.id]);
  });

  it('draws each task as the store has it now', () => {
    const listed = aTask();
    const taken: Task = { ...listed, assignee: ANA, status: 'in_progress', updatedAt: '2026-12-02T10:00:00.000Z' };
    noteTasks(ORG, [taken]);
    const other = aTask({ spaceId: OTHER });
    expect(latestTasks(ORG, [listed, other])).toEqual([taken, other]);
  });

  it('counts as mine what is mine to do or to review', () => {
    expect(isMine(aTask({ assignee: ANA }), ANA)).toBe(true);
    expect(isMine(aTask({ assignee: BO, reviewer: ANA }), ANA)).toBe(true);
    expect(isMine(aTask({ assignee: BO, reviewer: CY }), ANA)).toBe(false);
    expect(isMine(aTask(), ANA)).toBe(false);
  });
});
