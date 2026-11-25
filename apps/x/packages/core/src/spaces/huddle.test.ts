import { beforeEach, describe, expect, it, vi } from 'vitest';

// Huddles phase 1 (2026-11-24): the model is stubbed; what is checked is which
// model is picked, what it is asked, and what comes back to the review screen.

const h = vi.hoisted(() => ({
  calls: [] as Array<{ system?: string; prompt: string }>,
  created: [] as string[],
  signedIn: true,
  gatewayIds: [] as string[],
  reply: null as unknown,
}));
vi.mock('../models/structured.js', () => ({
  generateObjectSafe: async (args: { system?: string; prompt: string }) => {
    h.calls.push({ system: args.system, prompt: args.prompt });
    return { object: h.reply, usage: {} };
  },
}));
vi.mock('../models/models.js', () => ({ createLanguageModel: (_: unknown, id: string) => { h.created.push(id); return {}; } }));
vi.mock('../models/defaults.js', () => ({
  getDefaultModelAndProvider: async () => ({ model: 'own/assistant', provider: 'openai' }),
  resolveProviderConfig: async () => ({ flavor: 'rowboat' }),
}));
vi.mock('../models/gateway.js', () => ({ listGatewayModels: async () => ({ providers: [{ id: 'rowboat', name: 'Rowboat', models: h.gatewayIds.map((id) => ({ id })) }] }) }));
vi.mock('../account/account.js', () => ({ isSignedIn: async () => h.signedIn }));
vi.mock('../models/reasoning.js', () => ({ directCallReasoningOptions: async () => ({}) }));
vi.mock('../analytics/usage.js', () => ({ captureLlmUsage: () => {} }));
vi.mock('../analytics/use_case.js', () => ({ withUseCase: (_: unknown, fn: () => unknown) => fn() }));

import { extractHuddle, pickExtractor, pickSonnet } from './huddle.js';

const reply = {
  summary: { done: [' Shipped the refresh fix '], broken: ['Thread pane flickers', ''], asked: ['File the Android icon issue'] },
  tasks: [
    { kind: 'pr', title: ' Stop the flicker ', detail: 'Throttle the observer.', quote: 'it flickers', asked: false },
    { kind: 'issue', title: '  ', detail: '', quote: '', asked: true },
  ],
};

beforeEach(() => {
  h.calls.length = 0;
  h.created.length = 0;
  h.signedIn = true;
  h.gatewayIds = ['anthropic/claude-sonnet-4.6', 'anthropic/claude-sonnet-5.5', 'gpt-5.6-terra', 'google/gemini-3.5-flash', 'google/gemini-3.5-flash-lite'];
  h.reply = reply;
});

describe('pickExtractor', () => {
  it('prefers GPT 5.6 Terra, else the newest Sonnet', () => {
    expect(pickExtractor(['anthropic/claude-sonnet-5', 'gpt-5.6-terra'])).toBe('gpt-5.6-terra');
    expect(pickExtractor(['anthropic/claude-sonnet-5', 'gpt-5.5'])).toBe('anthropic/claude-sonnet-5');
  });
});

describe('pickSonnet', () => {
  it('prefers Sonnet 5.5, else the newest Sonnet, else nothing', () => {
    expect(pickSonnet(['anthropic/claude-sonnet-4.6', 'anthropic/claude-sonnet-5.5'])).toBe('anthropic/claude-sonnet-5.5');
    expect(pickSonnet(['anthropic/claude-sonnet-4-5', 'anthropic/claude-sonnet-4.6', 'anthropic/claude-opus-4.8'])).toBe('anthropic/claude-sonnet-4.6');
    expect(pickSonnet(['google/gemini-3.5-flash'])).toBeNull();
  });
});

describe('extractHuddle', () => {
  it('uses the gateway extractor model, sends the agent and transcript, and tidies the result', async () => {
    const out = await extractHuddle({ agentName: 'Atlas', transcript: '  I shipped the fix. It flickers.  ' });
    expect(h.created).toEqual(['gpt-5.6-terra']);
    expect(h.calls[0]!.prompt).toBe('The agent is Atlas.\n\nTranscript:\nI shipped the fix. It flickers.');
    expect(h.calls[0]!.system).toMatch(/standup/);
    expect(out.summary).toEqual({ done: ['Shipped the refresh fix'], broken: ['Thread pane flickers'], asked: ['File the Android icon issue'] });
    expect(out.tasks).toEqual([{ kind: 'pr', title: 'Stop the flicker', detail: 'Throttle the observer.', quote: 'it flickers', asked: false }]);
  });

  it('falls back to the assistant model when not signed in to Rowboat', async () => {
    h.signedIn = false;
    await extractHuddle({ agentName: 'Atlas', transcript: 'hi' });
    expect(h.created).toEqual(['own/assistant']);
  });

  it('refuses an empty transcript', async () => {
    await expect(extractHuddle({ agentName: 'Atlas', transcript: '   ' })).rejects.toThrow(/Paste/);
  });
});

