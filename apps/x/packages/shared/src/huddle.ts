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

