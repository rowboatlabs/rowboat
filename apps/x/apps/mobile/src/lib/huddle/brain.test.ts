import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HuddleToolEvent } from '@x/shared/dist/huddle.js';

import { extractHuddle, huddleTurn } from './brain';

// The phone's backend turn and extractor (2026-12-12): the shared talker and
// tools, called over the gateway's chat route with the person's token.

type Call = { url: string; body: Record<string, unknown>; headers: Headers };
let calls: Call[] = [];
let replies: Array<Record<string, unknown>> = [];

const reply = (message: Record<string, unknown>) => ({ choices: [{ message }] });

beforeEach(() => {
  calls = [];
  replies = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (url.endsWith('/v1/llm/models')) {
      return new Response(JSON.stringify({ data: [{ id: 'google/gemini-3.8-flash' }, { id: 'gpt-5.6-terra' }] }), { status: 200 });
    }
    calls.push({ url, body: JSON.parse(String(init.body)), headers });
    return new Response(JSON.stringify(replies.shift() ?? reply({ content: '' })), { status: 200 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const token = async () => 'tok';
const lines = [
  { who: 'agent' as const, text: 'Hey, how is it going?' },
  { who: 'you' as const, text: 'Good. Add a task to fix the Safari login bug.' },
];

describe('huddleTurn', () => {
  it('runs a tool the model calls, tells what it did at once, and returns its words', async () => {
    replies.push(
      reply({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'add_task', arguments: JSON.stringify({ kind: 'pr', title: 'Fix the Safari login bug', detail: '', quote: 'fix the Safari login bug' }) } }] }),
      reply({ content: 'Added it to the list.' }),
    );
    const events: HuddleToolEvent[] = [];
    const out = await huddleTurn(token, { agentName: 'Atlas', briefing: 'Who you are: Atlas.', lines, backend: true, turnId: 't1' }, { onEvent: (e) => events.push(e) });
    expect(out.reply).toBe('Added it to the list.');
    expect(events.map((e) => e.type)).toEqual(['task_added']);
    expect(out.events).toHaveLength(1);
    // The person's token, the gateway's use-case headers, the Flash talker, and the tools as JSON Schema.
    expect(calls[0]!.url).toMatch(/\/v1\/llm\/chat\/completions$/);
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer tok');
    expect(calls[0]!.headers.get('x-rowboat-sub-use-case')).toBe('huddle_talker');
    expect(calls[0]!.body.model).toBe('google/gemini-3.8-flash');
    const tools = calls[0]!.body.tools as Array<{ function: { name: string; parameters: Record<string, unknown> } }>;
    const add = tools.find((t) => t.function.name === 'add_task')!;
    expect(add.function.parameters.type).toBe('object');
    expect(add.function.parameters.$schema).toBeUndefined();
    // The tool's result goes back before the second step.
    const second = calls[1]!.body.messages as Array<{ role: string; tool_call_id?: string }>;
    expect(second.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
  });

  it('refuses arguments that don’t fit the tool, in words the model reads', async () => {
    replies.push(
      reply({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'add_task', arguments: '{"kind":"nope"}' } }] }),
      reply({ content: 'Sorry, say that again?' }),
    );
    const out = await huddleTurn(token, { agentName: 'Atlas', briefing: '', lines, backend: true });
    expect(out.reply).toBe('Sorry, say that again?');
    expect(out.events).toBeUndefined();
    const tool = (calls[1]!.body.messages as Array<{ role: string; content: string }>).at(-1)!;
    expect(tool.content).toMatch(/don’t fit/);
  });

  it('says nothing when nothing has been said', async () => {
    expect(await huddleTurn(token, { agentName: 'Atlas', briefing: '', lines: [], backend: true })).toEqual({ reply: '' });
    expect(calls).toHaveLength(0);
  });
});

describe('extractHuddle', () => {
  const summary = { done: ['Shipped the fix'], broken: [], asked: [] };

  it('reads the summary with Terra and keeps only tasks the call missed, in the person’s words', async () => {
    replies.push(reply({ content: '```json\n' + JSON.stringify({ summary, tasks: [
      { kind: 'pr', title: 'Fix the Safari login bug', detail: '', quote: 'fix the Safari login bug', asked: true },
      { kind: 'issue', title: 'Android icons', detail: '', quote: 'the Android icons are wrong', asked: false },
    ] }) + '\n```' }));
    const out = await extractHuddle(token, {
      agentName: 'Atlas',
      transcript: 'Me: fix the Safari login bug. Also the Android icons are wrong.\nAtlas: Got it.',
      tasks: [{ id: 't1', kind: 'pr', title: 'Fix the Safari login bug', detail: '', quote: '', asked: true }],
    });
    expect(calls[0]!.body.model).toBe('gpt-5.6-terra');
    expect(calls[0]!.body.response_format).toMatchObject({ type: 'json_schema' });
    expect(out.summary).toEqual(summary);
    expect(out.tasks.map((t) => t.title)).toEqual(['Android icons']);
  });

  it('asks once more when the answer isn’t the JSON it asked for', async () => {
    replies.push(reply({ content: 'Sure! Here is the summary.' }), reply({ content: JSON.stringify({ summary, tasks: [] }) }));
    const out = await extractHuddle(token, { agentName: 'Atlas', transcript: 'Me: shipped the fix.' });
    expect(out.summary).toEqual(summary);
    expect(String((calls[1]!.body.messages as Array<{ content: string }>)[0]!.content)).toMatch(/Return ONLY a single valid JSON/);
  });
});
