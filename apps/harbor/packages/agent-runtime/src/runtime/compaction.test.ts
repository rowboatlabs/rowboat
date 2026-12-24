import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ConversationMessage } from "../turns.js";
import {
    DEFAULT_COMPACTION_SETTINGS,
    contextTokens,
    estimateTokens,
    findCutPoint,
    prepareCompaction,
    readSummary,
    serializeConversation,
    shouldCompact,
    summarize,
    summaryMessage,
} from "./compaction.js";

type Msg = z.infer<typeof ConversationMessage>;

const user = (text: string): Msg => ({ role: "user", content: text });
const said = (text: string): Msg => ({ role: "assistant", content: text });
const called = (id: string, toolName: string, args: Record<string, unknown> = {}): Msg => ({
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: id, toolName, arguments: args }],
});
const result = (id: string, chars: number, toolName = "read"): Msg => ({
    role: "tool",
    content: "r".repeat(chars),
    toolCallId: id,
    toolName,
});
// A request of about `tokens` tokens: a question, a call, its result, an answer.
const request = (n: number, tokens: number): Msg[] => [
    user(`question ${n}`),
    called(`c${n}`, "read", { path: `f${n}.md` }),
    result(`c${n}`, tokens * 4),
    said(`answer ${n}`),
];
const keep = (tokens: number) => ({ ...DEFAULT_COMPACTION_SETTINGS, keepRecentTokens: tokens });

describe("the trigger", () => {
    it("is pi's: the context last reported is over the window less 16,384", () => {
        expect(DEFAULT_COMPACTION_SETTINGS).toEqual({ reserveTokens: 16_384, keepRecentTokens: 20_000 });
        expect(shouldCompact(183_616, 200_000)).toBe(false);
        expect(shouldCompact(183_617, 200_000)).toBe(true);
    });

    it("reads the context from a call's usage: its total, else its input and what it wrote", () => {
        expect(contextTokens({ inputTokens: 50_000, outputTokens: 400, totalTokens: 50_400 })).toBe(50_400);
        expect(contextTokens({ inputTokens: 50_000, outputTokens: 400, cachedInputTokens: 48_000 })).toBe(50_400);
        expect(contextTokens({ inputTokens: 50_000 })).toBe(50_000);
        expect(contextTokens({})).toBeUndefined();
        expect(contextTokens(undefined)).toBeUndefined();
    });

    it("estimates a message at four characters to a token, a call by its name and arguments", () => {
        expect(estimateTokens(user("x".repeat(401)))).toBe(101);
        expect(estimateTokens(result("c", 8_000))).toBe(2_000);
        expect(estimateTokens(called("c", "read", { path: "a.md" }))).toBe(Math.ceil(("read".length + '{"path":"a.md"}'.length) / 4));
    });
});

describe("the cut", () => {
    it("falls where the walk back passes what is kept, at the nearest message a cut may fall on", () => {
        const messages = [...request(1, 3_000), ...request(2, 3_000), ...request(3, 3_000)];
        // Walking back: request 3 is about 3,010 tokens, request 2 passes 5,000 at its result.
        // The nearest place at or after that result is request 2's answer.
        expect(findCutPoint(messages, 5_000)).toBe(7);
        const plan = prepareCompaction(messages, keep(5_000))!;
        // The cut is inside request 2, so it is split: request 1 is history, request 2's start is its prefix.
        expect(plan.isSplitTurn).toBe(true);
        expect(plan.messagesToSummarize).toEqual(request(1, 3_000));
        expect(plan.turnPrefixMessages).toEqual(request(2, 3_000).slice(0, 3));
        expect(plan.kept).toEqual([said("answer 2"), ...request(3, 3_000)]);
    });

    it("lands on a user message when the budget runs out there", () => {
        const messages = [...request(1, 3_000), user("x".repeat(8_000)), said("ok")];
        const plan = prepareCompaction(messages, keep(1_500))!;
        expect(plan.isSplitTurn).toBe(false);
        expect(plan.messagesToSummarize).toEqual(request(1, 3_000));
        expect(plan.kept).toEqual(messages.slice(4));
    });

    it("never falls at a tool result: results that alone pass the budget keep the call that asked for them", () => {
        const messages = [user("go"), called("a", "read"), result("a", 40_000), result("a2", 40_000)];
        expect(findCutPoint(messages, 5_000)).toBe(1);
        const plan = prepareCompaction(messages, keep(5_000))!;
        expect(plan.isSplitTurn).toBe(true);
        expect(plan.messagesToSummarize).toEqual([]);
        expect(plan.turnPrefixMessages).toEqual([user("go")]);
        expect(plan.kept[0]).toEqual(called("a", "read"));
    });

    it("plans nothing when everything fits in what is kept", () => {
        expect(prepareCompaction([...request(1, 100), ...request(2, 100)])).toBeUndefined();
        expect(prepareCompaction([])).toBeUndefined();
    });

    it("sets an earlier summary aside to be updated, and cuts in what follows it", () => {
        const messages = [summaryMessage("## Goal\nShip it"), ...request(1, 3_000), user("x".repeat(8_000)), said("ok")];
        const plan = prepareCompaction(messages, keep(1_500))!;
        expect(plan.previousSummary).toBe("## Goal\nShip it");
        expect(plan.messagesToSummarize).toEqual(request(1, 3_000));
        expect(plan.kept).toEqual(messages.slice(5));
        // With nothing new to summarize, the earlier summary alone is no reason to compact.
        expect(prepareCompaction([summaryMessage("## Goal\nShip it"), ...request(1, 100)])).toBeUndefined();
    });
});

describe("the summary message", () => {
    it("is a user message that says what it is, and reads back", () => {
        const message = summaryMessage("## Goal\nShip it");
        expect(message).toEqual({
            role: "user",
            content: "The conversation history before this point was compacted into the following summary:\n\n<summary>\n## Goal\nShip it\n</summary>",
        });
        expect(readSummary(message)).toBe("## Goal\nShip it");
        expect(readSummary(user("hello"))).toBeUndefined();
        expect(readSummary(said("x"))).toBeUndefined();
    });
});

describe("what the summarizer reads", () => {
    it("is the conversation as text: what was said, called and returned, a long result clipped, reasoning left out", () => {
        const text = serializeConversation([
            user("read the plan"),
            { role: "assistant", content: [{ type: "reasoning", text: "thinking" }, { type: "text", text: "On it." }, { type: "tool-call", toolCallId: "c1", toolName: "file_read", arguments: { path: "plan.md", offset: 1 } }] },
            result("c1", 2_500),
            said("Done."),
        ]);
        expect(text).toBe(
            [
                "[User]: read the plan",
                "[Assistant]: On it.",
                '[Assistant tool calls]: file_read(path="plan.md", offset=1)',
                `[Tool result]: ${"r".repeat(2_000)}\n\n[... 500 more characters truncated]`,
                "[Assistant]: Done.",
            ].join("\n\n"),
        );
    });
});

describe("summarize", () => {
    const signal = new AbortController().signal;
    const recording = (answers: string[]) => {
        const prompts: string[] = [];
        return { prompts, summarize: async ({ systemPrompt, prompt }: { systemPrompt: string; prompt: string }) => {
            expect(systemPrompt).toContain("Do NOT continue the conversation");
            prompts.push(prompt);
            return answers.shift()!;
        } };
    };

    it("asks once for a first summary, with the conversation in tags and the format after it", async () => {
        const model = recording(["## Goal\nA"]);
        const plan = prepareCompaction([...request(1, 3_000), user("x".repeat(8_000)), said("ok")], keep(1_500))!;
        expect(await summarize(plan, { summarize: model.summarize, signal })).toBe("## Goal\nA");
        expect(model.prompts).toHaveLength(1);
        expect(model.prompts[0]!.startsWith("<conversation>\n[User]: question 1\n\n")).toBe(true);
        expect(model.prompts[0]).toContain("</conversation>\n\nThe messages above are a conversation to summarize.");
        for (const heading of ["## Goal", "## Constraints & Preferences", "### Done", "### In Progress", "### Blocked", "## Key Decisions", "## Next Steps", "## Critical Context"]) {
            expect(model.prompts[0]).toContain(heading);
        }
    });

    it("updates an earlier summary and does not write afresh", async () => {
        const model = recording(["## Goal\nA and B"]);
        const plan = prepareCompaction([summaryMessage("## Goal\nA"), ...request(1, 3_000), user("x".repeat(8_000)), said("ok")], keep(1_500))!;
        expect(await summarize(plan, { summarize: model.summarize, signal })).toBe("## Goal\nA and B");
        expect(model.prompts[0]).toContain("<previous-summary>\n## Goal\nA\n</previous-summary>\n\nThe messages above are NEW messages");
        expect(model.prompts[0]).toContain("KEEP everything in the previous summary that still holds");
    });

    it("for a split request, asks a second time for its earlier part and joins the two as pi does", async () => {
        const model = recording(["## Goal\nA", "## Original Request\nRead two files"]);
        const plan = prepareCompaction([...request(1, 3_000), ...request(2, 3_000), ...request(3, 3_000)], keep(5_000))!;
        expect(await summarize(plan, { summarize: model.summarize, signal })).toBe(
            "## Goal\nA\n\n---\n\n**Turn Context (split turn):**\n\n## Original Request\nRead two files",
        );
        expect(model.prompts[1]).toContain("[User]: question 2");
        expect(model.prompts[1]).toContain("the earlier part of a request that is still being worked on");
    });

    it("with no history before a split request, starts from the earlier summary or from none", async () => {
        const plan = prepareCompaction([user("go"), called("a", "read"), result("a", 40_000), result("a2", 40_000)], keep(5_000))!;
        const model = recording(["## Original Request\ngo"]);
        expect(await summarize(plan, { summarize: model.summarize, signal })).toBe("No prior history.\n\n---\n\n**Turn Context (split turn):**\n\n## Original Request\ngo");
        expect(model.prompts).toHaveLength(1);
    });

    it("lists the files read and changed under the summary, carried over from the one before", async () => {
        const fileOf = (toolName: string, args: unknown) => {
            const path = (args as { path?: string }).path;
            return path ? { path, change: toolName === "write" } : undefined;
        };
        const first = await summarize(
            prepareCompaction([user("a"), called("1", "read", { path: "b.md" }), result("1", 4_000), called("2", "write", { path: "a.md" }), result("2", 40), called("3", "read", { path: "a.md" }), result("3", 4_000), said("ok"), user("x".repeat(8_000))], keep(1_500))!,
            { summarize: recording(["## Goal\nA"]).summarize, signal, fileOf },
        );
        expect(first).toBe("## Goal\nA\n\n<read-files>\nb.md\n</read-files>\n\n<modified-files>\na.md\n</modified-files>");
        // The next pass is shown the earlier summary without its lists, and writes them again with what is new.
        const model = recording(["## Goal\nA2"]);
        const second = await summarize(
            prepareCompaction([summaryMessage(first), user("b"), called("4", "write", { path: "b.md" }), result("4", 40), called("5", "read", { path: "c.md" }), result("5", 4_000), said("ok"), user("x".repeat(8_000))], keep(1_500))!,
            { summarize: model.summarize, signal, fileOf },
        );
        expect(model.prompts[0]).toContain("<previous-summary>\n## Goal\nA\n</previous-summary>");
        expect(second).toBe("## Goal\nA2\n\n<read-files>\nc.md\n</read-files>\n\n<modified-files>\na.md\nb.md\n</modified-files>");
    });

    it("rejects when the model does, or writes nothing: the conversation is then left as it was", async () => {
        const plan = prepareCompaction([...request(1, 3_000), user("x".repeat(8_000)), said("ok")], keep(1_500))!;
        await expect(summarize(plan, { summarize: async () => { throw new Error("model down"); }, signal })).rejects.toThrow("model down");
        await expect(summarize(plan, { summarize: async () => "  ", signal })).rejects.toThrow("empty");
    });
});
