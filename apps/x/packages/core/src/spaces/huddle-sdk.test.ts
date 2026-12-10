import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';

// The talker on the real AI SDK with a scripted model (2026-11-30): huddle.test.ts
// stubs the SDK, so this is what would notice its stream changing shape.

const h = vi.hoisted(() => ({ model: null as unknown }));
vi.mock('../models/models.js', () => ({ createLanguageModel: () => h.model }));
vi.mock('../models/defaults.js', () => ({ getDefaultModelAndProvider: async () => ({ model: 'm', provider: 'p' }), resolveProviderConfig: async () => ({ flavor: 'rowboat' }) }));
vi.mock('../models/gateway.js', () => ({ listGatewayModels: async () => ({ providers: [] }) }));
vi.mock('../account/account.js', () => ({ isSignedIn: async () => false }));
vi.mock('../models/reasoning.js', () => ({ directCallReasoningOptions: async () => ({}) }));
vi.mock('../analytics/usage.js', () => ({ captureLlmUsage: () => {} }));
vi.mock('../analytics/use_case.js', () => ({ withUseCase: (_: unknown, fn: () => unknown) => fn() }));
vi.mock('./orgs.js', () => ({ getClient: () => { throw new Error('none'); } }));

import { huddleTurn } from './huddle.js';

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
const text = (id: string, ...pieces: string[]) => [{ type: 'text-start', id }, ...pieces.map((delta) => ({ type: 'text-delta', id, delta })), { type: 'text-end', id }];
const call = (toolName: string, input: object) => ({ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) });
const finish = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: unified }, usage });
const steps = (...all: object[][]) => {
  let n = 0;
  const prompts: unknown[] = [];
  h.model = new MockLanguageModelV4({
    doStream: async (options: { prompt: unknown }) => {
      prompts.push(options.prompt);
      return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...(all[n++] ?? [finish('stop')])] as never[] }) };
    },
  } as never);
  return prompts;
};
const lines = [{ who: 'you' as const, text: 'Make the settings page scroll, and why does the pane flicker?' }];

describe('the talker on the real SDK', () => {
  it('speaks, uses tools, and answers in one turn', async () => {
    const prompts = steps(
      [...text('1', 'Sure, let me', ' look'), call('add_task', { kind: 'pr', title: 'Scroll the settings page', quote: 'make the settings page scroll' }), finish('tool-calls')],
      [call('ask_agent', { question: 'Why does the pane flicker?' }), finish('tool-calls')],
      [...text('2', 'Added. ', 'Checking the flicker now.'), finish('stop')],
    );
    const order: string[] = [];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines, turnId: 'T' }, { onSentence: (s) => order.push(s), onEvent: (e) => order.push(e.type) });
    expect(order).toEqual(['Sure, let me look', 'task_added', 'asked', 'Added.', 'Checking the flicker now.']);
    expect(out.events?.map((e) => e.id)).toEqual(['T:0', 'T:1']);
    expect(prompts).toHaveLength(3);
    expect(JSON.stringify(prompts[1])).toContain('Added as t1');
  });

  it('stops after six steps however often the model calls', async () => {
    const again = [call('remove_task', { id: 't1' }), finish('tool-calls')];
    const prompts = steps(again, again, again, again, again, again, again, again);
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines });
    expect(prompts).toHaveLength(6);
  });

  it('survives a call the model got wrong', async () => {
    const prompts = steps([call('add_task', { nope: true }), finish('tool-calls')], [...text('1', 'Sorry, say that again?'), finish('stop')]);
    expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines })).toEqual({ reply: 'Sorry, say that again?' });
    expect(prompts).toHaveLength(2);
  });

  it('throws what the provider said', async () => {
    h.model = new MockLanguageModelV4({ doStream: async () => { throw new Error('Not enough credits'); } } as never);
    await expect(huddleTurn({ agentName: 'Atlas', briefing: '', lines })).rejects.toThrow(/Not enough credits/);
  });

  it('stays quiet on SILENT', async () => {
    steps([...text('1', 'SIL', 'ENT'), finish('stop')]);
    expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines })).toEqual({ reply: '' });
  });
});
