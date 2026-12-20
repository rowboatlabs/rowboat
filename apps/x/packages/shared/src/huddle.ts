import { z } from 'zod';

// Huddles (docs/huddles.md, phase 1, 2026-11-24): what the extractor reads
// out of a standup transcript — a summary in three parts, and the tasks the
// agent could do, each with the words it came from so the person can judge it.

export const HuddleTask = z.object({
    kind: z.enum(['pr', 'issue']),
    title: z.string(),
    detail: z.string(),
    /** The words in the transcript the task came from. */
    quote: z.string(),
    /** The person asked for it outright, rather than it coming out of the talk. */
    asked: z.boolean(),
    /** Who does it, in a call with the manager (exp/huddle-manager, 2026-12-10); absent, the call's agent. */
    agentId: z.string().optional(),
});
export type HuddleTask = z.infer<typeof HuddleTask>;

/**
 * An agent the manager can ask and hand work to (exp/huddle-manager, 2026-12-10):
 * a cloud agent in the space that the person may invoke. `about` is what it is
 * for, from its description, title or kind; `mine`: the person's own, which the
 * call warms up.
 */
export const HuddleTeamMember = z.object({ id: z.string(), name: z.string(), about: z.string(), mine: z.boolean().optional() });
export type HuddleTeamMember = z.infer<typeof HuddleTeamMember>;

export const HuddleSummary = z.object({
    done: z.array(z.string()),
    broken: z.array(z.string()),
    asked: z.array(z.string()),
});
export type HuddleSummary = z.infer<typeof HuddleSummary>;

export const HuddleExtract = z.object({
    summary: HuddleSummary,
    tasks: z.array(HuddleTask),
});
export type HuddleExtract = z.infer<typeof HuddleExtract>;

// Huddles phase 2 (2026-11-24): the call. A line of the transcript, and one
// turn of the talker: everything said so far in, its reply out (empty when it
// stays quiet). The model keeps nothing between turns; the app sends it all.

// Phase 3 (2026-11-24): 'answer' is what came back from a question the talker
// sent the agent in the background, waiting to be told at the next pause.
export const HuddleLine = z.object({
    who: z.enum(['you', 'agent', 'answer']),
    text: z.string(),
    /** Which agent said it, in a group huddle (2026-12-20); absent, the call's agent. */
    speaker: z.object({ id: z.string(), name: z.string() }).optional(),
});
export type HuddleLine = z.infer<typeof HuddleLine>;

// Huddle tools (2026-11-30, docs/huddles.md): what the talker can do during a
// call — look things up, keep the task list, and ask the agent. None of them
// starts work or posts in the Space.

/** A task on the list while the call is going; the person sees it as it is added. */
export const HuddleLiveTask = HuddleTask.extend({ id: z.string() });
export type HuddleLiveTask = z.infer<typeof HuddleLiveTask>;

/** What the talker did in a turn, for the call to show and keep. `id` is once per event, so one that arrives twice counts once. */
export const HuddleToolEvent = z.discriminatedUnion('type', [
    z.object({ id: z.string(), type: z.literal('task_added'), task: HuddleLiveTask }),
    z.object({ id: z.string(), type: z.literal('task_edited'), taskId: z.string(), patch: HuddleTask.pick({ kind: true, title: true, detail: true, agentId: true }).partial() }),
    z.object({ id: z.string(), type: z.literal('task_removed'), taskId: z.string() }),
    z.object({ id: z.string(), type: z.literal('asked'), question: z.string(), agentId: z.string().optional() }),
    z.object({ id: z.string(), type: z.literal('cancelled'), questionId: z.string() }),
    z.object({ id: z.string(), type: z.literal('lookup'), label: z.string() }),
    // The person said yes to ending the call (2026-12-10): the call says goodbye and hangs up.
    z.object({ id: z.string(), type: z.literal('end_call') }),
]);
export type HuddleToolEvent = z.infer<typeof HuddleToolEvent>;

export const HuddleTurnRequest = z.object({
    agentName: z.string(),
    /** Built once when the call starts: who the agent is and what it has been doing. */
    briefing: z.string(),
    lines: z.array(HuddleLine),
    /** Set to hear each sentence and tool as it happens ('huddle:sentence', 'huddle:tool'), and to stop the turn (2026-11-30). */
    turnId: z.string().optional(),
    /** 'reply': they asked, or are answering the agent. 'waiting': they stopped, it said nothing, and it has gone quiet (2026-11-30). */
    expect: z.enum(['reply', 'waiting']).optional(),
    /** Where the huddle is, for looking things up; without it the talker has no lookups. */
    where: z.object({ orgId: z.string(), spaceId: z.string(), agentId: z.string() }).optional(),
    /** The task list as it stands. */
    tasks: z.array(HuddleLiveTask).optional(),
    /** Questions still out with the agent. */
    checks: z.array(z.object({ id: z.string(), question: z.string(), seconds: z.number(), doing: z.string().optional(), agent: z.string().optional() })).optional(),
    /** Tasks taken off the list, by hand or by voice; `said`: how many times the person had spoken by then, so only asking again brings one back. */
    dropped: z.array(z.object({ title: z.string(), said: z.number() })).optional(),
    /** Questions the person stopped. */
    stopped: z.array(z.string()).optional(),
    /**
     * The turn is the backend of a GPT-Live call (2026-12-02, exp/huddles-gpt-live):
     * the live voice talks and handed this over; the reply is a short result for it
     * to say, never SILENT.
     */
    backend: z.boolean().optional(),
    /** Set in a call with the manager (exp/huddle-manager): the agents it asks and hands work to. */
    team: z.array(HuddleTeamMember).optional(),
    /**
     * A group huddle (2026-12-17, Arjun: "huddle with multiple agents at once"): the team is the agents the
     * person picked, with no manager, and this is the one they last talked to, or tapped. The talker
     * speaks for all of them (2026-12-20, spaces-client's huddle-room.ts); what is plainly nobody's in
     * particular goes to this one.
     */
    focus: z.string().optional(),
});
export type HuddleTurnRequest = z.infer<typeof HuddleTurnRequest>;

/** The transcript as plain text, for the extractor at hang-up. */
export function transcriptText(agentName: string, lines: readonly HuddleLine[]): string {
    const who = (l: HuddleLine) => (l.who === 'you' ? 'You' : l.who === 'agent' ? l.speaker?.name ?? agentName : `${agentName} (checked the code)`);
    return lines.map((l) => `${who(l)}: ${l.text}`).join('\n');
}

/** One talker turn's result: what it says, and what it did. */
export const HuddleTurnResult = z.object({
    reply: z.string(),
    events: z.array(HuddleToolEvent).optional(),
});
export type HuddleTurnResult = z.infer<typeof HuddleTurnResult>;

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window"): the main window builds this when the person clicks the huddle
// button, and the huddle window reads it back. Each agent carries its own
// briefing, built from the space the main window has loaded.
/**
 * The voice model of a group huddle (2026-12-20, Gagan picked it by ear over Flash v2.5): ElevenLabs'
 * expressive one for live calls, at the same price. Everything else keeps the faster one.
 */
export const HUDDLE_ROOM_VOICE_MODEL = 'eleven_v4_turbo';

export const HuddleWindowPayload = z.object({
    orgId: z.string(),
    selfMemberId: z.string(),
    /** The person's name and photo, for their tile in a group (2026-12-20). */
    self: z.object({ name: z.string(), avatarUrl: z.string().optional() }).optional(),
    spaceId: z.string(),
    spaceName: z.string(),
    /** `owner`: whose it is, for a channel agent someone else owns (exp/huddle-manager, 2026-12-10); absent, yours. */
    agents: z.array(z.object({ id: z.string(), name: z.string(), briefing: z.string(), owner: z.string().optional() })).min(1),
    /** The manager, offered before the agents when there is a team (exp/huddle-manager, 2026-12-10). */
    manager: z.object({ name: z.string(), briefing: z.string(), team: z.array(HuddleTeamMember).min(1) }).optional(),
    /** Names the speech-to-text should know how to spell (2026-11-30): people, agents, repos. */
    keyterms: z.array(z.string()).optional(),
});
export type HuddleWindowPayload = z.infer<typeof HuddleWindowPayload>;

const bagOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
const STOPWORDS = new Set(['the', 'a', 'an', 'to', 'in', 'on', 'of', 'for', 'and', 'is', 'it', 'that', 'this', 'with', 'so', 'be', 'are']);

/** True when two titles name the same piece of work. */
export function sameTask(a: string, b: string): boolean {
    const [x, y] = [a, b].map((t) => new Set(bagOf(t).filter((w) => !STOPWORDS.has(w))));
    if (x!.size === 0 || y!.size === 0) return a.trim().toLowerCase() === b.trim().toLowerCase();
    const both = [...x!].filter((w) => y!.has(w)).length;
    return both / Math.min(x!.size, y!.size) >= 0.75 && both / Math.max(x!.size, y!.size) >= 0.5;
}

/** How much of `quote` a line holds, 0 to 1. */
function holds(line: string, quote: readonly string[]): number {
    const have = new Set(bagOf(line));
    return quote.filter((w) => have.has(w)).length / quote.length;
}

/**
 * True when a quote is the person's words rather than the agent's (2026-11-30,
 * the user: told the issues were resolved, the huddle still listed them as
 * tasks, quoting the agent's own recap). Null when the quote is empty.
 */
export function quoteIsTheirs(quote: string, yours: readonly string[], agents: readonly string[]): boolean | null {
    const words = bagOf(quote);
    if (words.length === 0) return null;
    const best = (from: readonly string[]) => Math.max(0, ...from.map((l) => holds(l, words)));
    // A quote can run over two of the person's turns.
    const said = Math.max(best(yours), holds(yours.join(' '), words) >= 0.9 ? 0.9 : 0);
    return said >= 0.6 && said >= best(agents);
}
