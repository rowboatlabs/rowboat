import { mentionToken, mentionsAsText, type Task, type TaskStatus } from '@rowboat/spaces-protocol';

// What Harbor writes about a task (2026-12-01, "pods, org charts and tasks"
// in rowboat): the card's text, which agents read and clients that cannot
// show the card render, and the line that tells a task's thread it changed
// hands or moved on. A member Harbor is telling is written as a mention
// token, which notifies a person and invokes an agent; everyone else is a
// plain name, so the member who acted is never told of their own act. The
// title and the member's own words are flattened: a token someone typed into
// them would otherwise tell a member the change does not concern.

const plain = (text: string): string => mentionsAsText(text, new Map());

function name(id: string, told: readonly string[], nameOf: ReadonlyMap<string, string>): string {
  return told.includes(id) ? mentionToken({ kind: 'member', id, label: nameOf.get(id) ?? id }) : `@${nameOf.get(id) ?? id}`;
}

const title = (task: Task): string => `**${plain(task.title).replace(/\s+/g, ' ').trim()}**`;

/** The card: the task, who has it, who reviews it, and when it is wanted. */
export function taskCardBody(task: Task, told: readonly string[], nameOf: ReadonlyMap<string, string>): string {
  const who = [
    ...(task.assignee ? [`For ${name(task.assignee, told, nameOf)}`] : []),
    ...(task.reviewer ? [`review by ${name(task.reviewer, told, nameOf)}`] : []),
    ...(task.due ? [`due ${task.due}`] : []),
  ];
  // Whoever else is told is named after (2026-12-02): an autonomous space's DRI, given a task for no one.
  const others = told.filter((id) => id !== task.assignee && id !== task.reviewer).map((id) => name(id, told, nameOf));
  const parts = [`📋 ${title(task)}`];
  if (who.length > 0 || others.length > 0) parts.push([...who, ...others].join(' · '));
  if (task.description) parts.push(plain(task.description));
  return parts.join('\n\n');
}

/** What changed, for the line below: a new assignee (null = no one), a new status, or neither. */
export interface TaskChange {
  assignee?: string | null;
  status?: { from: TaskStatus; to: TaskStatus };
  /** The member took it themselves (takeTask). */
  taken?: boolean;
}

function moved(task: Task, { from, to }: { from: TaskStatus; to: TaskStatus }): string {
  switch (to) {
    case 'open':
      return 'reopened';
    case 'in_progress':
      return from === 'in_review' ? 'sent back' : 'in progress';
    case 'blocked':
      return `blocked: ${plain(task.blocked ?? '')}`;
    case 'in_review':
      return 'ready for review';
    case 'done':
      return 'done';
    case 'cancelled':
      return 'cancelled';
  }
}

/**
 * One line in the task's thread: what changed, the members it concerns, then
 * what came of the task when it is done, and the member's note. Every member
 * in `told` is named exactly once.
 */
export function taskChangeBody(task: Task, change: TaskChange, told: readonly string[], nameOf: ReadonlyMap<string, string>, note?: string): string {
  const named = new Set<string>();
  const what: string[] = [];
  if (change.assignee !== undefined) {
    if (change.assignee === null) what.push('no longer assigned');
    else {
      what.push(`${change.taken ? 'taken by' : 'handed to'} ${name(change.assignee, told, nameOf)}`);
      named.add(change.assignee);
    }
  }
  if (change.status) what.push(moved(task, change.status));
  const rest = told.filter((id) => !named.has(id)).map((id) => name(id, told, nameOf));
  const line = [`📋 ${title(task)}${what.length > 0 ? ` ${what.join(', ')}` : ''}`, ...(rest.length > 0 ? [rest.join(' ')] : [])].join(' · ');
  const parts = [line];
  if (change.status?.to === 'done' && task.result) parts.push(plain(task.result));
  if (note) parts.push(plain(note));
  return parts.join('\n\n');
}
