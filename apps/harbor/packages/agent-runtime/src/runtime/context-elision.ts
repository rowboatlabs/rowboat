import type { z } from "zod";
import type {
    ConversationMessage,
    ModelDescriptor,
    ResolvedAgent,
    ResolvedAgentSnapshot,
    TurnContext,
} from "../turns.js";
import type { IContextResolver } from "./context-resolver.js";
import { READ_TOOL_RESULT_TOOL_NAME } from "./tool-results.js";

// Transmit-time elision of historic context (the cross-turn prefix only —
// the current turn's own messages never pass through the resolver, so
// in-flight tool results and just-captured frames are always sent verbatim).
//
// Moved here from the desktop's core (2026-12-17, "rowboat harness" in
// rowboat, plans/harness-context-and-memory.md row 2) so Harbor's space
// agent trims earlier turns too. What stays with each host is where its
// policy comes from: the desktop reads config/context.json, Harbor uses the
// defaults.
//
// Three policies, all on by default:
//   - Tool results: large tool outputs from earlier turns (skill loads, file
//     reads, HTTP fetches) dominate resent context; the model rarely needs
//     them verbatim and can read the stored result or re-run the tool when
//     it does. Which ones, and when, is the policy's: every large one at
//     once (the desktop), or those aged out of a window (Harbor).
//   - Inline images: video-mode webcam and screen-share frames matter for
//     the response they were captured for; afterwards the assistant's own
//     text carries the takeaway, and fresh frames arrive with every new call
//     message. Unlike tool results they cannot be re-fetched, so the
//     placeholder only records what was there.
//   - Middle-pane note content: every user message sent while a note is
//     open carries a full snapshot of that note in userMessageContext. Only
//     the newest snapshot matters (the system prompt already tells the model
//     later middle-pane context overrides earlier), and the current file is
//     always re-readable at the recorded path.
//
// Elision is a pure function of each message's content, so resolved prefixes
// stay byte-stable across calls and turns (provider prefix caches keep
// working), and the durable log is untouched — only the transmitted bytes
// change.

export interface ElisionPolicy {
    toolResults: boolean;
    toolResultThresholdChars: number;
    images: boolean;
    middlePaneContent: boolean;
    // The agent has read_tool_result (tool-results.ts), so a trimmed
    // result's note points at it. Without it the note says to call the tool
    // again, which is wrong for a tool that changes something or waits
    // (the space agent's wait_for_reply would sit waiting for a new reply;
    // Hermes's pointer says the same: "do NOT re-request the same data"),
    // so a host sets this once its agents have the tool (2026-12-17).
    toolResultsReadable?: boolean;
    // Which earlier results are trimmed. Absent, every one over the
    // threshold is, as soon as its turn ends: the desktop's rule since
    // before the loop was shared. Set, only those that have aged out of this
    // window are (clearedToolResults below).
    toolResultWindow?: ToolResultWindow;
}

// opencode's rule for old tool results (its `prune`, v1.0 to v1.4), which
// Harbor's space agent follows (2026-12-18, "rowboat harness" in rowboat,
// Arjun: "why not just match hermes (or opencode)?"). The threshold rule
// trimmed a result the moment its turn ended, so the agent re-read what it
// had read one turn before; no other harness does that.
//   - the results of the last `protectTurns` turns are never touched,
//   - of older ones, the newest `protectTokens` of output stay whole,
//   - the rest are cleared only when that frees more than `minimumTokens`,
//     so clearing comes in batches and the bytes sent, which a provider's
//     prefix cache keys on, change that seldom.
// Hermes keeps every result whole until it compacts, and shrinks old ones
// as compaction's first step; that is the shape to move to once this loop
// compacts (plans/harness-context-and-memory.md rows 7 and 8).
export interface ToolResultWindow {
    protectTurns: number;
    protectTokens: number;
    minimumTokens: number;
}

// opencode's own numbers: PRUNE_PROTECT, PRUNE_MINIMUM, and its `turns < 2`.
export const OPENCODE_TOOL_RESULT_WINDOW: ToolResultWindow = {
    protectTurns: 2,
    protectTokens: 40_000,
    minimumTokens: 20_000,
};

// opencode's Token.estimate: four characters to a token.
const estimateTokens = (text: string): number => Math.round(text.length / 4);

/**
 * The tool results a window has cleared, as indexes into `messages` (the
 * turns before the one about to run, oldest first).
 *
 * opencode runs its prune after each turn and marks what it clears, so a
 * cleared result stays cleared and the next prune counts only what is newer.
 * Nothing is marked here: the same marks are worked out by replaying that
 * prune after each turn in order. The answer for the first N turns is then
 * a function of those turns alone, and a longer conversation only adds to
 * it, so the bytes sent for an earlier stretch never change twice.
 */
export function clearedToolResults(
    messages: Array<z.infer<typeof ConversationMessage>>,
    window: ToolResultWindow,
): Set<number> {
    const cleared = new Set<number>();
    // A turn starts at each user message, as opencode counts them.
    const turnStarts: number[] = [];
    messages.forEach((message, index) => {
        if (message.role === "user") {
            turnStarts.push(index);
        }
    });
    for (let turn = 0; turn < turnStarts.length; turn++) {
        // After this turn: everything from the start of the oldest
        // protected turn on is left alone.
        const protectedFrom = turnStarts[turn - (window.protectTurns - 1)];
        if (protectedFrom === undefined) {
            continue;
        }
        let total = 0;
        let freed = 0;
        const candidates: number[] = [];
        for (let index = protectedFrom - 1; index >= 0; index--) {
            const message = messages[index];
            if (message?.role !== "tool") {
                continue;
            }
            if (cleared.has(index)) {
                break;
            }
            const estimate = estimateTokens(message.content);
            total += estimate;
            if (total > window.protectTokens) {
                freed += estimate;
                candidates.push(index);
            }
        }
        if (freed > window.minimumTokens) {
            for (const index of candidates) {
                cleared.add(index);
            }
        }
    }
    return cleared;
}

// Threshold rationale: ~2,500 chars ≈ 600 tokens. Observed sessions show
// skill bodies at ~5k chars are the most common oversized result, so 10k
// would replay them forever; the head preview plus re-run hint makes the
// lower cut safe. Tunable on the desktop via config/context.json.
export const DEFAULT_ELISION_POLICY: ElisionPolicy = {
    toolResults: true,
    toolResultThresholdChars: 2_500,
    images: true,
    middlePaneContent: true,
};

// Notes smaller than this stay verbatim in history: below the floor the
// placeholder saves nothing and a short note may carry useful context.
const MIDDLE_PANE_CONTENT_FLOOR_CHARS = 500;

// Head of an elided tool result kept verbatim ahead of the placeholder.
const TOOL_RESULT_PREVIEW_CHARS = 400;

export function elideHistoricToolResults(
    messages: Array<z.infer<typeof ConversationMessage>>,
    thresholdChars: number,
    readable = false,
    window?: ToolResultWindow,
): Array<z.infer<typeof ConversationMessage>> {
    // With a window, only what it has cleared is trimmed. A cleared result
    // at or under the threshold stays as it is: the preview and its note
    // would be no shorter (opencode swaps in a fixed line whatever the size).
    const cleared = window ? clearedToolResults(messages, window) : undefined;
    return messages.map((message, index) => {
        if (
            message.role !== "tool" ||
            message.content.length <= thresholdChars ||
            (cleared !== undefined && !cleared.has(index))
        ) {
            return message;
        }
        // Keep a head preview so the model knows what it is declining to
        // re-fetch (a skill body reads very differently from a web page).
        // Capped at the threshold so tiny thresholds still shrink content.
        const preview = message.content.slice(
            0,
            Math.min(TOOL_RESULT_PREVIEW_CHARS, thresholdChars),
        );
        const how = readable
            ? `Read it with ${READ_TOOL_RESULT_TOOL_NAME} (toolCallId "${message.toolCallId}") if you need the full output now; do not call ${message.toolName} again to get it.`
            : "Call the tool again if you need the full output now.";
        return {
            ...message,
            content: `${preview}\n[Rest of tool result elided to save context: "${message.toolName}" returned ${message.content.length} characters in an earlier turn. ${how}]`,
        };
    });
}

export function elideHistoricImages(
    messages: Array<z.infer<typeof ConversationMessage>>,
): Array<z.infer<typeof ConversationMessage>> {
    return messages.map((message) => {
        if (message.role !== "user" || typeof message.content === "string") {
            return message;
        }
        const images = message.content.filter((part) => part.type === "image");
        if (images.length === 0) {
            return message;
        }
        const camera = images.filter((part) => part.source !== "screen").length;
        const screen = images.length - camera;
        const kinds = [
            ...(camera > 0 ? [`${camera} webcam frame${camera === 1 ? "" : "s"}`] : []),
            ...(screen > 0 ? [`${screen} screen-share frame${screen === 1 ? "" : "s"}`] : []),
        ].join(" and ");
        return {
            ...message,
            content: [
                ...message.content.filter((part) => part.type !== "image"),
                {
                    type: "text" as const,
                    text: `[Omitted from history to save context: ${kinds} captured while this message was composed. The assistant saw them when responding to this message.]`,
                },
            ],
        };
    });
}

export function elideHistoricMiddlePaneContent(
    messages: Array<z.infer<typeof ConversationMessage>>,
): Array<z.infer<typeof ConversationMessage>> {
    return messages.map((message) => {
        if (message.role !== "user") {
            return message;
        }
        const middlePane = message.userMessageContext?.middlePane;
        if (
            !middlePane ||
            middlePane.kind !== "note" ||
            middlePane.content.length <= MIDDLE_PANE_CONTENT_FLOOR_CHARS
        ) {
            return message;
        }
        return {
            ...message,
            userMessageContext: {
                ...message.userMessageContext,
                middlePane: {
                    ...middlePane,
                    content: `[Note content (${middlePane.content.length} characters) omitted from history to save context. This snapshot is stale; read the file at the path above if its content is needed now.]`,
                },
            },
        };
    });
}

// IContextResolver decorator: applies the elision policy to the materialized
// cross-turn prefix. Agent snapshot resolution is delegated untouched.
// loadPolicy is called on every resolve, so a host whose policy is a file
// applies an edit to the next turn without a restart.
export class ElidingContextResolver implements IContextResolver {
    private readonly inner: IContextResolver;
    private readonly loadPolicy: () => ElisionPolicy;

    constructor({
        inner,
        loadPolicy,
    }: {
        inner: IContextResolver;
        loadPolicy?: () => ElisionPolicy;
    }) {
        this.inner = inner;
        this.loadPolicy = loadPolicy ?? (() => DEFAULT_ELISION_POLICY);
    }

    async resolve(
        context: z.infer<typeof TurnContext>,
        currentModel: z.infer<typeof ModelDescriptor>,
    ): Promise<Array<z.infer<typeof ConversationMessage>>> {
        let prefix = await this.inner.resolve(context, currentModel);
        const policy = this.loadPolicy();
        if (policy.toolResults) {
            prefix = elideHistoricToolResults(
                prefix,
                policy.toolResultThresholdChars,
                policy.toolResultsReadable === true,
                policy.toolResultWindow,
            );
        }
        if (policy.images) {
            prefix = elideHistoricImages(prefix);
        }
        if (policy.middlePaneContent) {
            prefix = elideHistoricMiddlePaneContent(prefix);
        }
        return prefix;
    }

    resolveAgent(
        resolved: z.infer<typeof ResolvedAgentSnapshot>,
    ): Promise<z.infer<typeof ResolvedAgent>> {
        return this.inner.resolveAgent(resolved);
    }
}
