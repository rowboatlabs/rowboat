import { turnContextStats } from '@rowboat/agent-runtime/dist/runtime/context-stats.js';
import { toolResultMessage, type TurnState } from '@rowboat/agent-runtime/dist/turns.js';

// What the space agents' stored turns say about context (2026-12-17, "rowboat
// harness" in rowboat, plans/harness-context-and-memory.md row 3): how full
// the model's window got, how much of the input was read from the provider's
// cache, how large tool results run and from which tools, and how turns
// failed. It is what the thresholds for compaction are to be set from, in
// place of numbers borrowed from other harnesses. `scripts/space-agent-context.ts`
// prints it for a database; nothing in Harbor's own running reads it.

export interface ContextReportOptions {
  /** The loop's cap on one tool result, in characters (agent-runtime's tool-results.ts). */
  capChars: number;
  /** The size over which a result is trimmed in later turns (agent-runtime's context-elision.ts). */
  trimChars: number;
}

export const CONTEXT_REPORT_DEFAULTS: ContextReportOptions = { capChars: 50 * 1024, trimChars: 2_500 };

/** The value at or below which `p` of the values fall (nearest rank); 0 for none. */
function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

const n = (value: number) => value.toLocaleString('en-US');
const spread = (values: number[]) => `median ${n(percentile(values, 0.5))}, p90 ${n(percentile(values, 0.9))}, max ${n(percentile(values, 1))}`;

export function contextReport(turns: TurnState[], options: ContextReportOptions = CONTEXT_REPORT_DEFAULTS): string {
  const stats = turns.map(turnContextStats);
  const byStatus = new Map<string, number>();
  for (const s of stats) byStatus.set(s.status, (byStatus.get(s.status) ?? 0) + 1);
  const peaks = stats.map((s) => s.peakInputTokens).filter((t): t is number => t !== undefined);
  const input = stats.reduce((sum, s) => sum + s.inputTokens, 0);
  const cached = stats.reduce((sum, s) => sum + s.cachedInputTokens, 0);

  const sizes: number[] = [];
  const tools = new Map<string, { chars: number; results: number; largest: number }>();
  let turnsOverCap = 0;
  for (const turn of turns) {
    let over = false;
    for (const call of turn.toolCalls) {
      if (!call.result) continue;
      const chars = toolResultMessage(call).content.length;
      sizes.push(chars);
      if (chars > options.capChars) over = true;
      const tool = tools.get(call.toolName) ?? { chars: 0, results: 0, largest: 0 };
      tools.set(call.toolName, { chars: tool.chars + chars, results: tool.results + 1, largest: Math.max(tool.largest, chars) });
    }
    if (over) turnsOverCap += 1;
  }

  const failures = new Map<string, number>();
  for (const s of stats) {
    if (s.error === undefined) continue;
    // Numbers differ from one failure to the next ("213412 tokens > 200000"); the words are what groups them.
    const words = s.error.replace(/\d+/g, 'N').slice(0, 160);
    failures.set(words, (failures.get(words) ?? 0) + 1);
  }

  const lines = [
    `Turns: ${n(turns.length)} (${[...byStatus].map(([status, count]) => `${status} ${n(count)}`).join(', ') || 'none'})`,
    `Model calls per turn: ${spread(stats.map((s) => s.modelCalls))}`,
    peaks.length > 0
      ? `Input tokens in a turn's fullest call: ${spread(peaks)} (${n(peaks.length)} turns reported usage)`
      : 'Input tokens: no turn reported usage',
    input > 0 ? `Input tokens read from the provider's cache: ${Math.round((100 * cached) / input)}% (${n(cached)} of ${n(input)})` : 'Cache: no input tokens reported',
    `Tool results: ${n(sizes.length)}; characters ${spread(sizes)}`,
    `  over ${n(options.capChars)} characters (sent as their head and tail): ${n(sizes.filter((c) => c > options.capChars).length)} results in ${n(turnsOverCap)} turns`,
    `  over ${n(options.trimChars)} characters (trimmed in later turns): ${n(sizes.filter((c) => c > options.trimChars).length)} results`,
    'Tools by characters returned:',
    ...[...tools].sort((a, b) => b[1].chars - a[1].chars).slice(0, 15).map(([name, t]) => `  ${name}: ${n(t.chars)} in ${n(t.results)} results, largest ${n(t.largest)}`),
    'Failures:',
    ...(failures.size > 0 ? [...failures].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([words, count]) => `  ${n(count)}  ${words}`) : ['  none']),
  ];
  return lines.join('\n');
}
