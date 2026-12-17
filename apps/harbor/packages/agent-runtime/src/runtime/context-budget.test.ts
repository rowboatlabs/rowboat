import type { z } from "zod";
import { describe, expect, it } from "vitest";
import type { ConversationMessage } from "../turns.js";
import {
    CLEARED_NOTE,
    CLEAR_ABOVE,
    CLEAR_DOWN_TO,
    DEFAULT_CONTEXT_WINDOW,
    MAX_RESULT_SHARE,
    fitToolResults,
} from "./context-budget.js";

type Message = z.infer<typeof ConversationMessage>;

const OVERHEAD_CHARS = 30_000;
const ask: Message = { role: "user", content: "who is duplicating work?" };
const call = (id: string): Message => ({
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: id, toolName: "read_stream", arguments: {} }],
});
const result = (id: string, content: string): Message => ({ role: "tool", toolCallId: id, toolName: "read_stream", content });
const text = (m: Message) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content));
const tools = (messages: Message[]) => messages.filter((m) => m.role === "tool");
const cleared = (m: Message) => text(m) === CLEARED_NOTE;
// What a provider would report for these messages, at the budget's own rate.
const tokens = (messages: Message[]) => Math.ceil((OVERHEAD_CHARS + messages.reduce((sum, m) => sum + text(m).length, 0)) / 3);

/** Segment 0 is the ask; segment k is call k-1's message and its result. */
function conversation(rounds: number, resultChars: number): Message[][] {
    const segments: Message[][] = [[ask]];
    for (let i = 0; i < rounds; i++) segments.push([call(`c${i}`), result(`c${i}`, "x".repeat(resultChars))]);
    return segments;
}

/** Drive a turn the way the loop does: each call sees the usage the ones before it reported. */
function run(segments: Message[][], contextWindow?: number): Message[][] {
    const reportedInputTokens: number[] = [];
    const sent: Message[][] = [];
    for (let n = 0; n < segments.length; n++) {
        const messages = fitToolResults({ segments: segments.slice(0, n + 1), reportedInputTokens, contextWindow, overheadChars: OVERHEAD_CHARS });
        sent.push(messages);
        reportedInputTokens.push(tokens(messages));
    }
    return sent;
}

describe("fitToolResults", () => {
    it("leaves a turn that stays under the threshold untouched", () => {
        const segments = conversation(10, 20_000);
        expect(run(segments).at(-1)).toEqual(segments.flat());
    });

    it("caps one oversized result to its head and tail with a note", () => {
        const max = DEFAULT_CONTEXT_WINDOW * MAX_RESULT_SHARE * 3;
        const big = result("a", `HEAD${"x".repeat(max * 3)}TAIL`);
        const capped = text(fitToolResults({ segments: [[ask], [call("a"), big]], reportedInputTokens: [10_000], overheadChars: OVERHEAD_CHARS })[2]!);
        expect(capped.startsWith("HEAD")).toBe(true);
        expect(capped.endsWith("TAIL")).toBe(true);
        expect(capped).toContain("characters omitted from the middle of this tool result");
        expect(capped.length).toBeLessThan(max + 200);
    });

    it("keeps every call inside the window, clearing the oldest results a batch at a time", () => {
        const segments = conversation(60, 30_000);
        const sent = run(segments);

        for (const messages of sent) expect(tokens(messages)).toBeLessThan(DEFAULT_CONTEXT_WINDOW);
        const clearedAt = sent.map((messages) => tools(messages).filter(cleared).length);
        // Only ever more, oldest first, never the newest.
        for (let n = 1; n < sent.length; n++) expect(clearedAt[n]!).toBeGreaterThanOrEqual(clearedAt[n - 1]!);
        for (const messages of sent) {
            const results = tools(messages);
            const kept = results.findIndex((m) => !cleared(m));
            expect(results.slice(kept).some(cleared)).toBe(false);
            if (results.length > 0) expect(cleared(results.at(-1)!)).toBe(false);
        }
        // A clearing brings the prompt down near the lower mark, so the next one is many calls away.
        const clearings = clearedAt.filter((count, n) => n > 0 && count > clearedAt[n - 1]!).length;
        expect(clearings).toBeGreaterThan(0);
        expect(clearings).toBeLessThanOrEqual(sent.length / 4);
        const first = clearedAt.findIndex((count) => count > 0);
        expect(tokens(sent[first]!)).toBeLessThanOrEqual(DEFAULT_CONTEXT_WINDOW * (CLEAR_DOWN_TO + 0.1));
        expect(tokens(sent[first - 1]!)).toBeLessThanOrEqual(DEFAULT_CONTEXT_WINDOW * CLEAR_ABOVE);
        // Nothing but tool results changes.
        const last = sent.at(-1)!;
        expect(last.filter((m) => m.role !== "tool")).toEqual(segments.flat().filter((m) => m.role !== "tool"));
    });

    it("keeps the prefix a provider cached the same between clearings", () => {
        const sent = run(conversation(60, 30_000));
        for (let n = 1; n < sent.length; n++) {
            const before = tools(sent[n - 1]!).filter(cleared).length;
            const after = tools(sent[n]!).filter(cleared).length;
            if (after === before) expect(sent[n]!.slice(0, sent[n - 1]!.length)).toEqual(sent[n - 1]);
        }
    });

    it("uses the window stored on the turn", () => {
        const segments = conversation(60, 30_000);
        expect(run(segments, 1_000_000).at(-1)).toEqual(segments.flat());
    });

    it("estimates from the text when no call has reported usage yet", () => {
        // A long cross-turn prefix arriving at the first call of a turn.
        const prefix = conversation(40, 30_000).flat();
        const fitted = fitToolResults({ segments: [[...prefix, ask]], reportedInputTokens: [], overheadChars: OVERHEAD_CHARS });
        expect(tools(fitted).some(cleared)).toBe(true);
        expect(tokens(fitted)).toBeLessThanOrEqual(DEFAULT_CONTEXT_WINDOW * (CLEAR_DOWN_TO + 0.1));
        expect(cleared(tools(fitted).at(-1)!)).toBe(false);
    });

    it("clears within the newest batch when one call's results alone overflow, keeping the last", () => {
        const batch: Message[] = [call("c")];
        for (let i = 0; i < 20; i++) batch.push(result(`r${i}`, "x".repeat(50_000)));
        const fitted = fitToolResults({ segments: [[ask], batch], reportedInputTokens: [12_000], overheadChars: OVERHEAD_CHARS });
        expect(tokens(fitted)).toBeLessThan(DEFAULT_CONTEXT_WINDOW);
        expect(cleared(tools(fitted)[0]!)).toBe(true);
        expect(cleared(tools(fitted).at(-1)!)).toBe(false);
    });
});
