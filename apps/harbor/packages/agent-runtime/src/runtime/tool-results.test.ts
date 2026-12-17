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
                messages: ["input"],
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

    it("cuts at the character limit, back at a line break, and says where to read on", () => {
        const content = lines(1_000, 100); // 100,999 characters
        const [head, note] = capped(toolMsg(content, "fetch", "tc9")).split("[Showing ");
        // Whole lines only: 50 KiB holds 506 lines of 101 characters.
        expect(head).toBe(`${lines(506, 100)}\n`);
        expect(note).toBe(
            `lines 1-506 of 1000, 51106 of ${content.length} characters. The full result is stored: ` +
                `read on with read_tool_result (toolCallId "tc9", offset 51106). Do not call fetch again to get it.]`,
        );
    });

    it("cuts at the line limit when that comes first", () => {
        const content = lines(5_000, 10);
        expect(capped(toolMsg(content)).startsWith(`${lines(TOOL_RESULT_MAX_LINES, 10)}\n[Showing lines 1-2000 of 5000, 22000 of`)).toBe(true);
    });

    it("cuts one long line where the limit falls", () => {
        const content = JSON.stringify({ rows: "r".repeat(200_000) });
        expect(capped(toolMsg(content)).startsWith(content.slice(0, TOOL_RESULT_MAX_CHARS) + "\n[Showing the first 51200 of ")).toBe(true);
    });

    it("says so when the limit falls inside a line of a result with several", () => {
        const content = `{\n  "content": "${"r".repeat(200_000)}",\n  "version": 1\n}`;
        expect(capped(toolMsg(content))).toContain(
            `[Showing lines 1-2 of 4 (last line cut), 51200 of ${content.length} characters.`,
        );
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
        expect(sent([FETCH, READER])).toContain("read on with read_tool_result");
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

    it("says so when there is no such result", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog("t1", [], "tc1", "x"));
        const missing = await readToolResult(repo, "t1", { toolCallId: "nope" });
        expect(missing.isError).toBe(true);
        expect(missing.output).toContain('No stored result for toolCallId "nope"');
    });
});
