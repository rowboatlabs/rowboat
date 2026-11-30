import { beforeEach, describe, expect, it, vi } from 'vitest';

// Huddles phase 1 (2026-11-24): the model is stubbed; what is checked is which
// model is picked, what it is asked, and what comes back to the review screen.

const h = vi.hoisted(() => ({
  calls: [] as Array<{ system?: string; prompt: string }>,
  created: [] as string[],
  signedIn: true,
  gatewayIds: [] as string[],
  reply: null as unknown,
  talks: [] as Array<{ system: string; messages: Array<{ role: string; content: string }> }>,
  talkReply: '',
  talkPieces: null as string[] | null,
  talkError: null as unknown,
}));
vi.mock('ai', () => ({
  streamText: (args: { instructions: string; messages: Array<{ role: string; content: string }>; abortSignal?: AbortSignal }) => {
    h.talks.push({ system: args.instructions, messages: args.messages });
    const stream = (async function* () {
      for (const text of h.talkPieces ?? [h.talkReply]) {
        if (args.abortSignal?.aborted) { yield { type: 'abort' }; return; }
        yield { type: 'text-delta', text };
      }
      if (h.talkError) yield { type: 'error', error: h.talkError };
    })();
    return { stream, usage: Promise.resolve({}) };
  },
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

import { extractHuddle, huddleTurn, parseTalker, pickExtractor, pickFlash, pickSonnet, spoken, TalkerStream } from './huddle.js';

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
  h.talks.length = 0;
  h.talkPieces = null;
  h.talkError = null;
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

describe('pickFlash', () => {
  it('prefers Gemini 3.8 Flash, else the newest Flash that is not Lite or image', () => {
    expect(pickFlash(['google/gemini-3.5-flash', 'google/gemini-3.8-flash'])).toBe('google/gemini-3.8-flash');
    expect(pickFlash(['google/gemini-2.5-flash', 'google/gemini-3.5-flash', 'google/gemini-3.5-flash-lite', 'google/gemini-2.5-flash-image'])).toBe('google/gemini-3.5-flash');
    expect(pickFlash(['anthropic/claude-sonnet-5.5'])).toBeNull();
  });
});

describe('huddleTurn', () => {
  it('speaks as the agent on the gateway Flash, with the briefing and the whole transcript', async () => {
    h.talkReply = 'Got it. Is that on web too?';
    const reply = await huddleTurn({
      agentName: 'Atlas',
      briefing: 'Merged #1402 yesterday.',
      lines: [{ who: 'you', text: 'The pane flickers.' }, { who: 'agent', text: 'Since when?' }, { who: 'you', text: 'Today.' }],
    });
    expect(reply).toEqual({ reply: 'Got it. Is that on web too?' });
    expect(h.created).toEqual(['google/gemini-3.5-flash']);
    expect(h.talks[0]!.system).toMatch(/You are Atlas/);
    expect(h.talks[0]!.system).toContain('Merged #1402 yesterday.');
    expect(h.talks[0]!.messages).toEqual([
      { role: 'user', content: 'The pane flickers.' },
      { role: 'assistant', content: 'Since when?' },
      { role: 'user', content: 'Today.' },
    ]);
  });

  it('stays quiet on SILENT and says nothing with no transcript', async () => {
    h.talkReply = 'SILENT';
    expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines: [{ who: 'you', text: 'So, um' }] })).toEqual({ reply: '' });
    expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines: [] })).toEqual({ reply: '' });
    expect(h.talks).toHaveLength(1);
  });
});

describe('streamed replies (2026-11-30)', () => {
  const lines = [{ who: 'you' as const, text: 'What broke?' }];

  it('hands each sentence over as it is finished, whatever the pieces', async () => {
    h.talkPieces = ['The thr', 'ead pane. Is ', 'v1.2 on web too? ', 'Ok', 'ay'];
    const heard: string[] = [];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines }, { onSentence: (s) => heard.push(s) });
    expect(heard).toEqual(['The thread pane.', 'Is v1.2 on web too?', 'Okay']);
    expect(out).toEqual({ reply: 'The thread pane. Is v1.2 on web too? Okay' });
  });

  it('never speaks SILENT or the ASK line, even cut into pieces', async () => {
    const heard: string[] = [];
    const run = async (pieces: string[]) => {
      heard.length = 0;
      h.talkPieces = pieces;
      return huddleTurn({ agentName: 'Atlas', briefing: '', lines }, { onSentence: (s) => heard.push(s) });
    };
    expect(await run(['SI', 'LE', 'NT', '.', '\n'])).toEqual({ reply: '' });
    expect(heard).toEqual([]);
    expect(await run(['Let me look.', '\nA', 'SK', ': Is the observer throttled? Or ', 'debounced?'])).toEqual({
      reply: 'Let me look.', question: 'Is the observer throttled? Or debounced?',
    });
    expect(heard).toEqual(['Let me look.']);
    expect(await run(['ASK: Is it ', 'throttled?'])).toEqual({ reply: '', question: 'Is it throttled?' });
    expect(heard).toEqual([]);
    // Words that only start like them are spoken.
    expect((await run(['Silently', ' failing. ', '\nAsk', ' me later.'])).reply).toBe('Silently failing. Ask me later.');
  });

  it('stops where the person talked over it', async () => {
    h.talkPieces = ['One. ', 'Two. ', 'Three. '];
    const controller = new AbortController();
    const heard: string[] = [];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines }, {
      signal: controller.signal,
      onSentence: (s) => { heard.push(s); controller.abort(); },
    });
    expect(heard).toEqual(['One.']);
    expect(out).toEqual({ reply: 'One.' });
  });

  it('throws what the stream reports, so the call can say why', async () => {
    h.talkPieces = [];
    h.talkError = new Error('Forbidden');
    await expect(huddleTurn({ agentName: 'Atlas', briefing: '', lines })).rejects.toThrow('Forbidden');
  });

  it('cuts the same sentences one character at a time', () => {
    const t = new TalkerStream();
    const out: string[] = [];
    for (const c of '**Done.** See [#1402](https://x/1402). It "works." Next\nASK: what now?') out.push(...t.push(c));
    const end = t.end();
    expect([...out, ...end.rest]).toEqual(['Done.', 'See #1402.', 'It "works."', 'Next']);
    expect(end.question).toBe('what now?');
  });
});

describe('spoken', () => {
  it('drops markdown and links so the voice reads plain words', () => {
    expect(spoken('**Done.** See [#1402](https://x/1402) `now`')).toBe('Done. See #1402 now');
    expect(spoken(' silent. ')).toBe('');
  });
});

describe('background questions (phase 3)', () => {
  it('pulls the ASK line out of the reply', () => {
    expect(parseTalker('Let me check that.\nASK: Does ThreadResizeHandle throttle its observer?')).toEqual({
      reply: 'Let me check that.',
      question: 'Does ThreadResizeHandle throttle its observer?',
    });
    expect(parseTalker('Got it.')).toEqual({ reply: 'Got it.' });
  });

  it('gives the talker what came back as an answer to tell', async () => {
    h.talkReply = 'It does not, so that is likely the flicker.';
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines: [{ who: 'you', text: 'Is it throttled?' }, { who: 'answer', text: 'No throttle in thread-resize-handle.tsx.' }] });
    expect(h.talks[0]!.messages[1]).toEqual({ role: 'user', content: 'Answer from checking: No throttle in thread-resize-handle.tsx.' });
  });
});
