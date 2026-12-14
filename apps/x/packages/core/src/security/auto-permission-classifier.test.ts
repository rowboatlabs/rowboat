import type { ModelMessage } from "ai";
import { describe, expect, it } from "vitest";
import { recentContext } from "./auto-permission-classifier.js";

function toolRound(i: number): ModelMessage[] {
    return [
        { role: "assistant", content: [{ type: "tool-call", toolCallId: `tc-${i}`, toolName: "search_space", input: { query: `q${i}` } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: `tc-${i}`, toolName: "search_space", output: { type: "json", value: { messages: [] } } }] },
    ];
}

describe("recentContext", () => {
    it("keeps the user's request when a long turn has pushed it out of the recent window", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "@rowboat answer this and reply in the thread" },
            ...Array.from({ length: 6 }, (_, i) => toolRound(i)).flat(),
        ];
        const context = recentContext(messages) as Array<{ role: string; content: string; note?: string }>;

        expect(context).toHaveLength(9);
        expect(context[0]).toMatchObject({ role: "user", content: "@rowboat answer this and reply in the thread" });
        expect(context[0].note).toBeDefined();
        expect(context.slice(1).every((entry) => entry.role !== "user")).toBe(true);
    });

    it("adds nothing when the request is still among the recent messages", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "list my downloads" },
            ...toolRound(0),
        ];
        const context = recentContext(messages) as Array<{ note?: string }>;

        expect(context).toHaveLength(3);
        expect(context.some((entry) => entry.note)).toBe(false);
    });

    it("uses the latest request in a multi-turn conversation", () => {
        const messages: ModelMessage[] = [
            { role: "user", content: "first ask" },
            { role: "assistant", content: "done" },
            { role: "user", content: "second ask" },
            ...Array.from({ length: 5 }, (_, i) => toolRound(i)).flat(),
        ];
        const context = recentContext(messages) as Array<{ content: string }>;

        expect(context[0].content).toBe("second ask");
        expect(context.filter((entry) => entry.content === "first ask")).toHaveLength(0);
    });
});
