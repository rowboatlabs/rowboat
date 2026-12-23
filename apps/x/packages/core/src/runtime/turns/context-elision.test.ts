import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import type { TurnContext, TurnEvent } from "@x/shared/dist/turns.js";
import {
    DEFAULT_ELISION_POLICY,
    ElidingContextResolver,
    createContextResolver,
    loadElisionPolicy,
} from "./context-elision.js";
import { InMemoryTurnRepo } from "./in-memory-turn-repo.js";

// The elision transforms and the decorator are tested where they live,
// in @rowboat/agent-runtime (2026-12-17); this file covers what stays
// here: the app's factory and its config file.

type TEvent = z.infer<typeof TurnEvent>;

function user(text: string) {
    return { role: "user" as const, content: text };
}

function assistant(text: string) {
    return { role: "assistant" as const, content: text };
}

// A completed turn containing one tool round trip whose result has the given
// output, followed by a final text response.
function toolTurnLog(
    turnId: string,
    context: z.infer<typeof TurnContext>,
    toolOutput: string,
): TEvent[] {
    const ts = "2026-07-02T10:00:00Z";
    const echo = {
        toolId: "tool.echo",
        name: "echo",
        description: "Echo",
        inputSchema: {},
        execution: "sync" as const,
        requiresHuman: false,
    };
    const call = {
        role: "assistant" as const,
        content: [
            {
                type: "tool-call" as const,
                toolCallId: "tc1",
                toolName: "echo",
                arguments: {},
            },
        ],
    };
    return [
        {
            type: "turn_created",
            schemaVersion: 1,
            turnId,
            ts,
            sessionId: "sess-1",
            agent: {
                requested: { agentId: "copilot" },
                resolved: {
                    agentId: "copilot",
                    systemPrompt: "SYS",
                    model: { provider: "fake", model: "m" },
                    tools: [echo],
                },
            },
            context,
            input: user("do it"),
            config: {
                autoPermission: false,
                humanAvailable: true,
                maxModelCalls: 20,
            },
        },
        {
            type: "model_call_requested",
            turnId,
            ts,
            modelCallIndex: 0,
            request: {
                ...(Array.isArray(context) ? {} : { contextRef: context }),
                messages:
                    Array.isArray(context) && context.length > 0
                        ? ["context", "input"]
                        : ["input"],
                parameters: {},
            },
        },
        {
            type: "model_call_completed",
            turnId,
            ts,
            modelCallIndex: 0,
            message: call,
            finishReason: "tool-calls",
            usage: {},
        },
        {
            type: "tool_invocation_requested",
            turnId,
            ts,
            toolCallId: "tc1",
            toolId: "tool.echo",
            toolName: "echo",
            execution: "sync",
            input: {},
        },
        {
            type: "tool_result",
            turnId,
            ts,
            toolCallId: "tc1",
            toolName: "echo",
            source: "sync",
            result: { output: toolOutput, isError: false },
        },
        {
            type: "model_call_requested",
            turnId,
            ts,
            modelCallIndex: 1,
            request: {
                messages: ["assistant:0", "toolResult:tc1"],
                parameters: {},
            },
        },
        {
            type: "model_call_completed",
            turnId,
            ts,
            modelCallIndex: 1,
            message: assistant("done"),
            finishReason: "stop",
            usage: {},
        },
        {
            type: "turn_completed",
            turnId,
            ts,
            output: assistant("done"),
            finishReason: "stop",
            usage: {},
        },
    ];
}


const T1 = "2026-07-02T10-00-00Z-0000001-000";
// Matches the fixture turn logs' model, so resolution replays verbatim.
const FIXTURE_MODEL = { provider: "fake", model: "m" };

describe("createContextResolver", () => {
    // The factory is the app's one sanctioned constructor (DI container and
    // inspect CLI). If this stops returning the eliding decorator, every
    // construction site silently regresses to full historic replay.
    it("wraps the repo resolver in the eliding decorator", () => {
        const resolver = createContextResolver({
            turnRepo: new InMemoryTurnRepo(),
        });
        expect(resolver).toBeInstanceOf(ElidingContextResolver);
    });

    it("applies the default policy through the decorated resolver", async () => {
        const repo = new InMemoryTurnRepo();
        repo.seed(toolTurnLog(T1, [], "x".repeat(5000)));
        // Pinned to the shipped defaults (not the machine's context.json) so
        // the test is hermetic while still exercising the full wiring.
        const resolved = await createContextResolver({
            turnRepo: repo,
            loadPolicy: () => DEFAULT_ELISION_POLICY,
        }).resolve({ previousTurnId: T1 }, FIXTURE_MODEL);
        const tool = resolved.find((m) => m.role === "tool");
        expect(tool?.content).toContain("elided");
        expect(tool?.content.length).toBeLessThan(1000);
    });
});

describe("loadElisionPolicy", () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "elision-config-"));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    function write(content: string): string {
        const p = path.join(dir, "context.json");
        fs.writeFileSync(p, content);
        return p;
    }

    it("returns defaults when the file is missing", () => {
        expect(loadElisionPolicy(path.join(dir, "nope.json"))).toEqual(
            DEFAULT_ELISION_POLICY,
        );
    });

    it("applies a full config", () => {
        const p = write(
            JSON.stringify({
                elideHistoricToolResults: false,
                elideHistoricToolResultsThresholdChars: 42,
                elideHistoricImages: false,
                elideHistoricMiddlePaneContent: false,
            }),
        );
        expect(loadElisionPolicy(p)).toEqual({
            toolResults: false,
            toolResultThresholdChars: 42,
            images: false,
            middlePaneContent: false,
        });
    });

    it("merges a partial config with defaults", () => {
        const p = write(JSON.stringify({ elideHistoricToolResultsThresholdChars: 42 }));
        expect(loadElisionPolicy(p)).toEqual({
            ...DEFAULT_ELISION_POLICY,
            toolResultThresholdChars: 42,
        });
    });

    it("falls back to defaults on unparseable JSON", () => {
        expect(loadElisionPolicy(write("{nope"))).toEqual(DEFAULT_ELISION_POLICY);
    });

    it("discards the whole file when any key is malformed (all-or-nothing)", () => {
        const p = write(
            JSON.stringify({
                elideHistoricToolResults: false,
                elideHistoricToolResultsThresholdChars: "not-a-number",
            }),
        );
        expect(loadElisionPolicy(p)).toEqual(DEFAULT_ELISION_POLICY);
    });
});
