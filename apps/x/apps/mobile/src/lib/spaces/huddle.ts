import type { Invocation, Message, UnreadSnapshot } from '@rowboat/spaces-protocol';
import { huddleTasks } from '@x/shared';
import { isHuddleReadyReply, isHuddleWarm, isHuddleWarmReply } from '@x/spaces-client/dist/huddle-ask.js';

// A huddle's messages as cards on the phone (2026-12-10, desktop #1455's
// phone follow-up; what a huddle is: docs/huddles.md). The messages stay
// text, so agents and older apps read them as before; the app reads them back
// into their parts. Anything that isn't exactly what was posted (it was
// edited) reads as null and stays text, so a card never leaves out what
// someone wrote. The rules are the desktop's (renderer lib/huddle-message.ts
// and lib/huddle-progress.ts); the task list's are shared (@x/shared
// huddle-tasks.ts).

export type HuddleTaskStatus = huddleTasks.HuddleTaskStatus;

/** The summary's headings, and what the card calls them: the same ones the huddle posts with (shared since 2026-12-12). */
const RECAP_HEADINGS = huddleTasks.HUDDLE_RECAP_HEADINGS;

export type HuddleRecap = { agentName: string; sections: { label: string; lines: string[] }[] };

/** A huddle's thread is a Session titled "Huddle with <agent>". */
export function isHuddleSession(session: Message['session']): boolean {
  return !!session?.title.startsWith(huddleTasks.HUDDLE_TITLE_PREFIX);
}

/** The summary that starts a huddle's thread, or null for any other message. */
export function parseHuddleRecap(message: Pick<Message, 'body' | 'session' | 'editedAt'>): HuddleRecap | null {
  if (message.editedAt || !isHuddleSession(message.session)) return null;
  const [head, ...parts] = message.body.trim().split(/\n{2,}/);
  const agentName = /^\*\*Huddle with (.+)\*\*$/.exec(head ?? '')?.[1];
  if (!agentName) return null;
  const sections: HuddleRecap['sections'] = [];
  for (const part of parts) {
    const [title, ...items] = part.split('\n');
    const label = RECAP_HEADINGS.find((h) => title === `**${h.heading}**`)?.label;
    if (!label || items.length === 0 || !items.every((l) => l.startsWith('- '))) return null;
    sections.push({ label, lines: items.map((l) => l.slice(2)) });
  }
  return { agentName, sections };
}

// The message that wakes the agent when a huddle starts, and its "Ready."
// (2026-12-22, desktop #1724 and #1806 on the phone, issue #1807): nobody has
// to read either, so the wake-up shows as "Huddle started", the "Ready." is
// left out, gets no banner, and is marked read as it lands. The words are
// spaces-client's (huddle-ask.ts), which posts them; the rules are the
// renderer's (lib/huddle-message.ts, lib/huddle-ready.ts).
export { isHuddleWarm, isHuddleWarmReply };

type Said = Pick<Message, 'body' | 'author' | 'reactions'>;

/** An agent's "Ready." to the message that woke it. One someone reacted to stays. */
export function isHuddleReady(root: Said | null | undefined, reply: Said): boolean {
  return !!root && isHuddleWarm(root.body) && reply.author.memberId !== root.author.memberId && !reply.reactions?.length && isHuddleWarmReply(reply.body);
}

/** A huddle nobody asked the agent anything in: its thread holds the agent's "Ready." and nothing else, so there is nothing to open. */
export function isHuddleQuiet(root: Pick<Message, 'body' | 'author' | 'replyCount' | 'replyAuthors'>): boolean {
  return root.replyCount === 1 && isHuddleWarm(root.body) && !root.replyAuthors?.includes(root.author.memberId);
}

type ThreadReader = { listThread(spaceId: string, rootMessageId: string, opts?: { limit?: number }): Promise<{ root: Pick<Message, 'body'> }> };

// A thread's first message, read once per thread for however many relays of its reply ask.
const roots = new Map<string, Promise<string>>();

/**
 * Whether a reply is an agent's "Ready." to a huddle starting. A "Ready." to anything else is news, so the
 * thread's first message decides; one that can't be read counts as news (spaces-client's isHuddleReadyReply).
 */
export function isReadyToHuddle(client: ThreadReader, org: string, spaceId: string, threadRootId: string, body: string): Promise<boolean> {
  return isHuddleReadyReply(body, () => {
    const key = `${org}/${spaceId}/${threadRootId}`;
    let root = roots.get(key);
    if (!root) {
      root = client.listThread(spaceId, threadRootId, { limit: 1 }).then((page) => page.root.body);
      roots.set(key, root);
      root.catch(() => roots.delete(key));
    }
    return root;
  });
}

/**
 * The quiet huddles' threads the org still counts unread, with the mark that clears each: a "Ready." counted
 * before the phone read it as it landed (the app was closed, or older), which has nothing to open.
 */
export function stuckHuddleThreads(roots: readonly Message[], unread: UnreadSnapshot | null, spaceId: string): { threadRootId: string; offset: number }[] {
  const threads = unread?.spaces.find((u) => u.spaceId === spaceId)?.threads ?? [];
  return threads
    .filter((t) => roots.some((m) => m.id === t.rootMessageId && !m.threadRoot && isHuddleQuiet(m)))
    .map((t) => ({ threadRootId: t.rootMessageId, offset: t.lastReplyOffset }));
}

/** Tests only. */
export function resetHuddleRoots(): void {
  roots.clear();
}

/** The tasks message's list with each task's status, read from the thread, or null for any other message. */
export function huddleTasksOf(message: Message, replies: readonly Message[]): { agentId: string; tasks: HuddleTaskStatus[] } | null {
  if (message.editedAt || message.deletedAt) return null;
  const parsed = huddleTasks.parseHuddleTasks(message.body);
  if (!parsed) return null;
  const list = huddleTasks.withHuddleMore(parsed, replies as never, message.offset);
  return { agentId: parsed.agentId, tasks: huddleTasks.huddleTaskStatuses(list, parsed.agentId, replies as never, message.offset) };
}

/** An agent's reply that only says tasks are done: one quiet line in the thread. */
export function huddleDoneOnly(message: Message, tasks: readonly HuddleTaskStatus[]): number[] | null {
  if (message.editedAt || !message.body) return null;
  const { done, only } = huddleTasks.huddleDoneIn(message.body, tasks);
  return only ? done.map((d) => d.task.n) : null;
}

export type HuddleProgress =
  | { kind: 'working'; current: number | null; activity?: string }
  | { kind: 'needs'; activity?: string }
  | { kind: 'queued' }
  | { kind: 'failed'; error?: string }
  | { kind: 'done' }
  | { kind: 'ended'; stopped: boolean };

const ENDED: readonly Invocation['state'][] = ['done', 'failed', 'cancelled', 'refused'];

/** Where the tasks are up to, from the agent's runs in the thread and what it has said is done. */
export function huddleProgress({ agentId, message, tasks, invocations }: {
  agentId: string;
  message: Message;
  tasks: readonly HuddleTaskStatus[];
  invocations: readonly Invocation[];
}): HuddleProgress {
  const left = tasks.filter((t) => !t.done);
  const root = message.threadRoot ?? message.id;
  const runs = invocations
    .filter((i) => i.agentId === agentId && i.conversation.threadRootId === root && !i.steers)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const forTasks = (i: Invocation) =>
    i.trigger.messageId === message.id || (i.trigger.body ?? '').includes(huddleTasks.HUDDLE_CARRY_ON) || (i.trigger.body ?? '').includes(huddleTasks.HUDDLE_MORE_MARKER);
  const run = runs.find((i) => forTasks(i) && !ENDED.includes(i.state)) ?? runs.find((i) => !ENDED.includes(i.state)) ?? runs.find(forTasks);
  const live = !!run && !ENDED.includes(run.state);
  if (live && run.state === 'waiting') return { kind: 'needs', ...(run.activity ? { activity: run.activity } : {}) };
  if (left.length === 0 && tasks.length > 0) return { kind: 'done' };
  if (live && run.state === 'working') return { kind: 'working', current: forTasks(run) ? left[0]?.n ?? null : null, ...(run.activity ? { activity: run.activity } : {}) };
  if (live) return { kind: 'queued' };
  if (run?.state === 'failed' || run?.state === 'refused') {
    const error = run.error ?? run.refusal?.message;
    return { kind: 'failed', ...(error ? { error } : {}) };
  }
  return { kind: 'ended', stopped: run?.state === 'cancelled' };
}

/** The agent's activity as words, without commands or folders ("is running `npm test`" reads "Running a command"). */
export function activityWords(activity: string | undefined): string {
  let said = (activity ?? '').trim().replace(/^is\s+/, '');
  said = said.charAt(0).toUpperCase() + said.slice(1);
  const code = said.indexOf('`');
  if (code >= 0) {
    said = said.slice(0, code).replace(/[\s:·-]+$/, '');
    if (/^running$/i.test(said)) said = 'Running a command';
  }
  return said.replace(/(?:[^\s/]*\/)+([^\s/]+)/g, '$1') || 'Working';
}
