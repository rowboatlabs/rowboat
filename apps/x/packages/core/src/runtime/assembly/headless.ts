import type { z } from "zod";
import type { UseCase } from "@x/shared/dist/analytics.js";
import type { AssistantMessage } from "@x/shared/dist/message.js";
import {
    type RequestedAgent,
    reduceTurn,
    type TurnState,
} from "@x/shared/dist/turns.js";
import type { ITurnRuntime, TurnOutcome } from "../turns/api.js";
import type { IDefaultModelResolver } from "../../models/default-model-resolver.js";

// Drop-in replacement for the old headless runs pattern
// (createRun → createMessage → waitForRunCompletion → extractAgentResponse):
// one standalone turn per invocation (sessionId null, automatic permissions,
// no human). HeadlessAgentRunner.start returns the turn id immediately (callers
// record it in pointer files / bus events before completion); `done` settles
// with the outcome, the reduced turn state, and the final assistant text.

export class HeadlessRunError extends Error {
    constructor(
        message: string,
        readonly turnId: string,
        readonly outcome: TurnOutcome,
    ) {
        super(message);
        this.name = "HeadlessRunError";
    }
}

export interface HeadlessAgentOptions {
    agentId?: string;
    // Full agent request, used verbatim when set (inline agents, composition
    // overrides). Takes precedence over agentId/model/provider.
    agent?: z.infer<typeof RequestedAgent>;
    message: string;
    useCase?: UseCase;
    subUseCase?: string;
    // Model id; when set without provider, the app-default provider applies.
    model?: string;
    provider?: string;
    maxModelCalls?: number;
    // Canonical reasoning effort for this run; omitted = auto (provider
    // default). Background callers that want cheap turns can pin "low".
    reasoningEffort?: "low" | "medium" | "high";
    signal?: AbortSignal;
    // Old waitForRunCompletion({ throwOnError: true }) semantics: `done`
    // rejects with HeadlessRunError unless the turn completes.
    throwOnError?: boolean;
}

export interface HeadlessAgentResult {
    outcome: TurnOutcome;
    state: TurnState;
    // Last assistant text in the transcript (old extractAgentResponse).
    summary: string | null;
}

export interface HeadlessAgentHandle {
    turnId: string;
    done: Promise<HeadlessAgentResult>;
}

export interface HeadlessAgentRunnerDependencies {
    turnRuntime: ITurnRuntime;
    defaultModelResolver: IDefaultModelResolver;
}

export interface IHeadlessAgentRunner {
    start(options: HeadlessAgentOptions): Promise<HeadlessAgentHandle>;
    run(
        options: HeadlessAgentOptions,
    ): Promise<HeadlessAgentResult & { turnId: string }>;
    // Abort a turn this runner started that is still running; false when it
    // isn't (settled, or never one of this runner's).
    stop(turnId: string): boolean;
}

export function assistantText(
    message: z.infer<typeof AssistantMessage>,
): string | null {
    const content = message.content;
    if (typeof content === "string") {
        return content || null;
    }
    const text = content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
    return text || null;
}

export function lastAssistantText(state: TurnState): string | null {
    for (let i = state.modelCalls.length - 1; i >= 0; i--) {
        const response = state.modelCalls[i].response;
        if (response) {
            const text = assistantText(response);
            if (text) {
                return text;
            }
        }
    }
    return null;
}

// Paths passed to the given file tools across the turn — replaces the old
// pattern of subscribing to the run bus for tool-invocation events. Only
// actually-invoked calls count (denied/unknown calls never ran).
export function toolInputPaths(
    state: TurnState,
    toolNames: string[],
): Set<string> {
    const paths = new Set<string>();
    for (const toolCall of state.toolCalls) {
        if (!toolNames.includes(toolCall.toolName) || !toolCall.invocation) {
            continue;
        }
        const input = toolCall.input as { path?: unknown } | null | undefined;
        if (input && typeof input === "object" && typeof input.path === "string") {
            paths.add(input.path);
        }
    }
    return paths;
}

export class HeadlessAgentRunner implements IHeadlessAgentRunner {
    private readonly turnRuntime: ITurnRuntime;
    private readonly defaultModelResolver: IDefaultModelResolver;
    // One controller per running turn, so a headless turn can be stopped by id
    // (2026-12-14, "remove legacy stuff"): the Mini Apps copilot's cancel, and
    // the background-task and live-note Stop buttons. They used the legacy
    // runtime's stop, which aborted a key the turn runtime never registers, so
    // Stop did nothing once those runs became turns.
    private readonly running = new Map<string, AbortController>();

    constructor({
        turnRuntime,
        defaultModelResolver,
    }: HeadlessAgentRunnerDependencies) {
        this.turnRuntime = turnRuntime;
        this.defaultModelResolver = defaultModelResolver;
    }

    async start(options: HeadlessAgentOptions): Promise<HeadlessAgentHandle> {
        let agent = options.agent;
        if (!agent) {
            if (!options.agentId) {
                throw new Error("headless agent needs an agentId or an agent request");
            }
            let modelOverride: { provider: string; model: string } | undefined;
            if (options.model && options.provider) {
                modelOverride = { provider: options.provider, model: options.model };
            } else if (options.model || options.provider) {
                const defaults = await this.defaultModelResolver.resolve();
                modelOverride = {
                    provider: options.provider ?? defaults.provider,
                    model: options.model ?? defaults.model,
                };
            }
            agent = {
                agentId: options.agentId,
                ...(modelOverride ? { overrides: { model: modelOverride } } : {}),
            };
        }

        const turnId = await this.turnRuntime.createTurn({
            agent,
            sessionId: null,
            context: [],
            input: { role: "user", content: options.message },
            analytics: {
                useCase: options.useCase ?? "copilot_chat",
                ...(options.subUseCase
                    ? { subUseCase: options.subUseCase }
                    : {}),
            },
            config: {
                autoPermission: true,
                humanAvailable: false,
                ...(options.maxModelCalls === undefined
                    ? {}
                    : { maxModelCalls: options.maxModelCalls }),
                ...(options.reasoningEffort === undefined
                    ? {}
                    : { reasoningEffort: options.reasoningEffort }),
            },
        });

        const controller = new AbortController();
        if (options.signal) {
            if (options.signal.aborted) controller.abort();
            else options.signal.addEventListener("abort", () => controller.abort(), { once: true });
        }
        this.running.set(turnId, controller);
        const execution = this.turnRuntime.advanceTurn(turnId, undefined, {
            signal: controller.signal,
        });
        void execution.outcome.finally(() => this.running.delete(turnId)).catch(() => undefined);
        // Drain the execution stream: live delivery rides the turn event bus,
        // and an unconsumed HotStream would buffer every durable event in
        // memory until the turn settles.
        void (async () => {
            try {
                for await (const event of execution.events) {
                    void event;
                }
            } catch {
                // Infrastructure failures surface through the outcome.
            }
        })();
        const done = execution.outcome.then(async (outcome) => {
            const state = reduceTurn(
                (await this.turnRuntime.getTurn(turnId)).events,
            );
            if (options.throwOnError && outcome.status !== "completed") {
                throw new HeadlessRunError(
                    outcome.status === "failed"
                        ? outcome.error
                        : `turn ${outcome.status}`,
                    turnId,
                    outcome,
                );
            }
            return { outcome, state, summary: lastAssistantText(state) };
        });
        // The handle may be used fire-and-forget; rejections surface when awaited.
        done.catch(() => undefined);
        return { turnId, done };
    }

    async run(
        options: HeadlessAgentOptions,
    ): Promise<HeadlessAgentResult & { turnId: string }> {
        const handle = await this.start(options);
        const result = await handle.done;
        return { turnId: handle.turnId, ...result };
    }

    stop(turnId: string): boolean {
        const controller = this.running.get(turnId);
        if (!controller) return false;
        controller.abort();
        return true;
    }
}
