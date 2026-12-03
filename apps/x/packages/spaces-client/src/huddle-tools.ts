import { HUDDLE_TITLE_PREFIX, huddleTaskStatuses, parseHuddleTasks, withHuddleMore } from '@x/shared/dist/huddle-tasks.js';
import { quoteIsTheirs, sameTask, type HuddleLine, type HuddleLiveTask, type HuddleToolEvent, type HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import { z } from 'zod';
import type { SpacesClient } from './client.js';

// The talker's tools (2026-11-30, docs/huddles.md): looking things up in the
// Space, the task list, and asking the agent. They read, or change only the
// call's own list; nothing here posts, or starts work. A lookup that fails or
// is slow says so in words, so the call goes on. Shared with the browser (2026-12-01).

const LOOKUP_MS = 6_000;
const MAX_RESULT_CHARS = 4_000;
const MAX_TASKS = 30;

/** A tool as the AI SDK takes it; the SDK itself stays with whoever calls the model. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's input is its own schema's
export type HuddleTool = { description: string; inputSchema: z.ZodType; execute: (input: any) => Promise<string> };
type HuddleToolSet = Record<string, HuddleTool>;
const tool = <S extends z.ZodType>(def: { description: string; inputSchema: S; execute: (input: z.infer<S>) => Promise<string> }): HuddleTool => def;

type Client = Pick<SpacesClient, 'search' | 'listThread' | 'listInvocations' | 'listStream' | 'listMembers'>;
type HuddleEventInput = HuddleToolEvent extends infer E ? E extends { id: string } ? Omit<E, 'id'> : never : never;

export interface HuddleToolDeps {
    input: HuddleTurnRequest;
    lines: readonly HuddleLine[];
    /** The org's client; absent, there are no lookups. */
    client?: Client | undefined;
    emit: (event: HuddleEventInput) => void;
    signal?: AbortSignal;
    now?: () => number;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

async function inTime<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), LOOKUP_MS); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** A lookup's answer in words, whatever happens. */
async function lookup(work: () => Promise<string>): Promise<string> {
    try {
        return clip(await inTime(work()), MAX_RESULT_CHARS);
    } catch (err) {
        return `Couldn't look that up: ${err instanceof Error ? err.message : 'it failed'}. Say so; don't guess.`;
    }
}

const ago = (iso: string, now: number) => {
    const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
    return mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
};

export function huddleTools({ input, lines, client, emit, now = Date.now }: HuddleToolDeps): HuddleToolSet {
    const tasks = new Map<string, HuddleLiveTask>((input.tasks ?? []).map((t) => [t.id, t]));
    const yours = lines.filter((l) => l.who === 'you').map((l) => l.text);
    const agents = lines.filter((l) => l.who !== 'you').map((l) => l.text);
    let asked = 0;

    const list: HuddleToolSet = {
        add_task: tool({
            description: 'Put a piece of work on the task list, when the person asks for it or agrees to it in this call. Not for what they only mention, what you recall, or what is done.',
            inputSchema: z.object({
                kind: z.enum(['pr', 'issue']).describe('pr: change the code. issue: file it to track'),
                title: z.string().min(1).describe('Short and specific, like a PR or issue title'),
                detail: z.string().optional().describe('What to do, in a sentence or two, from what was said'),
                quote: z.string().describe("The person's own words asking for it or agreeing to it, copied exactly"),
            }),
            execute: async ({ kind, title, detail, quote }) => {
                const twin = [...tasks.values()].find((t) => sameTask(t.title, title));
                if (twin) return `Already on the list as ${twin.id}. Use edit_task to change it.`;
                if (tasks.size >= MAX_TASKS) return 'The list is full. Say so.';
                if (!quoteIsTheirs(quote, yours, agents)) return "Not added: the quote has to be the person's own words from this call asking for it. If they haven't asked, ask them.";
                // Off the list is off it until they ask again, in words said since (2026-11-30).
                const off = (input.dropped ?? []).find((d) => sameTask(d.title, title));
                const since = off ? input.lines.filter((l) => l.who === 'you').slice(off.said).map((l) => l.text) : [];
                if (off && !quoteIsTheirs(quote, since, agents)) return 'Not added: they took this off the list. Only if they ask for it again.';
                let n = 1;
                for (const id of tasks.keys()) n = Math.max(n, Number(/^t(\d+)$/.exec(id)?.[1] ?? 0) + 1);
                const task: HuddleLiveTask = { id: `t${n}`, kind, title: title.trim(), detail: detail?.trim() ?? '', quote: quote.trim(), asked: true };
                tasks.set(task.id, task);
                emit({ type: 'task_added', task });
                return `Added as ${task.id}. They see it on screen; confirm in a few words.`;
            },
        }),
        edit_task: tool({
            description: 'Change a task on the list, by its id, when the person corrects or narrows it.',
            inputSchema: z.object({ id: z.string(), kind: z.enum(['pr', 'issue']).optional(), title: z.string().min(1).optional(), detail: z.string().optional() }),
            execute: async ({ id, ...patch }) => {
                const task = tasks.get(id);
                if (!task) return `There is no task ${id}. On the list: ${[...tasks.keys()].join(', ') || 'nothing'}.`;
                const changes = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) as typeof patch;
                tasks.set(id, { ...task, ...changes });
                emit({ type: 'task_edited', taskId: id, patch: changes });
                return 'Changed.';
            },
        }),
        remove_task: tool({
            description: 'Take a task off the list, by its id, when the person says to drop it, or that it is already done or resolved.',
            inputSchema: z.object({ id: z.string() }),
            execute: async ({ id }) => {
                if (!tasks.delete(id)) return `There is no task ${id}. On the list: ${[...tasks.keys()].join(', ') || 'nothing'}.`;
                emit({ type: 'task_removed', taskId: id });
                return 'Removed.';
            },
        }),
        ask_agent: tool({
            description: 'Ask the full agent about the code, the repo, a PR or an issue, or to look something up in an app it can reach ("What you can reach" in the briefing), like email or a calendar. It is checked in the background, read-only, and the answer comes later as a message starting "Answer from checking:". Never ask for changes, or for an app the briefing says it doesn\'t have.',
            inputSchema: z.object({ question: z.string().min(1).describe('Specific and self-contained') }),
            execute: async ({ question }) => {
                if (asked++ >= 2) return 'Enough questions for one turn.';
                emit({ type: 'asked', question: question.trim() });
                return "Being checked. If you haven't yet, say in a few words what you're checking; don't guess the answer.";
            },
        }),
        cancel_question: tool({
            description: 'Stop a question that is out, by its id, when the person no longer wants it.',
            inputSchema: z.object({ id: z.string() }),
            execute: async ({ id }) => {
                if (!(input.checks ?? []).some((c) => c.id === id)) return `No question ${id} is out.`;
                emit({ type: 'cancelled', questionId: id });
                return 'Stopped.';
            },
        }),
    };
    const where = input.where;
    if (!client || !where) return list;

    let names: Promise<Map<string, string>> | undefined;
    const nameOf = async (id: string) => {
        names ??= client.listMembers(where.spaceId).then((ms) => new Map(ms.map((m) => [m.id, m.displayName])), () => new Map<string, string>());
        return id === where.agentId ? 'You' : (await names).get(id) ?? 'Someone';
    };

    return {
        ...list,
        search_space: tool({
            description: 'Search the messages in this Space. Fast. Use it for what people said, decided or reported.',
            inputSchema: z.object({ query: z.string().min(1).describe('A few words; every word must match') }),
            execute: ({ query }) => {
                emit({ type: 'lookup', label: `Searched the space for “${clip(query, 60)}”` });
                return lookup(async () => {
                    const found = await client.search(where.spaceId, { q: query, kinds: ['messages'], limit: 8 });
                    if (found.messages.length === 0) return 'Nothing found. Try fewer or other words once, or say you found nothing.';
                    const rows = await Promise.all(found.messages.map(async (m) =>
                        `- thread ${m.threadRootId}, ${ago(m.postedAt, now())}, ${await nameOf(m.author.memberId)}: ${clip(m.snippet.replace(/\s+/g, ' '), 300)}`));
                    return rows.join('\n');
                });
            },
        }),
        read_thread: tool({
            description: 'Read a thread in this Space, by a thread id from search_space or agent_status.',
            inputSchema: z.object({ thread_id: z.string().min(1) }),
            execute: ({ thread_id }) => {
                emit({ type: 'lookup', label: 'Read a thread' });
                return lookup(async () => {
                    const page = await client.listThread(where.spaceId, thread_id, { limit: 30 });
                    const rows = await Promise.all([page.root, ...page.messages].filter((m) => m.body).map(async (m) =>
                        `- ${ago(m.postedAt, now())}, ${await nameOf(m.author.memberId)}: ${clip(m.body.replace(/\s+/g, ' '), 500)}`));
                    // The newest replies matter most when it is long.
                    let text = rows.join('\n');
                    while (text.length > MAX_RESULT_CHARS && rows.length > 2) { rows.splice(1, 1); text = rows.join('\n'); }
                    return text || 'The thread is empty.';
                });
            },
        }),
        agent_status: tool({
            description: 'What you (the coding agent) are working on in this Space right now, and what you finished or failed lately.',
            inputSchema: z.object({}),
            execute: () => {
                emit({ type: 'lookup', label: 'Checked what it’s working on' });
                return lookup(async () => {
                    const mine = (await client.listInvocations(where.spaceId)).filter((i) => i.agentId === where.agentId);
                    const open = mine.filter((i) => ['queued', 'pending', 'working', 'waiting'].includes(i.state));
                    const recent = mine.filter((i) => !open.includes(i)).slice(0, 5);
                    if (open.length === 0 && recent.length === 0) return 'Nothing running, and nothing lately in this Space.';
                    const row = (i: (typeof mine)[number]) =>
                        `- ${i.state}${i.activity ? ` (${i.activity})` : ''}, ${ago(i.updatedAt, now())}, thread ${i.conversation.threadRootId}: ${clip(i.trigger.body.replace(/\s+/g, ' '), 160)}${i.error ? ` — error: ${clip(i.error, 120)}` : ''}`;
                    return [`Running now: ${open.length === 0 ? 'nothing' : ''}`, ...open.map(row), ...(recent.length > 0 ? ['Lately:', ...recent.map(row)] : [])].join('\n');
                });
            },
        }),
        last_huddle: tool({
            description: 'The last huddle with you in this Space: its summary, the tasks approved then, and which of them you have since reported done. Use it when asked what came of last time.',
            inputSchema: z.object({}),
            execute: () => {
                emit({ type: 'lookup', label: 'Looked up the last huddle' });
                return lookup(async () => {
                    const page = await client.listStream(where.spaceId, { limit: 100 });
                    const root = [...page.messages].sort((a, b) => b.offset - a.offset).find((m) => m.session?.title.startsWith(`${HUDDLE_TITLE_PREFIX}${input.agentName.trim()} `));
                    if (!root) return 'No earlier huddle in the last 100 messages of this Space.';
                    const thread = await client.listThread(where.spaceId, root.id, { limit: 50 });
                    const out = [`${ago(root.postedAt, now())}. Summary then (history, not what is true now):`, root.body.trim()];
                    for (const m of thread.messages) {
                        const list = parseHuddleTasks(m.body);
                        if (!list) continue;
                        out.push('Tasks approved then:');
                        for (const t of huddleTaskStatuses(withHuddleMore(list, thread.messages, m.offset), list.agentId, thread.messages, m.offset)) {
                            out.push(`- ${t.title}: ${t.done ? 'reported done' : 'not reported done'}`);
                        }
                    }
                    if (out.length === 2) out.push('No tasks were approved.');
                    return out.join('\n');
                });
            },
        }),
    };
}

/** The task list and the questions out, as the talker is told them each turn; empty when there are none. */
export function callState(input: Pick<HuddleTurnRequest, 'tasks' | 'checks' | 'dropped' | 'stopped'>): string {
    const parts: string[] = [];
    if (input.tasks && input.tasks.length > 0) parts.push(`Task list now: ${input.tasks.map((t) => `${t.id} (${t.kind === 'pr' ? 'PR' : 'issue'}) ${t.title}`).join('; ')}.`);
    if (input.checks && input.checks.length > 0) parts.push(`Questions out with the agent: ${input.checks.map((c) => `${c.id} "${clip(c.question, 120)}" (${c.seconds}s${c.doing ? `, now: ${clip(c.doing, 80)}` : ''})`).join('; ')}. Don't ask these again.`);
    if (input.dropped && input.dropped.length > 0) parts.push(`Taken off the list: ${input.dropped.map((d) => d.title).join('; ')}. Don't add these back unless they ask again.`);
    if (input.stopped && input.stopped.length > 0) parts.push(`Questions they stopped: ${input.stopped.map((q) => `"${clip(q, 120)}"`).join('; ')}. Don't ask these again unless they bring them up.`);
    return parts.join(' ');
}
