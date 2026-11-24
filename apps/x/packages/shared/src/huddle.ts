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
});
export type HuddleTask = z.infer<typeof HuddleTask>;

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
});
export type HuddleLine = z.infer<typeof HuddleLine>;

export const HuddleTurnRequest = z.object({
    agentName: z.string(),
    /** Built once when the call starts: who the agent is and what it has been doing. */
    briefing: z.string(),
    lines: z.array(HuddleLine),
});
export type HuddleTurnRequest = z.infer<typeof HuddleTurnRequest>;

/** The transcript as plain text, for the extractor at hang-up. */
export function transcriptText(agentName: string, lines: readonly HuddleLine[]): string {
    const who = (l: HuddleLine) => (l.who === 'you' ? 'You' : l.who === 'agent' ? agentName : `${agentName} (checked the code)`);
    return lines.map((l) => `${who(l)}: ${l.text}`).join('\n');
}

/** One talker turn's result: what it says, and a question for the agent to check in the background. */
export const HuddleTurnResult = z.object({
    reply: z.string(),
    question: z.string().optional(),
});
export type HuddleTurnResult = z.infer<typeof HuddleTurnResult>;
