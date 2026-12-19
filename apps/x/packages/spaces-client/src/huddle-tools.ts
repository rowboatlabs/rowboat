import { HUDDLE_TITLE_PREFIX, huddleTaskStatuses, parseHuddleTasks, withHuddleMore } from '@x/shared/dist/huddle-tasks.js';
import { quoteIsTheirs, sameTask, type HuddleLine, type HuddleTeamMember, type HuddleLiveTask, type HuddleToolEvent, type HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import { z } from 'zod';
import { agentOnlyMcpToolNames, mcpTools, readOnlyMcpToolNames, spaceWorkWithheldToolNames, type Message } from '@rowboat/spaces-protocol';
import type { SpacesClient } from './client.js';

// The talker's tools (2026-11-30, docs/huddles.md): looking things up in the
// Space, the task list, and asking the agent. A lookup that fails or is slow
// says so in words, so the call goes on. Shared with the browser (2026-12-01).
// Since 2026-12-10 (Gagan: the huddle gets the space agent's tools, so the two
// are equal) it also has every agent-face tool the space agent has, run as the
// person through Harbor's callTool. One that changes the Space runs only on
// the person's own words from the call, as add_task does.
// Since 2026-12-05 the briefing carries no messages, sessions or last huddle
// (Gagan: start afresh, fetch with tools what it needs, so a call weeks after the
// last one is never stale); recent_messages, list_huddles, space_tasks, calendar,
// list_files, read_file and members are how it reaches them.

const LOOKUP_MS = 6_000;
/** A space tool can reach a connected app (GitHub through Composio), which is slower than Harbor alone. */
const SPACE_TOOL_MS = 15_000;
/** The "via" label on what the huddle writes: the person did it, through the huddle. */
const HUDDLE_AGENT_NAME = 'Huddle';
const MAX_RESULT_CHARS = 4_000;
const MAX_TASKS = 30;

/** A tool as the AI SDK takes it; the SDK itself stays with whoever calls the model. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's input is its own schema's
export type HuddleTool = { description: string; inputSchema: z.ZodType; execute: (input: any) => Promise<string> };
type HuddleToolSet = Record<string, HuddleTool>;
const tool = <S extends z.ZodType>(def: { description: string; inputSchema: S; execute: (input: z.infer<S>) => Promise<string> }): HuddleTool => def;

type Client = Pick<SpacesClient, 'callTool' | 'search' | 'listThread' | 'listInvocations' | 'listStream' | 'listMembers' | 'listTasks' | 'listCalendarEntries' | 'listAssets' | 'readAsset'>;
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

async function inTime<T>(work: Promise<T>, ms = LOOKUP_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('it took too long')), ms); }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** A lookup's answer in words, whatever happens. */
async function lookup(work: () => Promise<string>, ms = LOOKUP_MS): Promise<string> {
    try {
        return clip(await inTime(work(), ms), MAX_RESULT_CHARS);
    } catch (err) {
        return `Couldn't look that up: ${err instanceof Error ? err.message : 'it failed'}. Say so; don't guess.`;
    }
}

/** A message body as one line: mentions as @Name, no newlines. */
const flat = (body: string) => body.replace(/\[@([^\]]+)\]\(#[^)]*\)/g, '@$1').replace(/\s+/g, ' ').trim();
const OPEN_TASKS = ['open', 'in_progress', 'blocked', 'in_review'] as const;
const DAY_MS = 86_400_000;

const ago = (iso: string, now: number) => {
    const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
    return mins < 1 ? 'just now' : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
};

// What asking whether to end sounds like, in the voice's line before their yes.
const ASKED_TO_END = /\b(end|hang|wrap|finish|close|leave|stop|done|bye|call it)\b/i;

/**
 * A yes to ending: the quote is in their latest words, and the voice's line
 * just before those asked about ending. Speech-to-text loses punctuation, so
 * the asking is read from its words, not a question mark.
 */
export function endConfirmed(quote: string, lines: readonly HuddleLine[]): boolean {
    let i = lines.length - 1;
    while (i >= 0 && lines[i]!.who !== 'you') i--;
    if (i < 0 || !quoteIsTheirs(quote, [lines[i]!.text], [])) return false;
    let j = i - 1;
    while (j >= 0 && lines[j]!.who === 'you') j--;
    return j >= 0 && ASKED_TO_END.test(lines[j]!.text);
}

/**
 * The team member a name means (exp/huddle-manager): by id or name, ignoring
 * case and spacing, since the model says names as heard. Null when it is no one,
 * or more than one.
 */
export function teamMember(team: readonly HuddleTeamMember[], said: string): HuddleTeamMember | null {
    const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const want = norm(said);
    if (!want) return null;
    const exact = team.filter((m) => m.id === said || norm(m.name) === want);
    if (exact.length === 1) return exact[0]!;
    const near = team.filter((m) => norm(m.name).includes(want) || want.includes(norm(m.name)));
    return near.length === 1 ? near[0]! : null;
}

const teamNames = (team: readonly HuddleTeamMember[]) => team.map((m) => m.name).join(', ');

// Words someone says before a name to call on it ("hey Atlas", "okay so Atlas"), and the asks that
// move a group huddle to another agent ("let me talk to Atlas", "switch to Atlas", "over to Atlas").
const LEAD_IN = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'so', 'and', 'now', 'alright', 'right', 'yo', 'um', 'uh', 'oh', 'well']);
const MOVE_TO = /\b(?:talk(?:ing)? to|speak(?:ing)? (?:to|with)|switch(?:ing)? to|over to|go(?:ing)? to|turn(?:ing)? to|question for|back to)\s+(.+)$/i;

/**
 * The agent a person calls on by name in a group huddle (2026-12-17, Arjun: a voice way to focus, as
 * well as tapping): at the start of what they say ("Atlas, can you…", "hey Atlas…"), or asked for
 * ("let me talk to Atlas"). Only a whole name, the way it is spelled or said (a name like sparta-cloud
 * heard as "Sparta cloud"), and only one agent; a name said in passing ("Atlas fixed it") doesn't count
 * unless it opens what they say with a pause after it.
 */
export function addressedMember(team: readonly HuddleTeamMember[], said: string): HuddleTeamMember | null {
    const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const isMark = (t: string | undefined) => t !== undefined && /^[,.!?;:—–]$/.test(t);
    // The words that open `text`, if they are exactly one agent's name; `needPause`: and it is said to them, not about them.
    const opening = (text: string, needPause: boolean): HuddleTeamMember | null => {
        const tokens = [...text.matchAll(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[,.!?;:—–]/gu)].map((t) => t[0]);
        let i = 0;
        while (i < tokens.length && (LEAD_IN.has(tokens[i]!.toLowerCase()) || isMark(tokens[i]))) i++;
        const ledIn = i > 0;
        // A name may be heard as more words than it is spelled with ("sparta-cloud", "Sparta cloud").
        for (let n = 1; n <= 3 && i + n <= tokens.length; n++) {
            const words = tokens.slice(i, i + n);
            if (words.some(isMark)) break;
            const hits = team.filter((m) => norm(m.name) === norm(words.join('')));
            if (hits.length !== 1) continue;
            const next = tokens[i + n];
            // "Atlas, …", "Atlas?", "hey Atlas …", or just their name: calling on them. "Atlas fixed it": talking about them.
            if (!needPause || ledIn || next === undefined || isMark(next)) return hits[0]!;
        }
        return null;
    };
    const opened = opening(said, true);
    if (opened) return opened;
    const moved = MOVE_TO.exec(said.trim());
    return moved ? opening(moved[1]!, false) : null;
}

export function huddleTools({ input, lines, client, emit, now = Date.now }: HuddleToolDeps): HuddleToolSet {
    const tasks = new Map<string, HuddleLiveTask>((input.tasks ?? []).map((t) => [t.id, t]));
    const yours = lines.filter((l) => l.who === 'you').map((l) => l.text);
    const agents = lines.filter((l) => l.who !== 'you').map((l) => l.text);
    let asked = 0;
    // A call with the manager (exp/huddle-manager): questions and tasks each name an agent on the team.
    const team = input.team && input.team.length > 0 ? input.team : null;
    // A group huddle: what names no agent is for the one in focus.
    const focus = team?.find((m) => m.id === input.focus) ?? null;
    const who = (said: string | undefined): HuddleTeamMember | string => {
        if (!team) return '';
        if (!said) return focus ?? (team.length === 1 ? team[0]! : `Say which agent: one of ${teamNames(team)}.`);
        return teamMember(team, said) ?? `No agent "${said}" on the team. It is one of: ${teamNames(team)}.`;
    };
    // The model sees `agent` only in a call with the manager; the type has it either way.
    const withAgent = <T extends z.ZodRawShape>(shape: T, describe = `Which agent, by name: one of ${team ? teamNames(team) : ''}`, required = true) => {
        type Typed = z.ZodObject<T & { agent: z.ZodOptional<z.ZodString> }>;
        if (!team) return z.object(shape) as unknown as Typed;
        // In a group huddle it may be left out, for the agent in focus.
        if (focus && required) return z.object({ ...shape, agent: z.string().optional().describe(`${describe}. Leave it out for ${focus.name}, who they are talking to`) }) as unknown as Typed;
        return z.object({ ...shape, agent: required ? z.string().describe(describe) : z.string().optional().describe(describe) }) as unknown as Typed;
    };

    const list: HuddleToolSet = {
        add_task: tool({
            description: 'Put a piece of work on the task list, when the person asks for it or agrees to it in this call. Not for what they only mention, what you recall, or what is done.',
            inputSchema: withAgent({
                kind: z.enum(['pr', 'issue']).describe('pr: change the code. issue: file it to track'),
                title: z.string().min(1).describe('Short and specific, like a PR or issue title'),
                detail: z.string().optional().describe('What to do, in a sentence or two, from what was said'),
                quote: z.string().describe("The person's own words asking for it or agreeing to it, copied exactly"),
            }, `Who does it, by name: one of ${team ? teamNames(team) : ''}. The one whose work it is`),
            execute: async ({ kind, title, detail, quote, agent }) => {
                const doer = who(agent);
                if (typeof doer === 'string' && doer) return `Not added: ${doer}`;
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
                const task: HuddleLiveTask = { id: `t${n}`, kind, title: title.trim(), detail: detail?.trim() ?? '', quote: quote.trim(), asked: true, ...(typeof doer === 'object' ? { agentId: doer.id } : {}) };
                tasks.set(task.id, task);
                emit({ type: 'task_added', task });
                return `Added as ${task.id}${typeof doer === 'object' ? ` for ${doer.name}` : ''}. They see it on screen; confirm in a few words.`;
            },
        }),
        edit_task: tool({
            description: 'Change a task on the list, by its id, when the person corrects or narrows it.',
            inputSchema: withAgent({ id: z.string(), kind: z.enum(['pr', 'issue']).optional(), title: z.string().min(1).optional(), detail: z.string().optional() }, 'Hand it to another agent, by name', false),
            execute: async ({ id, agent, ...rest }) => {
                const task = tasks.get(id);
                if (!task) return `There is no task ${id}. On the list: ${[...tasks.keys()].join(', ') || 'nothing'}.`;
                const doer = agent ? who(agent) : null;
                if (typeof doer === 'string' && doer) return `Not changed: ${doer}`;
                const patch = { ...rest, ...(doer && typeof doer === 'object' ? { agentId: doer.id } : {}) };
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
            description: team
                ? 'Ask one agent on the team, by name, about what it works on: the code, a repo, a PR or an issue, or an app it can reach (the team list in the briefing says what each is for). Pick the one whose work it is. For an app, check list_connections first: one connected to this Space answers in seconds. It is checked in the background, read-only, and the answer comes later as a message starting "Answer from checking:". Never ask for changes.'
                : 'Ask the full agent about the code, the repo, a PR or an issue, or to look something up in an app it can reach ("What you can reach" in the briefing), like email or a calendar. For an app, check list_connections first: one connected to this Space answers in seconds. It is checked in the background, read-only, and the answer comes later as a message starting "Answer from checking:". Never ask for changes, or for an app the briefing says it doesn\'t have.',
            inputSchema: withAgent({ question: z.string().min(1).describe('Specific and self-contained') }, `Who to ask, by name: one of ${team ? teamNames(team) : ''}. The one whose work it is`),
            execute: async ({ question, agent }) => {
                const asking = who(agent);
                if (typeof asking === 'string' && asking) return `Not asked: ${asking}`;
                if (asked++ >= (team ? 3 : 2)) return 'Enough questions for one turn.';
                emit({ type: 'asked', question: question.trim(), ...(typeof asking === 'object' ? { agentId: asking.id } : {}) });
                return "Being checked. If you haven't yet, say in a few words what you're checking; don't guess the answer.";
            },
        }),
        // Ending the call by voice (2026-12-10, the user: "when the user says bye, well end, etc,
        // confirm before ending"). Hanging up loses nothing, since the list is reviewed after, but
        // a call cut off mid-sentence is jarring: so only on a yes to the voice's own question.
        end_call: tool({
            description: 'End the call. Only after you asked whether to end it and the person said yes in their latest words. Not on a bare "bye" or "that\'s it": ask first.',
            inputSchema: z.object({ quote: z.string().describe("The person's own words saying yes to ending the call, copied exactly") }),
            execute: async ({ quote }) => {
                if (!endConfirmed(quote, lines)) return 'Not ended: first ask whether to end the call, and end it only when they say yes.';
                emit({ type: 'end_call' });
                return 'Ending the call. Say a short goodbye, nothing else.';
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
    // The huddles with this agent among the newest 200 roots, newest first; read once a turn.
    let huddled: Promise<Message[]> | undefined;
    const huddles = () => huddled ??= client.listStream(where.spaceId, { limit: 200 }).then((page) =>
        [...page.messages].sort((a, b) => b.offset - a.offset).filter((m) => m.session?.title.startsWith(`${HUDDLE_TITLE_PREFIX}${input.agentName.trim()} `)));

    const own: HuddleToolSet = {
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
            description: team
                ? 'What one agent on the team is working on in this Space right now, and what it finished or failed lately.'
                : 'What you (the coding agent) are working on in this Space right now, and what you finished or failed lately.',
            inputSchema: withAgent({}),
            execute: async ({ agent }) => {
                const of = team ? (agent ? teamMember(team, agent) : focus) : null;
                if (team && !of) return `Say which agent: one of ${teamNames(team)}.`;
                emit({ type: 'lookup', label: of ? `Checked what ${of.name} is working on` : 'Checked what it’s working on' });
                return lookup(async () => {
                    const mine = (await client.listInvocations(where.spaceId)).filter((i) => i.agentId === (of?.id ?? where.agentId));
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
            description: 'A huddle with you in this Space: its summary, the tasks approved then, and which of them you have since reported done. The latest unless given a thread id from list_huddles. Use it when asked what came of last time.',
            inputSchema: z.object({ thread_id: z.string().optional().describe('A huddle from list_huddles; leave out for the latest') }),
            execute: ({ thread_id }) => {
                emit({ type: 'lookup', label: thread_id ? 'Read an earlier huddle' : 'Looked up the last huddle' });
                return lookup(async () => {
                    const latest = thread_id ? undefined : (await huddles()).at(0);
                    const id = thread_id ?? latest?.id;
                    if (!id) return 'No earlier huddle in the last 200 messages of this Space.';
                    const thread = await client.listThread(where.spaceId, id, { limit: 50 });
                    const root = latest ?? thread.root;
                    const out = [`${ago(root.postedAt, now())}. Summary then (history, not what is true now):`, root.body.trim()];
                    for (const m of thread.messages) {
                        const list = parseHuddleTasks(m.body);
                        if (!list) continue;
                        const doer = team?.find((a) => a.id === list.agentId);
                        out.push(team ? `Tasks approved then for ${doer?.name ?? 'an agent no longer on the team'}:` : 'Tasks approved then:');
                        for (const t of huddleTaskStatuses(withHuddleMore(list, thread.messages, m.offset), list.agentId, thread.messages, m.offset)) {
                            out.push(`- ${t.title}: ${t.done ? 'reported done' : 'not reported done'}`);
                        }
                    }
                    if (out.length === 2) out.push('No tasks were approved.');
                    return out.join('\n');
                });
            },
        }),
        list_huddles: tool({
            description: 'The earlier huddles with you in this Space, newest first: when, a thread id for last_huddle, and how each summary starts.',
            inputSchema: z.object({ count: z.number().int().min(1).max(20).optional().describe('How many; 5 if left out') }),
            execute: ({ count = 5 }) => {
                emit({ type: 'lookup', label: 'Listed earlier huddles' });
                return lookup(async () => {
                    const found = (await huddles()).slice(0, count);
                    if (found.length === 0) return 'No earlier huddle in the last 200 messages of this Space.';
                    return found.map((m) => `- thread ${m.id}, ${ago(m.postedAt, now())} (${m.postedAt.slice(0, 10)}): ${clip(flat(m.body), 160)}`).join('\n');
                });
            },
        }),
        recent_messages: tool({
            description: "The newest messages in this Space's stream, oldest first, each with its thread id and how many replies it has. Use it for what has been going on here lately, or since a date (\"since the last huddle\").",
            inputSchema: z.object({
                count: z.number().int().min(1).max(50).optional().describe('How many; 15 if left out'),
                since: z.string().optional().describe('Only messages from this date on, YYYY-MM-DD'),
            }),
            execute: ({ count = 15, since }) => {
                emit({ type: 'lookup', label: since ? `Read messages since ${since}` : 'Read the latest messages' });
                return lookup(async () => {
                    const page = await client.listStream(where.spaceId, { limit: since ? 100 : count });
                    const from = since ? Date.parse(since) : NaN;
                    const live = [...page.messages]
                        .filter((m) => m.body && (Number.isNaN(from) || Date.parse(m.postedAt) >= from))
                        .sort((a, b) => a.offset - b.offset)
                        .slice(-count);
                    if (live.length === 0) return since ? `No messages here since ${since}.` : 'No messages in this Space yet.';
                    const rows = await Promise.all(live.map(async (m) =>
                        `- thread ${m.id}, ${ago(m.postedAt, now())}, ${await nameOf(m.author.memberId)}${m.replyCount ? ` (${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'})` : ''}: ${clip(flat(m.body), 280)}`));
                    // The newest matter most when it is long.
                    let text = rows.join('\n');
                    while (text.length > MAX_RESULT_CHARS && rows.length > 1) { rows.shift(); text = rows.join('\n'); }
                    return text;
                });
            },
        }),
        space_tasks: tool({
            description: "This Space's own tasks (not the call's list): what each is, its status, who has it, and why it is blocked. Open ones unless asked for done ones.",
            inputSchema: z.object({ done: z.boolean().optional().describe('true for finished and cancelled tasks instead of open ones') }),
            execute: ({ done }) => {
                emit({ type: 'lookup', label: done ? 'Checked the finished tasks' : 'Checked the space’s tasks' });
                return lookup(async () => {
                    const { tasks: found } = await client.listTasks(where.spaceId, { status: done ? ['done', 'cancelled'] : [...OPEN_TASKS] });
                    if (found.length === 0) return done ? 'No finished tasks in this Space.' : 'No open tasks in this Space.';
                    const rows = await Promise.all(found.slice(0, 25).map(async (t) => {
                        const who = t.assignee ? await nameOf(t.assignee) : 'nobody';
                        const extra = [t.due && `due ${t.due}`, t.blocked && `blocked: ${clip(flat(t.blocked), 120)}`, t.result && `result: ${clip(flat(t.result), 120)}`].filter(Boolean).join('; ');
                        return `- ${t.title} — ${t.status.replace('_', ' ')}, ${who === 'You' ? 'yours' : `with ${who}`}${extra ? `; ${extra}` : ''}`;
                    }));
                    return rows.join('\n');
                });
            },
        }),
        calendar: tool({
            description: "What is on this Space's calendar: from a day back to a week ahead unless told otherwise.",
            inputSchema: z.object({
                days_back: z.number().int().min(0).max(30).optional(),
                days_ahead: z.number().int().min(0).max(60).optional(),
            }),
            execute: ({ days_back = 1, days_ahead = 7 }) => {
                emit({ type: 'lookup', label: 'Checked the calendar' });
                return lookup(async () => {
                    const t = now();
                    const { entries, occurrences } = await client.listCalendarEntries(where.spaceId, new Date(t - days_back * DAY_MS).toISOString(), new Date(t + days_ahead * DAY_MS).toISOString());
                    const byId = new Map(entries.map((e) => [e.id, e]));
                    const rows = [...occurrences].sort((a, b) => a.start.localeCompare(b.start)).slice(0, 25).flatMap((o) => {
                        const e = byId.get(o.entryId);
                        if (!e) return [];
                        const when = e.allDay ? o.start.slice(0, 10) : `${o.start.slice(0, 16).replace('T', ' ')} (${e.timeZone})`;
                        return [`- ${when}: ${e.title}${e.description ? ` — ${clip(flat(e.description), 140)}` : ''}`];
                    });
                    return rows.length > 0 ? rows.join('\n') : 'Nothing on the calendar then.';
                });
            },
        }),
        list_files: tool({
            description: "The files in this Space: each path and when it last changed. read_file reads one.",
            inputSchema: z.object({}),
            execute: () => {
                emit({ type: 'lookup', label: 'Listed the files' });
                return lookup(async () => {
                    const files = (await client.listAssets(where.spaceId)).filter((a) => a.state !== 'deleted');
                    if (files.length === 0) return 'No files in this Space.';
                    const newest = [...files].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                    return newest.slice(0, 60).map((a) => `- ${a.path}, changed ${ago(a.updatedAt, now())}`).join('\n') + (files.length > 60 ? `\n(and ${files.length - 60} older)` : '');
                });
            },
        }),
        read_file: tool({
            description: 'Read a file in this Space, by its path from list_files.',
            inputSchema: z.object({ path: z.string().min(1) }),
            execute: ({ path }) => {
                emit({ type: 'lookup', label: `Read ${clip(path.split('/').at(-1) ?? path, 60)}` });
                return lookup(async () => {
                    const want = path.trim().replace(/^\/+/, '').toLowerCase();
                    const files = (await client.listAssets(where.spaceId)).filter((a) => a.state !== 'deleted');
                    const file = files.find((a) => a.path.replace(/^\/+/, '').toLowerCase() === want)
                        ?? files.find((a) => a.path.toLowerCase().endsWith(`/${want}`) || a.path.toLowerCase().endsWith(want));
                    if (!file) return `No file ${path} here. Use list_files for the paths.`;
                    const read = await client.readAsset(where.spaceId, file.id);
                    if (read.blob || !read.content) return `${read.path} isn't text, so it can't be read out.`;
                    return `${read.path}:\n${read.content}`;
                });
            },
        }),
        members: tool({
            description: 'Who is in this Space: the people and the agents, with their titles.',
            inputSchema: z.object({}),
            execute: () => {
                emit({ type: 'lookup', label: 'Checked who’s here' });
                return lookup(async () => {
                    const all = (await client.listMembers(where.spaceId)).filter((m) => !m.removedAt && !m.deactivatedAt);
                    if (all.length === 0) return 'Nobody listed.';
                    return all.slice(0, 80).map((m) => `- ${m.id === where.agentId ? `${m.displayName} (you)` : m.displayName}, ${m.kind === 'agent' ? 'agent' : 'person'}${m.title ? `, ${m.title}` : ''}`).join('\n');
                });
            },
        }),
    };
    return { ...own, ...spaceTools({ client, spaceId: where.spaceId, skip: own, yours, agents, emit }) };
}

/**
 * The space agent's agent-face tools (2026-12-10): every one it has
 * (`spaceWorkWithheldToolNames` is what it is not given) that a person may
 * use (not the agent-only ones), less those the huddle has its own version of.
 * A tool Spaces adds shows up here with no change. spaceId is this Space
 * unless the model names another. Reads give up in time; a change never does,
 * since one that ran late still happened, and it needs the person's words.
 */
const MAX_TOOL_SEARCHES = 2;

function spaceTools(deps: { client: Client; spaceId: string; skip: HuddleToolSet; yours: readonly string[]; agents: readonly string[]; emit: HuddleToolDeps['emit'] }): HuddleToolSet {
    const { client, spaceId, skip, yours, agents, emit } = deps;
    const out: HuddleToolSet = {};
    // An app's tools are searched at most twice a turn (2026-12-10): asked to "check Discord", whose
    // tools can't read messages, the model searched them again and again with new words until the
    // turn had no step left to answer in.
    const searched = new Map<string, number>();
    for (const def of mcpTools) {
        if (agentOnlyMcpToolNames.has(def.name) || spaceWorkWithheldToolNames.has(def.name) || def.name in skip) continue;
        const reads = readOnlyMcpToolNames.has(def.name);
        // An object schema in practice; the protocol's zod is another copy, so this asks its shape rather than instanceof.
        const input = def.input as unknown as { shape?: Record<string, unknown>; partial: (mask: Record<string, true>) => typeof input; extend: (shape: Record<string, z.ZodType>) => typeof input };
        const inSpace = input.shape !== undefined && 'spaceId' in input.shape;
        let schema = inSpace ? input.partial({ spaceId: true }) : input;
        if (!reads) schema = schema.extend({ quote: z.string().describe("The person's own words from this call asking for this, copied exactly") });
        const label = def.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
        out[def.name] = {
            description: `${reads ? '' : "Changes the Space: only when the person asks for it in this call, with their words as quote. "}${inSpace ? 'spaceId is this Space unless you name another. ' : ''}${def.description}`,
            inputSchema: schema as unknown as z.ZodType,
            execute: async (raw: Record<string, unknown>) => {
                const { quote, ...args } = raw;
                if (inSpace && args['spaceId'] === undefined) args['spaceId'] = spaceId;
                if (!reads && !quoteIsTheirs(typeof quote === 'string' ? quote : '', yours, agents)) {
                    return "Not done: the quote has to be the person's own words from this call asking for it. If they haven't asked, ask them.";
                }
                if (def.name === 'list_connection_tools') {
                    const key = String(args['connectionId'] ?? '');
                    const n = (searched.get(key) ?? 0) + 1;
                    searched.set(key, n);
                    if (n > MAX_TOOL_SEARCHES) return "Already searched this app's tools twice this turn. If none of them reads what was asked, say plainly it can't be read from the call.";
                }
                emit({ type: 'lookup', label });
                const said = (r: { text: string; isError: boolean }) => (r.isError ? `It failed: ${r.text}. Say so; don't guess.` : r.text);
                if (reads) return lookup(async () => said(await client.callTool(def.name, args, { agentName: HUDDLE_AGENT_NAME })), SPACE_TOOL_MS);
                try {
                    return clip(said(await client.callTool(def.name, args, { agentName: HUDDLE_AGENT_NAME })), MAX_RESULT_CHARS);
                } catch (err) {
                    return `It may not have gone through (${err instanceof Error ? err.message : 'it failed'}). Say so, and check before trying again.`;
                }
            },
        };
    }
    return out;
}

/** The task list and the questions out, as the talker is told them each turn; empty when there are none. */
export function callState(input: Pick<HuddleTurnRequest, 'tasks' | 'checks' | 'dropped' | 'stopped' | 'team' | 'focus'>): string {
    const parts: string[] = [];
    const focus = input.focus ? input.team?.find((m) => m.id === input.focus) : undefined;
    if (focus) parts.push(`They are talking to ${focus.name}.`);
    const doer = (t: HuddleLiveTask) => { const m = t.agentId ? input.team?.find((a) => a.id === t.agentId) : undefined; return m ? `, for ${m.name}` : ''; };
    if (input.tasks && input.tasks.length > 0) parts.push(`Task list now: ${input.tasks.map((t) => `${t.id} (${t.kind === 'pr' ? 'PR' : 'issue'}${doer(t)}) ${t.title}`).join('; ')}.`);
    if (input.checks && input.checks.length > 0) parts.push(`Questions out${input.team ? '' : ' with the agent'}: ${input.checks.map((c) => `${c.id}${c.agent ? ` to ${c.agent}` : ''} "${clip(c.question, 120)}" (${c.seconds}s${c.doing ? `, now: ${clip(c.doing, 80)}` : ''})`).join('; ')}. Don't ask these again.`);
    if (input.dropped && input.dropped.length > 0) parts.push(`Taken off the list: ${input.dropped.map((d) => d.title).join('; ')}. Don't add these back unless they ask again.`);
    if (input.stopped && input.stopped.length > 0) parts.push(`Questions they stopped: ${input.stopped.map((q) => `"${clip(q, 120)}"`).join('; ')}. Don't ask these again unless they bring them up.`);
    return parts.join(' ');
}
