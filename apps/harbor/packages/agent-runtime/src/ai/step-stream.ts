import type { z } from "zod";
import type { AssistantContentPart } from "../message.js";
import type { JsonValue, TurnUsage } from "../turns.js";
import type { LlmStreamEvent } from "../runtime/model-registry.js";

// One AI SDK streamText step, normalized into the loop's LlmStreamEvents
// (2026-12-02: lifted out of the desktop's model bridge so Harbor's space
// agent reads a provider's stream exactly as the desktop does). It reads the
// SDK's events by shape and imports nothing from the SDK: the desktop and
// Harbor each call their own copy. What a host keeps for itself is the call:
// which provider, the tool declarations, prompt caching, reasoning effort.

export async function* normalizeStepStream(
    stream: AsyncIterable<unknown>,
    signal: AbortSignal,
): AsyncGenerator<LlmStreamEvent, void, void> {
    const parts: Array<z.infer<typeof AssistantContentPart>> = [];
    // Per-block accumulation: providers attach round-trip metadata to
    // individual content blocks (Anthropic thinking signatures arrive on
    // reasoning-delta, redacted thinking on reasoning-start; Gemini
    // thoughtSignatures on text-end / reasoning-end / tool-call; OpenAI
    // encrypted reasoning on reasoning events). Each -start opens a new
    // part so distinct blocks keep distinct signatures, and metadata from
    // every event of a block is merged onto that part's providerOptions —
    // which is exactly what the AI SDK providers read back when the
    // message is echoed in later steps.
    let currentText: TextContentPart | null = null;
    let currentReasoning: ReasoningContentPart | null = null;
    let textBuffer = "";
    let reasoningBuffer = "";
    let finishReason = "unknown";
    let usage: z.infer<typeof TurnUsage> = {};
    let providerMetadata: JsonValue | undefined;
    // finish-step metadata also rides the assistant message as
    // message-level providerOptions: providers put whole-response
    // round-trip state there (OpenRouter's accumulated reasoning_details
    // with thinking signatures — message-level wins over per-part
    // fragments on read-back), and convertFromMessages echoes it.
    let messageProviderOptions: PartProviderOptions | undefined;

    const tagPart = (
        part: TextContentPart | ReasoningContentPart,
        metadata: unknown,
    ) => {
        const merged = mergeProviderOptions(part.providerOptions, metadata);
        if (merged !== undefined) {
            part.providerOptions = merged;
        }
    };

    for await (const raw of stream) {
        signal.throwIfAborted();
        const event = raw as {
            type: string;
            text?: string;
            toolCallId?: string;
            toolName?: string;
            input?: unknown;
            finishReason?: string;
            usage?: {
                inputTokens?: number;
                outputTokens?: number;
                totalTokens?: number;
                inputTokenDetails?: { cacheReadTokens?: number | undefined };
                outputTokenDetails?: { reasoningTokens?: number | undefined };
            };
            providerMetadata?: unknown;
            error?: unknown;
        };
        switch (event.type) {
            case "text-start": {
                textBuffer = "";
                currentText = { type: "text", text: "" };
                tagPart(currentText, event.providerMetadata);
                parts.push(currentText);
                yield { type: "step_event", event: { type: "text_start" } };
                break;
            }
            case "text-delta": {
                const delta = event.text ?? "";
                textBuffer += delta;
                if (currentText === null) {
                    currentText = { type: "text", text: "" };
                    parts.push(currentText);
                }
                currentText.text += delta;
                tagPart(currentText, event.providerMetadata);
                yield { type: "text_delta", delta };
                break;
            }
            case "text-end":
                if (currentText !== null) {
                    tagPart(currentText, event.providerMetadata);
                    currentText = null;
                }
                yield {
                    type: "step_event",
                    event: { type: "text_end", text: textBuffer },
                };
                break;
            case "reasoning-start": {
                reasoningBuffer = "";
                currentReasoning = { type: "reasoning", text: "" };
                tagPart(currentReasoning, event.providerMetadata);
                parts.push(currentReasoning);
                yield { type: "step_event", event: { type: "reasoning_start" } };
                break;
            }
            case "reasoning-delta": {
                const delta = event.text ?? "";
                reasoningBuffer += delta;
                if (currentReasoning === null) {
                    currentReasoning = { type: "reasoning", text: "" };
                    parts.push(currentReasoning);
                }
                currentReasoning.text += delta;
                tagPart(currentReasoning, event.providerMetadata);
                yield { type: "reasoning_delta", delta };
                break;
            }
            case "reasoning-end":
                if (currentReasoning !== null) {
                    tagPart(currentReasoning, event.providerMetadata);
                    currentReasoning = null;
                }
                yield {
                    type: "step_event",
                    event: { type: "reasoning_end", text: reasoningBuffer },
                };
                break;
            case "tool-call": {
                const partOptions = mergeProviderOptions(undefined, event.providerMetadata);
                const toolCall = {
                    type: "tool-call" as const,
                    toolCallId: String(event.toolCallId),
                    toolName: String(event.toolName),
                    arguments: event.input,
                    ...(partOptions === undefined ? {} : { providerOptions: partOptions }),
                };
                parts.push(toolCall);
                yield { type: "step_event", event: { type: "tool_call", toolCall } };
                break;
            }
            case "finish-step": {
                finishReason = event.finishReason ?? "unknown";
                usage = mapUsage(event.usage);
                providerMetadata = toJsonValue(event.providerMetadata);
                messageProviderOptions = mergeProviderOptions(
                    messageProviderOptions,
                    event.providerMetadata,
                );
                yield {
                    type: "step_event",
                    event: {
                        type: "finish_step",
                        finishReason,
                        usage,
                        ...(providerMetadata === undefined
                            ? {}
                            : { providerMetadata }),
                    },
                };
                break;
            }
            case "error":
                throw event.error instanceof Error
                    ? event.error
                    : new Error(formatStreamError(event.error));
            default:
                break;
        }
    }

    // Blocks that ended up with no text and no round-trip metadata carry
    // no information; dropping them matches the pre-block-tracking
    // behavior (parts used to be created lazily on first delta).
    const content = parts.filter(
        (part) =>
            part.type === "tool-call"
            || part.text !== ""
            || part.providerOptions !== undefined,
    );

    yield {
        type: "completed",
        message: {
            role: "assistant",
            content: content.length > 0 ? content : "",
            ...(messageProviderOptions === undefined
                ? {}
                : { providerOptions: messageProviderOptions }),
        },
        finishReason,
        usage,
        ...(providerMetadata === undefined ? {} : { providerMetadata }),
    };
}

type TextContentPart = Extract<z.infer<typeof AssistantContentPart>, { type: "text" }>;
type ReasoningContentPart = Extract<z.infer<typeof AssistantContentPart>, { type: "reasoning" }>;
export type PartProviderOptions = NonNullable<TextContentPart["providerOptions"]>;

// Round-trip metadata is relayed opaquely: whatever JSON-safe, per-provider
// record a stream event carries is merged onto the part (later events win
// per field within a provider's namespace). The bridge never interprets the
// contents — Anthropic signatures, Gemini thoughtSignatures, and OpenAI
// encrypted reasoning all ride the same channel, and each provider reads
// back only its own keys.
export function mergeProviderOptions(
    base: PartProviderOptions | undefined,
    incoming: unknown,
): PartProviderOptions | undefined {
    const sanitized = toJsonValue(incoming);
    if (sanitized === undefined || sanitized === null || typeof sanitized !== "object" || Array.isArray(sanitized)) {
        return base;
    }
    let merged: PartProviderOptions | undefined;
    for (const [provider, fields] of Object.entries(sanitized)) {
        if (fields === null || typeof fields !== "object" || Array.isArray(fields)) {
            continue;
        }
        merged = merged ?? { ...(base ?? {}) };
        merged[provider] = { ...(merged[provider] ?? {}), ...fields };
    }
    return merged ?? base;
}

function mapUsage(
    usage:
        | {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
              inputTokenDetails?: { cacheReadTokens?: number | undefined };
              outputTokenDetails?: { reasoningTokens?: number | undefined };
          }
        | undefined,
): z.infer<typeof TurnUsage> {
    const mapped: z.infer<typeof TurnUsage> = {};
    if (!usage) {
        return mapped;
    }
    // AI SDK 7 relocated cached/reasoning tokens into nested detail objects
    // (usage.inputTokenDetails.cacheReadTokens, usage.outputTokenDetails.reasoningTokens);
    // our persisted TurnUsage keeps the flat names.
    const put = (key: keyof z.infer<typeof TurnUsage>, value: number | undefined) => {
        if (typeof value === "number" && Number.isFinite(value)) {
            mapped[key] = value;
        }
    };
    put("inputTokens", usage.inputTokens);
    put("outputTokens", usage.outputTokens);
    put("totalTokens", usage.totalTokens);
    put("reasoningTokens", usage.outputTokenDetails?.reasoningTokens);
    put("cachedInputTokens", usage.inputTokenDetails?.cacheReadTokens);
    return mapped;
}

function toJsonValue(value: unknown): JsonValue | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    try {
        return JSON.parse(JSON.stringify(value)) as JsonValue;
    } catch {
        return undefined;
    }
}

function formatStreamError(error: unknown): string {
    if (typeof error === "string") {
        return error;
    }
    try {
        return JSON.stringify(error);
    } catch {
        return String(error);
    }
}
