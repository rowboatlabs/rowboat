import type { z } from "zod";
import type { ConversationMessage, TurnUsage } from "../turns.js";

// Compaction: when a conversation nears the model's window, its older part
// is replaced by a summary and its newest part kept word for word
// (2026-12-23, "rowboat harness" in rowboat,
// plans/harness-context-and-memory.md rows 5 to 7).
//
// The model followed is pi's (Arjun: "pick a clear model to follow"):
// packages/coding-agent/src/core/compaction/compaction.ts and
// docs/compaction.md in its repository. Rule for rule:
//   - the trigger: the context the provider last reported is over the
//     window less a reserve (shouldCompact, DEFAULT_COMPACTION_SETTINGS);
//   - the cut: walk back from the newest message until keepRecentTokens are
//     passed, and cut at a user or assistant message, never at a tool
//     result, so a call keeps its results (findCutPoint);
//   - a cut that falls inside one request (pi's "split turn") gets a second,
//     shorter summary of that request's earlier part, joined to the first;
//   - the summary is structured, written from the conversation as text so
//     the model does not carry it on, and updated from the previous summary
//     on a later pass, not written afresh;
//   - what the model is then sent is the summary as a user message, and the
//     kept messages after it.
// Its numbers are its own: a reserve of 16,384 tokens, 20,000 kept, a tool
// result clipped to 2,000 characters in what the summarizer reads.
//
// What differs, and why:
//   - The prompts are worded for people and agents working in a chat, where
//     pi's are for a coding session; the sections are pi's.
//   - pi lists the files read and changed under the summary, from its own
//     file tools. A host names its tools' files through `fileOf`.
//   - When it runs is the host's. pi checks before the next prompt and the
//     person waits; Harbor runs the same check once a reply is posted.
// This module is pure but for the one call a host makes for it (Summarize).

export interface CompactionSettings {
    /** Tokens left free below the window; the trigger is the window less this. */
    reserveTokens: number;
    /** About how many of the newest tokens are kept word for word. */
    keepRecentTokens: number;
}

// pi's DEFAULT_COMPACTION_SETTINGS.
export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
    reserveTokens: 16_384,
    keepRecentTokens: 20_000,
};

type Message = z.infer<typeof ConversationMessage>;

/**
 * How full the context was at a model call, from the usage the provider
 * reported for it: its input and what it wrote, which the next call carries
 * (pi's calculateContextTokens). Undefined when it reported none.
 */
export function contextTokens(usage: z.infer<typeof TurnUsage> | undefined): number | undefined {
    if (!usage) {
        return undefined;
    }
    if (usage.totalTokens) {
        return usage.totalTokens;
    }
    if (usage.inputTokens === undefined) {
        return undefined;
    }
    return usage.inputTokens + (usage.outputTokens ?? 0);
}

export function shouldCompact(
    tokens: number,
    contextWindow: number,
    settings: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
): boolean {
    return tokens > contextWindow - settings.reserveTokens;
}

// pi's ESTIMATED_IMAGE_CHARS: what an image is counted as.
const ESTIMATED_IMAGE_CHARS = 4_800;

/** pi's estimateTokens: four characters to a token, rounded up, which errs high. */
export function estimateTokens(message: Message): number {
    let chars = 0;
    if (typeof message.content === "string") {
        chars = message.content.length;
    } else {
        for (const part of message.content) {
            if (part.type === "text" || part.type === "reasoning") {
                chars += part.text.length;
            } else if (part.type === "tool-call") {
                chars += part.toolName.length + JSON.stringify(part.arguments ?? {}).length;
            } else if (part.type === "image") {
                chars += ESTIMATED_IMAGE_CHARS;
            } else if (part.type === "attachment") {
                chars += part.path.length + part.filename.length;
            }
        }
    }
    return Math.ceil(chars / 4);
}

// --- the summary, as the model is given it --------------------------------------------

// pi's COMPACTION_SUMMARY_PREFIX and SUFFIX: the summary reaches the model
// as a user message that says what it is.
const SUMMARY_PREFIX =
    "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const SUMMARY_SUFFIX = "\n</summary>";

export function summaryMessage(summary: string): Message {
    return { role: "user", content: `${SUMMARY_PREFIX}${summary}${SUMMARY_SUFFIX}` };
}

/** The summary a message carries, when it is one summaryMessage made. */
export function readSummary(message: Message | undefined): string | undefined {
    if (
        message?.role !== "user" ||
        typeof message.content !== "string" ||
        !message.content.startsWith(SUMMARY_PREFIX) ||
        !message.content.endsWith(SUMMARY_SUFFIX)
    ) {
        return undefined;
    }
    return message.content.slice(SUMMARY_PREFIX.length, -SUMMARY_SUFFIX.length);
}

// --- the cut ------------------------------------------------------------------------

export interface CompactionPlan {
    /** The earlier summary this conversation began with, to be updated. */
    previousSummary?: string;
    /** Whole requests older than the cut: what the summary is written from. */
    messagesToSummarize: Message[];
    /** When the cut fell inside a request: that request's part before the cut. */
    turnPrefixMessages: Message[];
    isSplitTurn: boolean;
    /** The newest messages, kept as they are. */
    kept: Message[];
}

/**
 * Where to cut `messages` (pi's findCutPoint): the index of the first one
 * kept. Walks back from the newest, adding estimates, and at the message
 * where they pass keepRecentTokens takes the nearest place at or after it
 * that a cut may fall, a user or an assistant message. When what trails is
 * all tool results, that is the assistant message that called for them.
 */
export function findCutPoint(messages: Message[], keepRecentTokens: number): number {
    const cutPoints: number[] = [];
    messages.forEach((message, index) => {
        if (message.role === "user" || message.role === "assistant") {
            cutPoints.push(index);
        }
    });
    if (cutPoints.length === 0) {
        return 0;
    }
    let accumulated = 0;
    for (let index = messages.length - 1; index >= 0; index--) {
        accumulated += estimateTokens(messages[index]!);
        if (accumulated >= keepRecentTokens) {
            return cutPoints.find((candidate) => candidate >= index) ?? cutPoints[cutPoints.length - 1]!;
        }
    }
    // Everything fits in what is kept.
    return cutPoints[0]!;
}

/**
 * What a compaction of `messages` would summarize and keep (pi's
 * prepareCompaction), or undefined when there is nothing to summarize:
 * everything fits in what is kept.
 *
 * `messages` is the conversation as the model would next be sent it. When it
 * opens with an earlier summary, that summary is set aside to be updated and
 * the cut is found in what follows, as pi starts from its previous
 * compaction's kept boundary.
 */
export function prepareCompaction(
    messages: Message[],
    settings: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
): CompactionPlan | undefined {
    const previousSummary = readSummary(messages[0]);
    const body = previousSummary === undefined ? messages : messages.slice(1);
    const cut = findCutPoint(body, settings.keepRecentTokens);
    // A cut at a user message is between requests. Elsewhere it is inside
    // one, which began at the last user message before it.
    let turnStart = cut;
    while (turnStart > 0 && body[turnStart]?.role !== "user") {
        turnStart -= 1;
    }
    const isSplitTurn = body[cut]?.role !== "user" && body[turnStart]?.role === "user" && turnStart < cut;
    const historyEnd = isSplitTurn ? turnStart : cut;
    const messagesToSummarize = body.slice(0, historyEnd);
    const turnPrefixMessages = isSplitTurn ? body.slice(turnStart, cut) : [];
    if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) {
        return undefined;
    }
    return {
        ...(previousSummary === undefined ? {} : { previousSummary }),
        messagesToSummarize,
        turnPrefixMessages,
        isSplitTurn,
        kept: body.slice(cut),
    };
}

// --- what the summarizer reads ------------------------------------------------------

// pi's TOOL_RESULT_MAX_CHARS (utils.ts): a summary does not need a result whole.
const SUMMARY_TOOL_RESULT_CHARS = 2_000;

/**
 * The conversation as text (pi's serializeConversation), so the model reads
 * it as something to summarize and not as a conversation to carry on.
 * Reasoning is left out, as pi leaves it: what was said, called and returned
 * is the record of what happened.
 */
export function serializeConversation(messages: Message[]): string {
    const parts: string[] = [];
    for (const message of messages) {
        if (message.role === "user") {
            const text =
                typeof message.content === "string"
                    ? message.content
                    : message.content
                          .map((part) =>
                              part.type === "text"
                                  ? part.text
                                  : part.type === "attachment"
                                    ? `[attached: ${part.filename} at ${part.path}]`
                                    : "[image]",
                          )
                          .join("\n");
            if (text) {
                parts.push(`[User]: ${text}`);
            }
        } else if (message.role === "assistant") {
            if (typeof message.content === "string") {
                if (message.content) {
                    parts.push(`[Assistant]: ${message.content}`);
                }
                continue;
            }
            const text = message.content
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("\n");
            const calls = message.content
                .filter((part) => part.type === "tool-call")
                .map((part) => {
                    const args = Object.entries((part.arguments ?? {}) as Record<string, unknown>)
                        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                        .join(", ");
                    return `${part.toolName}(${args})`;
                });
            if (text) {
                parts.push(`[Assistant]: ${text}`);
            }
            if (calls.length > 0) {
                parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
            }
        } else if (message.role === "tool" && message.content) {
            const clipped =
                message.content.length <= SUMMARY_TOOL_RESULT_CHARS
                    ? message.content
                    : `${message.content.slice(0, SUMMARY_TOOL_RESULT_CHARS)}\n\n[... ${message.content.length - SUMMARY_TOOL_RESULT_CHARS} more characters truncated]`;
            parts.push(`[Tool result]: ${clipped}`);
        }
    }
    return parts.join("\n\n");
}

// --- the prompts ------------------------------------------------------------------------
//
// pi's sections and pi's rules, worded for a chat where people and agents
// work together: what must survive there is who asked for what, who was
// told, and the names, ids and links a later message will point at.

export const SUMMARIZATION_SYSTEM_PROMPT =
    "You summarize a conversation between people and an AI assistant so the assistant can carry on from the summary alone. " +
    "Read the conversation, then write the structured summary in the exact format asked for.\n\n" +
    "Do NOT continue the conversation. Do NOT answer any question in it. Output ONLY the summary.";

const FORMAT = `## Goal
[What are the people here trying to get done? Several items if the conversation covers several things.]

## Constraints & Preferences
- [Anything a person asked for, ruled out, or said how they want it done]
- [Or "(none)"]

## Progress
### Done
- [x] [What was finished, and for whom]

### In Progress
- [ ] [What is being worked on now]

### Blocked
- [What is waiting, and on whom or what]

## Key Decisions
- **[Decision]**: [Who decided, and why, in a line]

## Next Steps
1. [What should happen next, in order]

## Critical Context
- [Facts, numbers, dates, examples or references needed to carry on]
- [Or "(none)"]

Keep each section short. Keep exactly as written: people's and agents' names and their mention tokens, ids, links, file paths, dates, numbers, and the words of any error.`;

const SUMMARIZATION_PROMPT = `The messages above are a conversation to summarize. Write a structured checkpoint that another AI assistant will use to carry on the work.

Use this EXACT format:

${FORMAT}`;

const UPDATE_SUMMARIZATION_PROMPT = `The messages above are NEW messages to work into the existing summary given in <previous-summary> tags.

Update that summary. RULES:
- KEEP everything in the previous summary that still holds
- ADD what the new messages bring: progress, decisions, context
- MOVE items from "In Progress" to "Done" when they were finished
- REWRITE "Next Steps" for where things stand now
- Something no longer relevant may be dropped

Use this EXACT format:

${FORMAT}`;

const TURN_PREFIX_SUMMARIZATION_PROMPT = `The messages above are the earlier part of a request that is still being worked on. The later messages are kept as they are and do not need to be written again.

Write a short checkpoint of what was asked and what has been done so far. It will be placed before the later messages so the work can carry on.

## Original Request
[What was asked, and by whom?]

## Progress So Far
- [What was decided and done in these messages]

## Context Needed to Continue
- [What from these messages is needed to follow the later work]

Summarize only what is in the messages above. Do not guess at the later ones.`;

/**
 * One call to a model: a system prompt and one user message in, its text
 * out. The host makes it on the conversation's own model, as pi does. It
 * rejects when the model failed, stopped at its length limit (a partial
 * summary must not become a checkpoint), or tried to call a tool.
 */
export type Summarize = (request: { systemPrompt: string; prompt: string; signal: AbortSignal }) => Promise<string>;

function prompt(messages: Message[], instructions: string, previousSummary?: string): string {
    let text = `<conversation>\n${serializeConversation(messages)}\n</conversation>\n\n`;
    if (previousSummary !== undefined) {
        text += `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`;
    }
    return text + instructions;
}

/** A file a tool call read or changed, for the lists under the summary. */
export type FileOf = (toolName: string, args: unknown) => { path: string; change: boolean } | undefined;

// pi's formatFileOperations: the files read and not changed, and the files changed.
const FILES = /\n\n<read-files>\n([\s\S]*?)\n<\/read-files>|\n\n<modified-files>\n([\s\S]*?)\n<\/modified-files>/g;

function fileLists(messages: Message[], fileOf: FileOf, previousSummary: string | undefined): string {
    const read = new Set<string>();
    const changed = new Set<string>();
    // The lists are cumulative: what an earlier summary listed carries over.
    for (const match of previousSummary?.matchAll(FILES) ?? []) {
        for (const path of (match[1] ?? "").split("\n").filter(Boolean)) read.add(path);
        for (const path of (match[2] ?? "").split("\n").filter(Boolean)) changed.add(path);
    }
    for (const message of messages) {
        if (message.role !== "assistant" || typeof message.content === "string") {
            continue;
        }
        for (const part of message.content) {
            if (part.type !== "tool-call") {
                continue;
            }
            const file = fileOf(part.toolName, part.arguments);
            if (file) {
                (file.change ? changed : read).add(file.path);
            }
        }
    }
    const readOnly = [...read].filter((path) => !changed.has(path)).sort();
    const modified = [...changed].sort();
    return (
        (readOnly.length > 0 ? `\n\n<read-files>\n${readOnly.join("\n")}\n</read-files>` : "") +
        (modified.length > 0 ? `\n\n<modified-files>\n${modified.join("\n")}\n</modified-files>` : "")
    );
}

/**
 * Writes the summary a plan calls for (pi's compact): the history's, updated
 * from the previous one when there is one, and for a split request a second
 * of its earlier part, joined as pi joins them. Rejects when a call does;
 * the caller then leaves the conversation as it was.
 */
export async function summarize(
    plan: CompactionPlan,
    options: { summarize: Summarize; signal: AbortSignal; fileOf?: FileOf },
): Promise<string> {
    const ask = (text: string) =>
        options.summarize({ systemPrompt: SUMMARIZATION_SYSTEM_PROMPT, prompt: text, signal: options.signal });
    const stripped = plan.previousSummary?.replace(FILES, "");
    let summary: string;
    if (plan.messagesToSummarize.length > 0) {
        summary = await ask(
            stripped === undefined
                ? prompt(plan.messagesToSummarize, SUMMARIZATION_PROMPT)
                : prompt(plan.messagesToSummarize, UPDATE_SUMMARIZATION_PROMPT, stripped),
        );
    } else {
        summary = stripped ?? "No prior history.";
    }
    if (plan.isSplitTurn && plan.turnPrefixMessages.length > 0) {
        const prefix = await ask(prompt(plan.turnPrefixMessages, TURN_PREFIX_SUMMARIZATION_PROMPT));
        summary = `${summary}\n\n---\n\n**Turn Context (split turn):**\n\n${prefix}`;
    }
    summary = summary.trim();
    if (!summary) {
        throw new Error("the summary came back empty");
    }
    return options.fileOf
        ? summary + fileLists([...plan.messagesToSummarize, ...plan.turnPrefixMessages], options.fileOf, plan.previousSummary)
        : summary;
}
