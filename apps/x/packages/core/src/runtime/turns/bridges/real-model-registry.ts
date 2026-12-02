import {
    jsonSchema,
    isStepCount,
    streamText,
    tool,
    type LanguageModel,
    type ModelMessage,
    type ToolSet,
} from "ai";
import type { z } from "zod";
import type { LlmProvider } from "@x/shared/dist/models.js";
import type { JsonValue, ModelDescriptor } from "@x/shared/dist/turns.js";
import {
    mergeProviderOptions,
    normalizeStepStream,
} from "@rowboat/agent-runtime/dist/ai/step-stream.js";
import { convertFromMessages } from "../../assembly/message-encoding.js";
import { resolveProviderConfig } from "../../../models/defaults.js";
import { createProvider } from "../../../models/models.js";
import { isReasoningModel } from "../../../models/models-dev.js";
import { applyPromptCaching } from "../../../models/prompt-caching.js";
import { applyLocalModelSettings } from "../../../models/local.js";
import { mapReasoningEffort, parseReasoningEffort } from "../../../models/reasoning.js";
import type {
    IModelRegistry,
    LlmStreamEvent,
    ModelStreamRequest,
    ResolvedModel,
} from "../model-registry.js";

// Injectable seam over streamText so normalization is testable without a
// provider. The bridge always requests exactly one step.
export type StreamTextInvoker = (options: {
    model: LanguageModel;
    // Absent when prompt caching moved the system prompt into messages
    // (Anthropic-family models; see models/prompt-caching.ts).
    system?: string;
    messages: ModelMessage[];
    tools: ToolSet;
    abortSignal: AbortSignal;
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    providerOptions?: Record<string, Record<string, JsonValue>>;
}) => { stream: AsyncIterable<unknown> };

const defaultInvoker: StreamTextInvoker = ({ system, ...options }) =>
    // Our seam keeps a `system` field; the SDK's top-level option is now
    // `instructions`. `allowSystemInMessages` opts into system-role messages
    // in the array (v7 rejects them by default) — persisted chats rely on it.
    streamText({
        ...options,
        instructions: system,
        allowSystemInMessages: true,
        stopWhen: isStepCount(1),
    });

export interface RealModelRegistryDeps {
    resolveProvider?: (name: string) => Promise<z.infer<typeof LlmProvider>>;
    createProviderImpl?: typeof createProvider;
    invoke?: StreamTextInvoker;
    // Capability probe for "does this model reason?" (models.dev cache by
    // default). undefined = unknown; the effort mapping fails closed on it.
    reasoningSupport?: (flavor: string, modelId: string) => Promise<boolean | undefined>;
}

// Bridges models.json provider configs to live AI SDK models and normalizes
// one streamText step into LlmStreamEvents. Tools are declared without
// execute: the turn loop harvests tool calls and runs them itself.
export class RealModelRegistry implements IModelRegistry {
    private readonly resolveProvider: (
        name: string,
    ) => Promise<z.infer<typeof LlmProvider>>;
    private readonly createProviderImpl: typeof createProvider;
    private readonly invoke: StreamTextInvoker;
    private readonly reasoningSupport: (
        flavor: string,
        modelId: string,
    ) => Promise<boolean | undefined>;

    constructor(deps: RealModelRegistryDeps = {}) {
        this.resolveProvider = deps.resolveProvider ?? resolveProviderConfig;
        this.createProviderImpl = deps.createProviderImpl ?? createProvider;
        this.invoke = deps.invoke ?? defaultInvoker;
        this.reasoningSupport = deps.reasoningSupport ?? isReasoningModel;
    }

    async resolve(
        descriptor: z.infer<typeof ModelDescriptor>,
    ): Promise<ResolvedModel> {
        const providerConfig = await this.resolveProvider(descriptor.provider);
        const provider = this.createProviderImpl(providerConfig);
        // Local settings (Ollama context window) are applied here.
        const model = applyLocalModelSettings(
            provider.languageModel(descriptor.model),
            providerConfig,
        );
        // Cache-only capability lookup (never blocks a turn on the network);
        // unknown support makes the effort mapping fail closed.
        const supportsReasoning = await this.reasoningSupport(
            providerConfig.flavor,
            descriptor.model,
        ).catch(() => undefined);
        return {
            descriptor,
            // The structural -> wire conversion the app uses today: weaves
            // userMessageContext into the user text, renders attachments,
            // wraps tool output as tool-result parts. Deterministic and
            // per-message, so composed requests are byte-stable.
            encodeMessages: (messages) =>
                convertFromMessages(messages) as unknown as JsonValue[],
            stream: (request) =>
                this.run(
                    model,
                    request,
                    providerConfig.flavor,
                    descriptor.model,
                    supportsReasoning,
                ),
        };
    }

    private async *run(
        model: LanguageModel,
        request: ModelStreamRequest,
        flavor: string,
        modelId: string,
        supportsReasoning?: boolean,
    ): AsyncGenerator<LlmStreamEvent, void, void> {
        const tools: ToolSet = {};
        for (const descriptor of request.tools) {
            tools[descriptor.name] = tool({
                ...(descriptor.description
                    ? { description: descriptor.description }
                    : {}),
                inputSchema: jsonSchema(
                    (descriptor.inputSchema ?? {
                        type: "object",
                        properties: {},
                    }) as Parameters<typeof jsonSchema>[0],
                ),
            });
        }

        // Persisted per-call parameters (turn-runtime-design.md §8.3): only
        // the whitelisted generation knobs are forwarded to the provider.
        const params = request.parameters ?? {};

        // Canonical reasoningEffort maps to provider-specific options here,
        // transport-only (like prompt caching) — persisted events carry only
        // the canonical value. Explicit persisted providerOptions win over
        // the mapping; an explicit maxOutputTokens is only ever raised to
        // the thinking-budget floor, never lowered.
        const effort = parseReasoningEffort(params.reasoningEffort);
        const reasoning = effort === undefined
            ? undefined
            : mapReasoningEffort(flavor, modelId, effort, supportsReasoning);

        const callerProviderOptions =
            params.providerOptions && typeof params.providerOptions === "object" && !Array.isArray(params.providerOptions)
                ? params.providerOptions as Record<string, Record<string, JsonValue>>
                : undefined;
        const providerOptions = reasoning === undefined
            ? callerProviderOptions
            : mergeProviderOptions(reasoning.providerOptions, callerProviderOptions);

        const callerMaxOutputTokens =
            typeof params.maxOutputTokens === "number" ? params.maxOutputTokens : undefined;
        const maxOutputTokens =
            reasoning?.minOutputTokens === undefined
                ? callerMaxOutputTokens
                : Math.max(callerMaxOutputTokens ?? 0, reasoning.minOutputTokens);

        const generationParams = {
            ...(typeof params.temperature === "number" ? { temperature: params.temperature } : {}),
            ...(typeof params.topP === "number" ? { topP: params.topP } : {}),
            ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
            ...(providerOptions === undefined ? {} : { providerOptions }),
        };

        // Anthropic-family models get cache_control breakpoints; everything
        // else passes through byte-identical (transport-only, not persisted).
        const prompt = applyPromptCaching(flavor, modelId, {
            system: request.systemPrompt,
            messages: request.messages,
        });

        const result = this.invoke({
            model,
            ...(prompt.system === undefined ? {} : { system: prompt.system }),
            messages: prompt.messages as ModelMessage[],
            tools,
            abortSignal: request.signal,
            ...generationParams,
        });

        // Reading the provider's stream is shared with Harbor's space agent
        // (2026-12-02, @rowboat/agent-runtime).
        yield* normalizeStepStream(result.stream, request.signal);
    }
}
