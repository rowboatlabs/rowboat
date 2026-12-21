import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { type TurnEvent, reduceTurn } from "../turns.js";
import { turnContextStats } from "./context-stats.js";

type TEvent = z.infer<typeof TurnEvent>;
const ts = "2026-12-17T10:00:00Z";
const turnId = "t1";

const created: TEvent = {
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
            tools: [
                { toolId: "tool.fetch", name: "fetch", description: "fetch", inputSchema: {}, execution: "sync", requiresHuman: false },
            ],
        },
    },
    context: [],
    input: { role: "user", content: "go" },
    config: { autoPermission: false, humanAvailable: true, maxModelCalls: 20 },
} as TEvent;

// One model call that asks for `fetch`, and the result it got.
function round(index: number, toolCallId: string, output: unknown, usage: Record<string, number>): TEvent[] {
    return [
        {
            type: "model_call_requested",
            turnId,
            ts,
            modelCallIndex: index,
            request: {
                messages: index === 0 ? ["input"] : [`assistant:${index - 1}`, `toolResult:tc${index - 1}`],
                parameters: {},
            },
        },
        {
            type: "model_call_completed",
            turnId,
            ts,
            modelCallIndex: index,
            message: { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName: "fetch", arguments: {} }] },
            finishReason: "tool-calls",
            usage,
        },
        { type: "tool_invocation_requested", turnId, ts, toolCallId, toolId: "tool.fetch", toolName: "fetch", execution: "sync", input: {} },
        { type: "tool_result", turnId, ts, toolCallId, toolName: "fetch", source: "sync", result: { output, isError: false } },
    ] as TEvent[];
}

describe("turnContextStats", () => {
    it("reads the fullest call, the totals and the tool results from a turn's log", () => {
        const state = reduceTurn([
            created,
            ...round(0, "tc0", "x".repeat(300), { inputTokens: 1_000, outputTokens: 20 }),
            ...round(1, "tc1", { rows: "y".repeat(5_000) }, { inputTokens: 2_500, cachedInputTokens: 900, outputTokens: 30 }),
            { type: "model_call_requested", turnId, ts, modelCallIndex: 2, request: { messages: ["assistant:1", "toolResult:tc1"], parameters: {} } },
            { type: "model_call_failed", turnId, ts, modelCallIndex: 2, error: "prompt is too long" },
            { type: "turn_failed", turnId, ts, error: "prompt is too long", usage: {} },
        ] as TEvent[]);
        expect(turnContextStats(state)).toEqual({
            status: "failed",
            error: "prompt is too long",
            modelCalls: 2,
            peakInputTokens: 2_500,
            inputTokens: 3_500,
            cachedInputTokens: 900,
            outputTokens: 50,
            toolResults: 2,
            // A result that is not text counts as the JSON the model is sent.
            toolResultChars: 300 + '{"rows":""}'.length + 5_000,
            largestToolResult: { toolName: "fetch", chars: '{"rows":""}'.length + 5_000 },
        });
    });

    it("leaves the peak out when the provider reported no usage", () => {
        const stats = turnContextStats(reduceTurn([created, ...round(0, "tc0", "ok", {})]));
        expect(stats).toMatchObject({ modelCalls: 1, inputTokens: 0, cachedInputTokens: 0, toolResults: 1 });
        expect(stats).not.toHaveProperty("peakInputTokens");
    });
});
