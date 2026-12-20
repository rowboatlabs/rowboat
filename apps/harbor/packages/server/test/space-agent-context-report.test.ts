import { describe, expect, it } from 'vitest';
import { reduceTurn, type TurnEvent } from '@rowboat/agent-runtime/dist/turns.js';
import type { z } from 'zod';
import { contextReport } from '../src/connectors/space-agent/context-report.js';

// The report scripts/space-agent-context.ts prints over stored turns
// (2026-12-17): the numbers compaction's thresholds are to be set from.

type TEvent = z.infer<typeof TurnEvent>;
const ts = '2026-12-17T10:00:00Z';

/** A turn of one model call per tool result, each call sent `inputTokens[i]`, ended as told. */
function turn(turnId: string, results: Array<{ tool: string; chars: number }>, inputTokens: number[], end: { error: string } | 'completed') {
  const events: unknown[] = [
    {
      type: 'turn_created', schemaVersion: 1, turnId, ts, sessionId: null,
      agent: { requested: { agentId: 'a' }, resolved: { agentId: 'a', systemPrompt: 'SYS', model: { provider: 'rowboat', model: 'Auto' }, tools: [] } },
      context: [], input: { role: 'user', content: 'go' }, config: { autoPermission: true, humanAvailable: false, maxModelCalls: 50 },
    },
  ];
  results.forEach((r, i) => {
    const toolCallId = `${turnId}-tc${i}`;
    events.push(
      { type: 'model_call_requested', turnId, ts, modelCallIndex: i, request: { messages: i === 0 ? ['input'] : [`assistant:${i - 1}`, `toolResult:${turnId}-tc${i - 1}`], parameters: {} } },
      { type: 'model_call_completed', turnId, ts, modelCallIndex: i, message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName: r.tool, arguments: {} }] }, finishReason: 'tool-calls', usage: { inputTokens: inputTokens[i], cachedInputTokens: Math.floor(inputTokens[i]! / 2) } },
      { type: 'tool_invocation_requested', turnId, ts, toolCallId, toolId: `space-agent:${r.tool}`, toolName: r.tool, execution: 'sync', input: {} },
      { type: 'tool_result', turnId, ts, toolCallId, toolName: r.tool, source: 'sync', result: { output: 'x'.repeat(r.chars), isError: false } },
    );
  });
  const last = results.length;
  events.push({ type: 'model_call_requested', turnId, ts, modelCallIndex: last, request: { messages: [`assistant:${last - 1}`, `toolResult:${turnId}-tc${last - 1}`], parameters: {} } });
  if (end === 'completed') {
    events.push(
      { type: 'model_call_completed', turnId, ts, modelCallIndex: last, message: { role: 'assistant', content: 'done' }, finishReason: 'stop', usage: { inputTokens: inputTokens[last], cachedInputTokens: 0 } },
      { type: 'turn_completed', turnId, ts, output: { role: 'assistant', content: 'done' }, finishReason: 'stop', usage: {} },
    );
  } else {
    events.push({ type: 'model_call_failed', turnId, ts, modelCallIndex: last, error: end.error }, { type: 'turn_failed', turnId, ts, error: end.error, usage: {} });
  }
  return reduceTurn(events as TEvent[]);
}

describe('contextReport', () => {
  it('says how full the window got, what the cache served, how large results run by tool, and how turns failed', () => {
    const report = contextReport([
      turn('t1', [{ tool: 'read_thread', chars: 1_000 }], [2_000, 4_000], 'completed'),
      turn('t2', [{ tool: 'read_asset', chars: 180_000 }, { tool: 'read_thread', chars: 3_000 }], [10_000, 60_000], { error: 'prompt is too long: 213412 tokens > 200000 maximum' }),
      turn('t3', [{ tool: 'read_asset', chars: 90_000 }], [8_000], { error: 'prompt is too long: 250001 tokens > 200000 maximum' }),
    ]);
    expect(report.split('\n')).toEqual([
      'Turns: 3 (completed 1, failed 2)',
      'Model calls per turn: median 2, p90 2, max 2',
      "Input tokens in a turn's fullest call: median 8,000, p90 60,000, max 60,000 (3 turns reported usage)",
      "Input tokens read from the provider's cache: 48% (40,000 of 84,000)",
      'Tool results: 4; characters median 3,000, p90 180,000, max 180,000',
      '  over 51,200 characters (sent as their head and tail): 2 results in 2 turns',
      '  over 2,500 characters (trimmed in later turns): 3 results',
      'Tools by characters returned:',
      '  read_asset: 270,000 in 2 results, largest 180,000',
      '  read_thread: 4,000 in 2 results, largest 3,000',
      'Failures:',
      '  2  prompt is too long: N tokens > N maximum',
    ]);
  });

  it('reads as nothing when there are no turns', () => {
    expect(contextReport([])).toContain('Turns: 0 (none)');
  });
});
