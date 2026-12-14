import type { z } from "zod";
import type { ConversationMessage } from "../turns.js";

type Message = z.infer<typeof ConversationMessage>;

// Tool results kept the prompt growing without bound (2026-12-14): every
// result stayed in every later model call, so a long research turn on
// desktop @rowboat read ~2.9M characters and the provider refused the next
// call (1,117,877 tokens against a 1,048,576 window), failing the turn.
//
// This is the crash guard other harnesses have (Hermes' pruning phase,
// Claude Code's microcompact, Anthropic's clear_tool_uses), without their
// summarising step: cap one result, and clear the oldest results once the
// prompt nears the model's window. It is a pure function of durable state
// (the messages, the usage each completed call reported, the window stored
// on the turn), so the request composed for debugging is the one sent.
//
// The numbers, and what they were chosen against (376 desktop turns from the
// SlackBench runs of that day, peak prompt 604k tokens on a 1M window):
//   - Clearing starts at 75% of the window (Hermes' floor for windows under
//     512k; pi and Claude Code start later, at the window less an output
//     reserve). On a 1M window it touched none of those turns.
//   - It clears down to 50% in one go. Clearing changes the prompt prefix
//     and so costs a cache write; a first version that cleared a little on
//     every call cached 27% of its input against 83% on an ordinary turn.
//     (Anthropic's clear_at_least exists for the same reason.)
//   - One result may take a tenth of the window. A flat 50k-character cap
//     would have cut 15% of those turns' results, most of them channel reads.

/** The window assumed when the host could not say (tokens). */
export const DEFAULT_CONTEXT_WINDOW = 200_000;
/** The share of the window at which old tool results are cleared. */
export const CLEAR_ABOVE = 0.75;
/** The share a clearing brings the prompt back down to. */
export const CLEAR_DOWN_TO = 0.5;
/** The share of the window one tool result may take. */
export const MAX_RESULT_SHARE = 0.1;
// Tool results are mostly JSON, which runs near 2.7 characters a token; 3
// under-counts slightly, and the next call's reported usage corrects it.
const CHARS_PER_TOKEN = 3;

export const CLEARED_NOTE = "[Old tool output cleared to save context space]";

const tokensOf = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

function charsOf(message: Message): number {
    return typeof message.content === "string" ? message.content.length : JSON.stringify(message.content).length;
}

function capped(content: string, maxChars: number): string {
    if (content.length <= maxChars) return content;
    const head = Math.floor(maxChars * 0.8);
    const tail = maxChars - head;
    return `${content.slice(0, head)}\n\n[… ${content.length - head - tail} characters omitted from the middle of this tool result …]\n\n${content.slice(-tail)}`;
}

export interface ToolResultFit {
    /**
     * The conversation in request order: `segments[k]` is what model call k
     * added (segment 0 starts with the cross-turn prefix).
     */
    segments: Message[][];
    /** Input tokens the provider reported for each completed call, by index. */
    reportedInputTokens: Array<number | undefined>;
    /** The model's context window in tokens; absent when the host did not know. */
    contextWindow?: number;
    /** Characters sent outside the messages: the system prompt and tool list. */
    overheadChars: number;
}

/**
 * The messages for the last call in `segments`, with tool results bounded.
 * Each result is capped; then the decisions earlier calls made are replayed
 * in order, so a result once cleared stays cleared and the prefix a provider
 * cached stays the same between clearings. The newest result is always kept,
 * and nothing but tool results is ever changed.
 */
export function fitToolResults(fit: ToolResultFit): Message[] {
    const window = fit.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
    const maxResultChars = Math.floor(window * MAX_RESULT_SHARE * CHARS_PER_TOKEN);
    const segments = fit.segments.map((segment) =>
        segment.map((m) => (m.role === "tool" ? { ...m, content: capped(m.content, maxResultChars) } : m)),
    );
    const noteTokens = tokensOf(CLEARED_NOTE.length);

    // Every tool result in order, with the call whose request first carried it.
    const results = segments.flatMap((segment, call) =>
        segment.flatMap((m, at) => (m.role === "tool" ? [{ call, at, tokens: tokensOf(m.content.length) }] : [])),
    );
    const segmentTokens = segments.map((segment) => segment.reduce((sum, m) => sum + tokensOf(charsOf(m)), 0));

    let cleared = 0; // results[0 .. cleared) are cleared
    let clearedTokens = 0;
    for (let call = 0; call < segments.length; call++) {
        const reported = call > 0 ? fit.reportedInputTokens[call - 1] : undefined;
        // What this call will send: the last call's real size plus what was
        // added since, or an estimate from the text when no call has reported.
        const estimate = reported !== undefined
            ? reported + segmentTokens[call]!
            : tokensOf(fit.overheadChars) + segmentTokens.slice(0, call + 1).reduce((a, b) => a + b, 0) - clearedTokens;
        if (estimate <= window * CLEAR_ABOVE) continue;

        let excess = estimate - window * CLEAR_DOWN_TO;
        let newest = -1;
        for (let i = 0; i < results.length && results[i]!.call <= call; i++) newest = i;
        while (excess > 0 && cleared < newest) {
            const freed = results[cleared]!.tokens - noteTokens;
            if (freed > 0) {
                excess -= freed;
                clearedTokens += freed;
            }
            cleared++;
        }
    }

    for (const { call, at } of results.slice(0, cleared)) {
        const message = segments[call]![at] as Extract<Message, { role: "tool" }>;
        if (message.content.length > CLEARED_NOTE.length) segments[call]![at] = { ...message, content: CLEARED_NOTE };
    }
    return segments.flat();
}
