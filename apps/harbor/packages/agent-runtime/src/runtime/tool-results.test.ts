import { describe, expect, it } from "vitest";
import type { z } from "zod";
import type { ConversationMessage, ToolDescriptor, TurnContext, TurnEvent } from "../turns.js";
import { reduceTurn } from "../turns.js";
import { composeModelRequest } from "./compose-model-request.js";
import { InMemoryTurnRepo } from "./in-memory-turn-repo.js";
import {
    READ_TOOL_RESULT_TOOL_NAME,
    TOOL_RESULT_MAX_CHARS,
    TOOL_RESULT_MAX_LINES,
    canReadToolResults,
    capToolResults,
    readToolResult,
} from "./tool-results.js";

type TEvent = z.infer<typeof TurnEvent>;
type Msg = z.infer<typeof ConversationMessage>;

function toolMsg(content: string, toolName = "fetch", toolCallId = "tc1"): Msg {
    return { role: "tool", content, toolCallId, toolName };
}

function descriptor(name: string): z.infer<typeof ToolDescriptor> {
    return {
        toolId: `tool.${name}`,
        name,
        description: name,
        inputSchema: {},
        execution: "sync",
        requiresHuman: false,
    };
}

// The one result a call to capToolResults is given, as the text the model is sent.
const capped = (message: Msg): string => capToolResults([message])[0]!.content as string;

const FETCH = descriptor("fetch");
const READER = descriptor(READ_TOOL_RESULT_TOOL_NAME);

// A completed turn with one tool round trip: input, a call to `fetch`, its
// result, a final text response.
function toolTurnLog(
    turnId: string,
    context: z.infer<typeof TurnContext>,
    toolCallId: string,
    toolOutput: unknown,
    tools = [FETCH, READER],
): TEvent[] {
    const ts = "2026-12-17T10:00:00Z";
    return [
        {
            type: "turn_created",
            schemaVersion: 1,
            turnId,
            ts,
            sessionId: null,
            agent: {
                requested: { agentId: "a" },
                resolved: {
                    agentId: "a",
                    systemPrompt: "SYS",
                    model: { provider: "fake", model: "m" },
                    tools,
                },
            },
            context,
            input: { role: "user", content: "go" },
            config: { autoPermission: false, humanAvailable: true, maxModelCalls: 20 },
        },
        {
            type: "model_call_requested",
            turnId,
            ts,
            modelCallIndex: 0,
            request: {
                ...(Array.isArray(context) ? {} : { contextRef: context }),
                messages: Array.isArray(context) && context.length > 0 ? ["context", "input"] : ["input"],
                parameters: {},
            },
        },
        {
            type: "model_call_completed",
            turnId,
            ts,
            modelCallIndex: 0,
            message: {
                role: "assistant",
                content: [{ type: "tool-call", toolCallId, toolName: "fetch", arguments: {} }],
            },
            finishReason: "tool-calls",
            usage: {},
        },
        {
            type: "tool_invocation_requested",
            turnId,
            ts,
            toolCallId,
            toolId: "tool.fetch",
            toolName: "fetch",
            execution: "sync",
            input: {},
        },
        {
            type: "tool_result",
            turnId,
            ts,
            toolCallId,
            toolName: "fetch",
            source: "sync",
            result: { output: toolOutput, isError: false },
        },
        {
            type: "model_call_requested",
            turnId,
            ts,
            modelCallIndex: 1,
            request: { messages: ["assistant:0", `toolResult:${toolCallId}`], parameters: {} },
        },
        {
            type: "model_call_completed",
            turnId,
            ts,
            modelCallIndex: 1,
            message: { role: "assistant", content: "done" },
            finishReason: "stop",
            usage: {},
        },
        { type: "turn_completed", turnId, ts, output: { role: "assistant", content: "done" }, finishReason: "stop", usage: {} },
    ] as TEvent[];
}

const lines = (count: number, width: number) =>
    Array.from({ length: count }, (_, i) => `${String(i + 1).padStart(6, "0")} ${"x".repeat(width - 7)}`).join("\n");

describe("capToolResults", () => {
    it("leaves a result within both limits, and every other message, as it is", () => {
        const messages: Msg[] = [
            { role: "user", content: "y".repeat(TOOL_RESULT_MAX_CHARS * 2) },
            toolMsg(lines(TOOL_RESULT_MAX_LINES, 20)),
            toolMsg("x".repeat(TOOL_RESULT_MAX_CHARS)),
        ];
        expect(capToolResults(messages)).toEqual(messages);
    });

    it("keeps the head and the tail in whole lines, and says which lines are left out and how to read them", () => {
        const content = lines(1_000, 100); // 100,999 characters
        const [head, rest] = capped(toolMsg(content, "fetch", "tc9")).split("[Lines ");
        const [note, tail] = rest!.split("]\n");
        // Four fifths of 50 KiB holds 405 lines of 101 characters; the last fifth, 101.
        expect(head).toBe(`${lines(405, 100)}\n`);
        expect(note).toBe(
            `406-899 of 1000 (49894 of ${content.length} characters) are left out here to save context. ` +
                `The full result is stored: read them with read_tool_result (toolCallId "tc9", offset 40905). Do not call fetch again to get them.`,
        );
        expect(tail).toBe(content.split("\n").slice(899).join("\n"));
    });

    it("cuts at the line limit when that comes first: 1,600 lines of head, 400 of tail", () => {
        const content = lines(5_000, 10);
        const text = capped(toolMsg(content));
        expect(text.startsWith(`${lines(1_600, 10)}\n[Lines 1601-4600 of 5000 (33000 of ${content.length} characters) are left out here`)).toBe(true);
        expect(text.endsWith(`]\n${content.split("\n").slice(4_600).join("\n")}`)).toBe(true);
    });

    it("cuts one long line where the limits fall, and says so in characters", () => {
        const content = JSON.stringify({ rows: "r".repeat(200_000) });
        const text = capped(toolMsg(content));
        expect(text.startsWith(`${content.slice(0, 40_960)}\n[148811 of this result's ${content.length} characters are left out here to save context. `)).toBe(true);
        expect(text.endsWith(`]\n${content.slice(-10_240)}`)).toBe(true);
    });

    it("speaks in characters when a cut falls inside a line of a result with several", () => {
        const content = `{\n  "content": "${"r".repeat(200_000)}",\n  "version": 1\n}`;
        const text = capped(toolMsg(content));
        expect(text).toContain(` of this result's ${content.length} characters are left out here`);
        expect(text.endsWith('r",\n  "version": 1\n}')).toBe(true);
    });

    it("never cuts a page read_tool_result returned", () => {
        const page = toolMsg(lines(3_000, 30), READ_TOOL_RESULT_TOOL_NAME);
        expect(capToolResults([page])).toEqual([page]);
    });

    it("is deterministic", () => {
        const messages = [toolMsg(lines(1_000, 100))];
        expect(capToolResults(messages)).toEqual(capToolResults(messages));
    });
});

describe("composeModelRequest", () => {
    const encode = (messages: Msg[]) => messages as never;
    const sent = (tools: Array<z.infer<typeof ToolDescriptor>>) => {
        const state = reduceTurn(toolTurnLog("t1", [], "tc1", lines(1_000, 100), tools));
        const composed = composeModelRequest(state, 1, [], state.definition.agent.resolved as never, encode);
        return (composed.messages as unknown as Msg[]).find((m) => m.role === "tool")!.content as string;
    };

    it("caps a long result for an agent that has read_tool_result", () => {
        expect(canReadToolResults([FETCH, READER])).toBe(true);
        expect(sent([FETCH, READER])).toContain("read them with read_tool_result");
    });

    it("sends it whole to an agent that has no way to read the rest", () => {
        expect(canReadToolResults([FETCH])).toBe(false);
        expect(sent([FETCH])).toBe(lines(1_000, 100));
    });
});

describe("readToolResult", () => {
    it("pages a stored result from the offset the note gave, to its end", async () => {
        const content = lines(1_000, 100);
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "tc1", content));

        const second = await readToolResult(repo, "t1", { toolCallId: "tc1", offset: 51_106 });
        expect(second.isError).toBe(false);
        const text = second.output as string;
        expect(text.startsWith(`[fetch result, characters 51106-${content.length} of ${content.length}]\n000507 `)).toBe(true);
        expect(text.endsWith("\n[End of the result.]")).toBe(true);

        const first = (await readToolResult(repo, "t1", { toolCallId: "tc1", limit: 1_000 })).output as string;
        // Nine whole lines fit in 1,000 characters.
        expect(first).toBe(`[fetch result, characters 0-909 of ${content.length}]\n${lines(9, 100)}\n[Showing characters 0-909 of ${content.length}. Use offset=909 to continue.]`);
    });

    it("reads a result that is not text as the JSON the model was sent", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "tc1", { ok: true, rows: [1, 2] }));
        const page = (await readToolResult(repo, "t1", { toolCallId: "tc1" })).output as string;
        expect(page).toContain('{"ok":true,"rows":[1,2]}');
    });

    it("finds a result in an earlier turn of the chain", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "old", "from the first turn"));
        repo.seed(toolTurnLog("t2", { previousTurnId: "t1" }, "new", "from the second"));
        expect((await readToolResult(repo, "t2", { toolCallId: "old" })).output).toContain("from the first turn");
        expect((await readToolResult(repo, "t2", { toolCallId: "new" })).output).toContain("from the second");
    });

    it("finds a result in a chain a compaction left behind, when told where that chain ended", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "old", "from before the compaction"));
        // t2 starts from a summary: its chain does not reach t1.
        repo.seed(toolTurnLog("t2", [{ role: "user", content: "summary" }], "new", "after it"));
        expect((await readToolResult(repo, "t2", { toolCallId: "old" })).isError).toBe(true);
        expect((await readToolResult(repo, "t2", { toolCallId: "old" }, ["t1"])).output).toContain("from before the compaction");
        expect((await readToolResult(repo, "t2", { toolCallId: "new" }, ["t1"])).output).toContain("after it");
    });

    it("says so when there is no such result", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "tc1", "x"));
        const missing = await readToolResult(repo, "t1", { toolCallId: "nope" });
        expect(missing.isError).toBe(true);
        expect(missing.output).toContain('No stored result for toolCallId "nope"');
    });
});
