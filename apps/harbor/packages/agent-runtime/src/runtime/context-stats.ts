import {
    type TurnState,
    type TurnStatus,
    deriveTurnStatus,
    toolResultMessage,
} from "../turns.js";

// What one turn cost in context, read from its log (2026-12-17, "rowboat
// harness" in rowboat, plans/harness-context-and-memory.md row 3). Every
// harness that compacts decides when from the token count the provider
// reports, not from an estimate (Hermes, pi, Codex, opencode); the log has
// kept that count per model call all along, and nothing read it. This is
// the reading: a host logs it per turn, and a script runs it over stored
// turns to set the thresholds compaction will use.
export interface TurnContextStats {
    status: TurnStatus;
    /** The failure's words, when the turn failed: a provider's "context too long" shows here. */
    error?: string;
    /** Model calls that completed. */
    modelCalls: number;
    /**
     * The most input tokens any one call was sent: how full the window got.
     * Absent when the provider reported no usage.
     */
    peakInputTokens?: number;
    /** Summed over the turn's calls; 0 where the provider reported none. */
    inputTokens: number;
    /** The part of inputTokens read from the provider's prompt cache. */
    cachedInputTokens: number;
    outputTokens: number;
    toolResults: number;
    /** Characters of every tool result as stored, before any cap or trimming. */
    toolResultChars: number;
    largestToolResult?: { toolName: string; chars: number };
}

export function turnContextStats(state: TurnState): TurnContextStats {
    const completed = state.modelCalls.filter((call) => call.response !== undefined);
    const reported = completed
        .map((call) => call.usage?.inputTokens)
        .filter((tokens): tokens is number => tokens !== undefined);
    let toolResults = 0;
    let toolResultChars = 0;
    let largest: TurnContextStats["largestToolResult"];
    for (const toolCall of state.toolCalls) {
        if (!toolCall.result) {
            continue;
        }
        const chars = toolResultMessage(toolCall).content.length;
        toolResults += 1;
        toolResultChars += chars;
        if (!largest || chars > largest.chars) {
            largest = { toolName: toolCall.toolName, chars };
        }
    }
    return {
        status: deriveTurnStatus(state),
        ...(state.terminal?.type === "turn_failed"
            ? { error: state.terminal.error }
            : {}),
        modelCalls: completed.length,
        ...(reported.length > 0 ? { peakInputTokens: Math.max(...reported) } : {}),
        inputTokens: state.usage.inputTokens ?? 0,
        cachedInputTokens: state.usage.cachedInputTokens ?? 0,
        outputTokens: state.usage.outputTokens ?? 0,
        toolResults,
        toolResultChars,
        ...(largest ? { largestToolResult: largest } : {}),
    };
}
