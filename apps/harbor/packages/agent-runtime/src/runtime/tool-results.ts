import { z } from "zod";
import {
    type ConversationMessage,
    type ToolDescriptor,
    type ToolResultData,
    reduceTurn,
    toolResultContent,
} from "../turns.js";
import type { ITurnRepo } from "./repo.js";

// What a tool result costs in context, and how the model gets the rest
// (2026-12-17, "rowboat harness" in rowboat, plans/harness-context-and-memory.md
// row 1). Until now a result went to the model whole on every call of its
// turn, whatever its size: one large file or page could fill the window and
// fail the turn.
//
// The shape is the one pi, opencode, Hermes and Claude Code share (Arjun:
// "make sure this matches or is taking heavy inspiration from other popular
// harnesses"): a result over a limit is sent cut, with a note saying what is
// left out and where the whole of it is kept, and the model pages through
// the rest. What each number and rule is taken from is said where it is
// set. Two things are ours:
//   - They save the full output to a file and the model reads it with its
//     file tool. Our turn log already keeps every result in full, so nothing
//     is written anywhere: read_tool_result pages the stored result by its
//     toolCallId. The same tool reads a result that context-elision.ts
//     trimmed from an earlier turn.
//   - They page by line, because their file is text. Our results are often
//     one line of JSON, so a page is addressed by character and cut at a
//     line break when there is one.
//
// The cap is a pure function of each message and constants, so composed
// requests stay byte-stable across the calls of a turn and provider prefix
// caches keep working.

// The one name the tool has in every host: the notes written into context
// name it, and composeModelRequest looks for it to decide whether to cap.
export const READ_TOOL_RESULT_TOOL_NAME = "read_tool_result";

// pi's DEFAULT_MAX_LINES / DEFAULT_MAX_BYTES and opencode's MAX_LINES /
// MAX_BYTES: 2,000 lines or 50 KiB, whichever comes first. Counted in
// characters here, which is what a stored result is measured in.
export const TOOL_RESULT_MAX_LINES = 2_000;
export const TOOL_RESULT_MAX_CHARS = 50 * 1024;

// What is kept of a result over the limit: its head and its tail, the
// middle left out. pi keeps the head of a file read and the tail of a
// command's output, each tool cutting its own; this cap is the loop's and
// does not know the tool, so it keeps both ends of everything, as Codex
// does (truncate_middle). The tail matters for more than commands: a thread
// is read oldest first, so its newest messages come last. A fifth of the
// room goes to the tail.
const HEAD_SHARE = 0.8;
const HEAD_CHARS = TOOL_RESULT_MAX_CHARS * HEAD_SHARE;
const HEAD_LINES = TOOL_RESULT_MAX_LINES * HEAD_SHARE;
const TAIL_CHARS = TOOL_RESULT_MAX_CHARS - HEAD_CHARS;
const TAIL_LINES = TOOL_RESULT_MAX_LINES - HEAD_LINES;

// One page of read_tool_result: as much as a capped result shows. A page is
// never itself cut (capToolResults passes this tool's results through), as
// Hermes pins read_file's threshold to infinity "to prevent infinite
// persist->read->persist loops".
const READ_PAGE_CHARS = 50_000;

/** Whether an agent with these tools can read a stored result, and so may be sent a capped one. */
export function canReadToolResults(
    tools: Array<z.infer<typeof ToolDescriptor>>,
): boolean {
    return tools.some((tool) => tool.name === READ_TOOL_RESULT_TOOL_NAME);
}

// Where a view of `text` from `start` ends: after `maxLines` lines or
// `maxChars` characters, whichever comes first. A cut made by the character
// limit moves back to the last line break when that keeps more than half
// the view (Hermes's generate_preview); a result that is one long line is
// cut where the limit falls.
function viewEnd(
    text: string,
    start: number,
    maxChars: number,
    maxLines: number = TOOL_RESULT_MAX_LINES,
): number {
    const limit = Math.min(text.length, start + maxChars);
    let lines = 0;
    let at = start;
    while (lines < maxLines) {
        const lineBreak = text.indexOf("\n", at);
        if (lineBreak < 0 || lineBreak >= limit) {
            break;
        }
        lines += 1;
        at = lineBreak + 1;
    }
    if (lines === maxLines) {
        return at;
    }
    if (limit === text.length) {
        return limit;
    }
    const lastBreak = text.lastIndexOf("\n", limit - 1);
    return lastBreak >= start + (limit - start) / 2 ? lastBreak + 1 : limit;
}

// Where the kept tail of `text` starts, no earlier than `floor`: the last
// TAIL_LINES lines or TAIL_CHARS characters, whichever is less. The mirror
// of viewEnd: a cut made by the character limit moves forward to the next
// line's start when that keeps more than half.
function tailStart(text: string, floor: number): number {
    const limit = Math.max(floor, text.length - TAIL_CHARS);
    let lines = 0;
    let at = text.length;
    while (lines < TAIL_LINES) {
        // The break that ends the line before `at`; a break at the very end
        // of the text ends the last line and starts none.
        const lineBreak = text.lastIndexOf("\n", at - 2);
        if (lineBreak < limit) {
            break;
        }
        lines += 1;
        at = lineBreak + 1;
    }
    if (lines === TAIL_LINES) {
        return at;
    }
    const nextBreak = text.indexOf("\n", limit);
    return nextBreak >= 0 && nextBreak + 1 <= limit + (text.length - limit) / 2
        ? nextBreak + 1
        : limit;
}

// A note follows what it is about on a line of its own, with no blank line
// between when the text was cut at a line break.
function onOwnLine(text: string): string {
    return text === "" || text.endsWith("\n") ? text : `${text}\n`;
}

function countLines(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    let lines = 0;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) {
        lines += 1;
    }
    return text.endsWith("\n") ? lines : lines + 1;
}

/**
 * Cuts each tool result over the limit to its head and tail, with a note
 * between them saying what is left out and how to read it. Only for an
 * agent that has read_tool_result: a result is never cut for an agent with
 * no way to read the rest.
 *
 * The note says which lines are missing, as opencode's marker says which
 * are shown, and carries Hermes's warning not to ask the tool for the same
 * data again: the call may have changed something, or cost something, the
 * first time.
 */
export function capToolResults(
    messages: Array<z.infer<typeof ConversationMessage>>,
): Array<z.infer<typeof ConversationMessage>> {
    return messages.map((message) => {
        if (
            message.role !== "tool" ||
            message.toolName === READ_TOOL_RESULT_TOOL_NAME
        ) {
            return message;
        }
        const text = message.content;
        if (viewEnd(text, 0, TOOL_RESULT_MAX_CHARS) === text.length) {
            return message;
        }
        const headEnd = viewEnd(text, 0, HEAD_CHARS, HEAD_LINES);
        const tailAt = tailStart(text, headEnd);
        const head = text.slice(0, headEnd);
        const tail = text.slice(tailAt);
        // Lines are named when both cuts fell on line breaks; a result that
        // is mostly one long line (JSON) is told in characters.
        const wholeLines =
            head.endsWith("\n") && text.charAt(tailAt - 1) === "\n";
        const omitted = wholeLines
            ? `Lines ${countLines(head) + 1}-${countLines(text) - countLines(tail)} of ${countLines(text)} (${tailAt - headEnd} of ${text.length} characters)`
            : `${tailAt - headEnd} of this result's ${text.length} characters`;
        return {
            ...message,
            content:
                onOwnLine(head) +
                `[${omitted} are left out here to save context. The full result is stored: read them with ${READ_TOOL_RESULT_TOOL_NAME} ` +
                `(toolCallId "${message.toolCallId}", offset ${headEnd}). Do not call ${message.toolName} again to get them.]\n` +
                tail,
        };
    });
}

export const READ_TOOL_RESULT_DESCRIPTION =
    "Read the stored output of an earlier tool call in this conversation, a page at a time. " +
    "Use it when a tool result in your context says part of it was left out or elided: " +
    "pass the toolCallId that note gives, and the offset if it gives one. " +
    `A page is up to ${TOOL_RESULT_MAX_LINES} lines or ${READ_PAGE_CHARS} characters from \`offset\` (0 is the start), and ends by saying where the next begins. ` +
    "It returns what the tool returned then; it does not run the tool again.";

export const ReadToolResultInput = z.object({
    toolCallId: z
        .string()
        .min(1)
        .max(256)
        .describe("The id of the tool call whose result to read, as given in the note."),
    offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("The character to start from. Default 0."),
    limit: z
        .number()
        .int()
        .min(1)
        .max(READ_PAGE_CHARS)
        .optional()
        .describe(`The most characters to return. Default and most ${READ_PAGE_CHARS}.`),
});

/**
 * read_tool_result's work: finds the call in the running turn, else in the
 * turns its context refers to, newest first, and returns one page of what
 * the model would have been sent uncut. A host wraps this as a tool named
 * READ_TOOL_RESULT_TOOL_NAME with its own turn store. The footer is pi's
 * read ("Use offset=N to continue").
 */
export async function readToolResult(
    turnRepo: ITurnRepo,
    turnId: string,
    input: z.infer<typeof ReadToolResultInput>,
    // The last turns of chains a compaction replaced (compaction.ts,
    // 2026-12-23), newest first. A message kept through a compaction may
    // carry a note about a result from before it, and the running turn's
    // own chain now starts at the compaction.
    earlier: readonly string[] = [],
): Promise<z.infer<typeof ToolResultData>> {
    let found: Awaited<ReturnType<typeof findToolResult>>;
    for (const head of [turnId, ...earlier]) {
        found = await findToolResult(turnRepo, head, input.toolCallId);
        if (found) {
            break;
        }
    }
    if (!found) {
        return {
            output: `No stored result for toolCallId "${input.toolCallId}" in this conversation. Use the id exactly as the note gives it.`,
            isError: true,
        };
    }
    const { toolName, content } = found;
    const offset = Math.min(input.offset ?? 0, content.length);
    const end = viewEnd(
        content,
        offset,
        Math.min(input.limit ?? READ_PAGE_CHARS, READ_PAGE_CHARS),
    );
    const where = `characters ${offset}-${end} of ${content.length}`;
    return {
        output:
            `[${toolName} result, ${where}]\n` +
            onOwnLine(content.slice(offset, end)) +
            (end < content.length
                ? `[Showing ${where}. Use offset=${end} to continue.]`
                : "[End of the result.]"),
        isError: false,
    };
}

async function findToolResult(
    turnRepo: ITurnRepo,
    turnId: string,
    toolCallId: string,
): Promise<{ toolName: string; content: string } | undefined> {
    // The same walk as the context resolver's: down the reference chain to
    // its inline base. A turn that is gone ends the search; the model is
    // told there is no such result.
    const visited = new Set<string>();
    let current: string | undefined = turnId;
    while (current !== undefined && !visited.has(current)) {
        visited.add(current);
        let state;
        try {
            state = reduceTurn(await turnRepo.read(current));
        } catch {
            return undefined;
        }
        const call = state.toolCalls.find(
            (tc) => tc.toolCallId === toolCallId && tc.result,
        );
        if (call?.result) {
            return {
                toolName: call.toolName,
                content: toolResultContent(call.result),
            };
        }
        const context = state.definition.context;
        current = Array.isArray(context) ? undefined : context.previousTurnId;
    }
    return undefined;
}
