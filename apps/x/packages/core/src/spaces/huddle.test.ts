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
  tools: null as null | Record<string, { execute: (args: unknown) => Promise<string> }>,
  /** Set to script a turn: text pieces, and tool calls that run. */
  script: null as null | Array<string | { tool: string; args: unknown }>,
  results: [] as string[],
  client: undefined as unknown,
}));
vi.mock('./orgs.js', () => ({ getClient: () => { if (!h.client) throw new Error('unknown org'); return h.client; } }));
vi.mock('ai', () => ({
  isStepCount: (n: number) => n,
  tool: (t: unknown) => t,
  streamText: (args: { instructions: string; messages: Array<{ role: string; content: string }>; abortSignal?: AbortSignal; tools: typeof h.tools }) => {
    h.talks.push({ system: args.instructions, messages: args.messages });
    h.tools = args.tools;
    const stream = (async function* () {
      for (const step of h.script ?? []) {
        if (typeof step === 'string') { yield { type: 'text-delta', text: step }; continue; }
        yield { type: 'tool-call', toolName: step.tool };
        h.results.push(await h.tools![step.tool]!.execute(step.args));
        yield { type: 'finish-step' };
      }
      if (h.script) { yield { type: 'finish-step' }; return; }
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

import { extractHuddle, huddleTurn, fromThePerson, pickExtractor, pickFlash, pickSonnet, spoken, TalkerStream } from './huddle.js';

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
  h.script = null;
  h.results = [];
  h.client = undefined;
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
    await expect(extractHuddle({ agentName: 'Atlas', transcript: '   ' })).rejects.toThrow(/nothing to read/);
  });
});

describe('tasks are the person’s (2026-11-30)', () => {
  const task = (title: string, quote: string, asked = false) => ({ kind: 'pr' as const, title, detail: '', quote, asked });
  const call = [
    'You: What was done in the last session?',
    'sparta-ios: Last time, the goal was creating the Discord-inspired card mockup in the UI.',
    'sparta-ios: Also, Arjun flagged that people aren\'t showing up in DMs and images aren\'t working on mobile.',
    'You: Those issues have been resolved. A new update has been deployed.',
    'sparta-ios: Should I look at the push notification sound next?',
    'You: Yes, do that. And can you make the settings page scroll?',
  ].join('\n');
  const run = (...tasks: ReturnType<typeof task>[]) =>
    fromThePerson({ summary: { done: [], broken: [], asked: [] }, tasks }, call).tasks.map((t) => t.title);

  it('drops what the agent recalled, as in the reported huddle', () => {
    expect(run(
      task('Create the Discord-inspired card mockup', 'the goal was creating the Discord-inspired card mockup in the UI'),
      task('Fix missing people in DMs', 'people aren\'t showing up in DMs'),
      task('Fix mobile image loading', 'images aren\'t working on mobile'),
    )).toEqual([]);
  });

  it('keeps what the person asked for, and what they said yes to', () => {
    expect(run(
      task('Scroll the settings page', 'can you make the settings page scroll', true),
      task('Push notification sound', 'Yes, do that', true),
      task('Deploy', 'issues have been resolved. A new update'),
      task('Across two turns', 'a new update has been deployed yes do that'),
    )).toEqual(['Scroll the settings page', 'Push notification sound', 'Deploy', 'Across two turns']);
  });

  it('drops words nobody said, and keeps a quoteless task only when it was asked for', () => {
    expect(run(task('Invented', 'rewrite the billing service in rust'), task('No words', ''), task('Asked', '', true))).toEqual(['Asked']);
  });

  it('leaves a transcript alone that doesn’t say who spoke', () => {
    const out = { summary: { done: [], broken: [], asked: [] }, tasks: [task('Stop the flicker', 'it flickers')] };
    expect(fromThePerson(out, 'I shipped the fix.\nthe pane flickers now')).toBe(out);
  });

  it('is applied to what the extractor returns', async () => {
    h.reply = { summary: { done: [], broken: [], asked: [] }, tasks: [task('Old', 'people aren\'t showing up in DMs'), task('New', 'make the settings page scroll', true)] };
    expect((await extractHuddle({ agentName: 'sparta-ios', transcript: call })).tasks.map((t) => t.title)).toEqual(['New']);
    expect(h.calls[0]!.system).toContain('the person\'s latest word wins');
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

  // GPT-Live (2026-12-02): the voice is OpenAI's; this turn only does what it handed over and returns the result.
  it('works behind a GPT-Live voice: told it was handed over, not told how to talk', async () => {
    h.talkReply = 'Added the flicker fix as a PR.';
    const reply = await huddleTurn({
      agentName: 'Atlas',
      briefing: 'Merged #1402 yesterday.',
      backend: true,
      expect: 'reply',
      lines: [{ who: 'you', text: 'Add a fix for the flicker.' }, { who: 'agent', text: 'Sure, adding it.' }],
    });
    expect(reply).toEqual({ reply: 'Added the flicker fix as a PR.' });
    expect(h.talks[0]!.system).toMatch(/You work behind the voice of Atlas/);
    expect(h.talks[0]!.system).toContain('Merged #1402 yesterday.');
    expect(h.talks[0]!.system).not.toContain('SILENT');
    const last = h.talks[0]!.messages.at(-1) as { role: string; content: string };
    expect(last).toEqual({ role: 'user', content: expect.stringContaining('The voice handed this over to you just now') });
    // The classic call's nudge to reply is for a voice of its own; the backend never gets it.
    expect(JSON.stringify(h.talks[0]!.messages)).not.toContain('Call note');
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

  it('never speaks SILENT, even cut into pieces', async () => {
    const heard: string[] = [];
    const run = async (pieces: string[]) => {
      heard.length = 0;
      h.talkPieces = pieces;
      return huddleTurn({ agentName: 'Atlas', briefing: '', lines }, { onSentence: (s) => heard.push(s) });
    };
    expect(await run(['SI', 'LE', 'NT', '.', '\n'])).toEqual({ reply: '' });
    expect(heard).toEqual([]);
    // Words that only start like it are spoken.
    expect((await run(['Silently', ' failing. ', 'Ask', ' me later.'])).reply).toBe('Silently failing. Ask me later.');
  });

  it('is told when the person is waiting for it, after the transcript', async () => {
    h.talkReply = 'Good to hear.';
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines, expect: 'reply' });
    expect(h.talks[0]!.messages.map((m) => m.content)).toEqual(['What broke?', expect.stringMatching(/waiting.*not SILENT/)]);
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines, expect: 'waiting' });
    expect(h.talks[1]!.messages[1]!.content).toMatch(/quiet for a few seconds/);
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines });
    expect(h.talks[2]!.messages).toHaveLength(1);
    expect(new Set(h.talks.map((t) => t.system)).size).toBe(1);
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
    for (const c of '**Done.** See [#1402](https://x/1402). It "works." Next') out.push(...t.push(c));
    expect([...out, ...t.flush()]).toEqual(['Done.', 'See #1402.', 'It "works."', 'Next']);
    expect(t.flush()).toEqual([]);
  });
});

describe('spoken', () => {
  it('drops markdown and links so the voice reads plain words', () => {
    expect(spoken('**Done.** See [#1402](https://x/1402) `now`')).toBe('Done. See #1402 now');
    expect(spoken(' silent. ')).toBe('');
  });
});

describe('answers (phase 3)', () => {
  it('gives the talker what came back as an answer to tell', async () => {
    h.talkReply = 'It does not, so that is likely the flicker.';
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines: [{ who: 'you', text: 'Is it throttled?' }, { who: 'answer', text: 'No throttle in thread-resize-handle.tsx.' }] });
    expect(h.talks[0]!.messages[1]).toEqual({ role: 'user', content: 'Answer from checking: No throttle in thread-resize-handle.tsx.' });
  });
});

describe('tools in a turn (2026-11-30)', () => {
  const lines = [{ who: 'you' as const, text: 'Why does the pane flicker? And make the settings page scroll.' }];

  it('says its few words before the tool, reports what it did as it does it, and once more with the result', async () => {
    h.script = ['Sure, let me look', { tool: 'ask_agent', args: { question: 'Why does the pane flicker?' } }, 'Meanwhile, ', 'what else?'];
    const order: string[] = [];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines, turnId: 'T1' }, { onSentence: (s) => order.push(s), onEvent: (e) => order.push(e.type) });
    expect(order).toEqual(['Sure, let me look', 'asked', 'Meanwhile, what else?']);
    expect(out).toEqual({
      reply: 'Sure, let me look Meanwhile, what else?',
      events: [{ id: 'T1:0', type: 'asked', question: 'Why does the pane flicker?' }],
    });
  });

  it('can act without a word, and SILENT beside a tool is not spoken', async () => {
    h.script = ['SILENT', { tool: 'add_task', args: { kind: 'pr', title: 'Scroll the settings page', quote: 'make the settings page scroll' } }, 'Added.'];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines });
    expect(out.reply).toBe('Added.');
    expect(out.events).toMatchObject([{ type: 'task_added', task: { id: 't1', asked: true } }]);
  });

  it('does nothing more once the person has talked over it', async () => {
    const controller = new AbortController();
    h.script = ['Sure.', { tool: 'ask_agent', args: { question: 'x?' } }];
    const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines }, { signal: controller.signal, onSentence: () => controller.abort() });
    expect(out.events).toBeUndefined();
  });

  it('tells the talker the list and the questions out, after the transcript', async () => {
    h.talkReply = 'Okay.';
    await huddleTurn({
      agentName: 'Atlas', briefing: '', lines, expect: 'reply',
      tasks: [{ id: 't1', kind: 'pr', title: 'Fix the flicker', detail: '', quote: 'fix it', asked: true }],
      checks: [{ id: 'q1', question: 'Where is the pane?', seconds: 12, doing: 'Read pane.tsx' }],
    });
    const state = h.talks[0]!.messages[1]!.content;
    expect(state).toContain('t1 (PR) Fix the flicker');
    expect(state).toContain('q1 "Where is the pane?" (12s, now: Read pane.tsx)');
    expect(h.talks[0]!.messages[2]!.content).toMatch(/waiting/);
  });

  it('has lookups only where it knows the space, and talks on when the org is unknown', async () => {
    h.talkReply = 'Okay.';
    const where = { orgId: 'O', spaceId: 'S', agentId: 'A' };
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines });
    expect(Object.keys(h.tools!)).not.toContain('search_space');
    expect((await huddleTurn({ agentName: 'Atlas', briefing: '', lines, where })).reply).toBe('Okay.');
    expect(Object.keys(h.tools!)).not.toContain('search_space');
    h.client = {};
    await huddleTurn({ agentName: 'Atlas', briefing: '', lines, where });
    expect(Object.keys(h.tools!)).toEqual(expect.arrayContaining(['add_task', 'agent_status', 'ask_agent', 'calendar', 'cancel_question', 'edit_task', 'end_call', 'last_huddle', 'list_files', 'list_huddles', 'members', 'read_file', 'read_thread', 'recent_messages', 'remove_task', 'search_space', 'space_tasks']));
    // And the space agent's tools (2026-12-10); which ones is huddle-tools.test.ts.
    expect(Object.keys(h.tools!)).toEqual(expect.arrayContaining(['post_message', 'call_connection_tool']));
  });
});

describe('extracting what the call missed (2026-11-30)', () => {
  it('is told the agreed list and never returns it again', async () => {
    h.reply = { summary: { done: [], broken: [], asked: [] }, tasks: [
      { kind: 'pr', title: 'Make settings page scroll', detail: '', quote: 'make the settings page scroll', asked: true },
      { kind: 'issue', title: 'File the icon bug', detail: '', quote: 'file the icon bug', asked: true },
    ] };
    const out = await extractHuddle({
      agentName: 'Atlas',
      transcript: 'You: make the settings page scroll and file the icon bug\nAtlas: Added.',
      tasks: [{ id: 't1', kind: 'pr', title: 'Scroll the settings page', detail: '', quote: 'x', asked: true }],
    });
    expect(h.calls[0]!.prompt).toContain('Already on the task list');
    expect(h.calls[0]!.prompt).toContain('- Scroll the settings page');
    expect(out.tasks.map((t) => t.title)).toEqual(['File the icon bug']);
  });
});
