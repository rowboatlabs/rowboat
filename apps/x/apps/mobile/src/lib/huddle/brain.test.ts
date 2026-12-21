import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HuddleToolEvent } from '@x/shared/dist/huddle.js';

import { extractHuddle, huddleTurn, postRecap } from './brain';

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
      reply({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'create_task', arguments: JSON.stringify({ title: 'Fix the Safari login bug', quote: 'Add a task to fix the Safari login bug.' }) } }] }),
      reply({ content: 'Made the task.' }),
    );
    // What is asked for is done in the Space during the call (2026-12-19): the Space's own tool, as the person.
    const done: Array<{ name: string; args: Record<string, unknown> }> = [];
    const client = {
      callTool: async (name: string, args: Record<string, unknown>) => {
        done.push({ name, args });
        return { text: 'Created.', isError: false };
      },
    } as unknown as NonNullable<Parameters<typeof huddleTurn>[2]>['client'];
    const events: HuddleToolEvent[] = [];
    const out = await huddleTurn(token, { agentName: 'Atlas', briefing: 'Who you are: Atlas.', lines, backend: true, turnId: 't1', where: { orgId: 'o', spaceId: 'S', agentId: 'atlas' } }, { client, onEvent: (e) => events.push(e) });
    expect(out.reply).toBe('Made the task.');
    expect(done).toEqual([{ name: 'create_task', args: { title: 'Fix the Safari login bug', spaceId: 'S' } }]);
    expect(events).toEqual([{ id: 't1:0', type: 'did', tool: 'create_task', label: 'Made a task: Fix the Safari login bug', quote: 'Add a task to fix the Safari login bug.' }]);
    expect(out.events).toHaveLength(1);
    // The person's token, the gateway's use-case headers, the Flash talker, and the tools as JSON Schema.
    expect(calls[0]!.url).toMatch(/\/v1\/llm\/chat\/completions$/);
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer tok');
    expect(calls[0]!.headers.get('x-rowboat-sub-use-case')).toBe('huddle_talker');
    expect(calls[0]!.body.model).toBe('google/gemini-3.8-flash');
    const tools = calls[0]!.body.tools as Array<{ function: { name: string; parameters: Record<string, unknown> } }>;
    const make = tools.find((t) => t.function.name === 'create_task')!;
    expect(make.function.parameters.type).toBe('object');
    expect(make.function.parameters.$schema).toBeUndefined();
    // The tool's result goes back before the second step.
    const second = calls[1]!.body.messages as Array<{ role: string; tool_call_id?: string }>;
    expect(second.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
  });

  it('refuses arguments that don’t fit the tool, in words the model reads', async () => {
    replies.push(
      reply({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ask_agent', arguments: '{"question":7}' } }] }),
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

  it('reads the recap with Terra, tidied', async () => {
    replies.push(reply({ content: '```json\n' + JSON.stringify({ done: [' Shipped the fix ', ''], broken: [], asked: [] }) + '\n```' }));
    const out = await extractHuddle(token, { agentName: 'Atlas', transcript: 'Me: shipped the fix.\nAtlas: Got it.' });
    expect(calls[0]!.body.model).toBe('gpt-5.6-terra');
    expect(calls[0]!.body.response_format).toMatchObject({ type: 'json_schema' });
    expect(out).toEqual(summary);
  });

  it('asks once more when the answer isn’t the JSON it asked for', async () => {
    replies.push(reply({ content: 'Sure! Here is the summary.' }), reply({ content: JSON.stringify(summary) }));
    const out = await extractHuddle(token, { agentName: 'Atlas', transcript: 'Me: shipped the fix.' });
    expect(out).toEqual(summary);
    expect(String((calls[1]!.body.messages as Array<{ content: string }>)[0]!.content)).toMatch(/Return ONLY a single valid JSON/);
  });
});

// Hanging up (2026-12-19): the recap is posted on its own, with nothing to approve.
describe('postRecap', () => {
  const posts: Array<{ spaceId: string; body: string; title: string | undefined }> = [];
  const spaces = {
    postMessage: async (spaceId: string, input: { body: string; session?: { title: string } }) => {
      posts.push({ spaceId, body: input.body, title: input.session?.title });
      return { message: { id: 'm1' } };
    },
  } as unknown as Parameters<typeof postRecap>[1];
  const call = { spaceId: 'S', agent: { id: 'atlas', name: 'Atlas' }, lines };
  beforeEach(() => {
    posts.length = 0;
  });

  it('posts the recap as the huddle’s thread', async () => {
    replies.push(reply({ content: JSON.stringify({ done: ['Shipped the fix'], broken: [], asked: [] }) }));
    expect(await postRecap(token, spaces, call)).toEqual({ posted: true, summary: { done: ['Shipped the fix'], broken: [], asked: [] } });
    expect(posts).toHaveLength(1);
    expect(posts[0]!.spaceId).toBe('S');
    expect(posts[0]!.body).toContain('**Huddle with Atlas**');
    expect(posts[0]!.body).toContain('- Shipped the fix');
    expect(posts[0]!.title).toMatch(/^Huddle with Atlas/);
    // The extractor read what was said.
    expect(String((calls[0]!.body.messages as Array<{ content: string }>)[1]!.content)).toContain('Safari login bug');
  });

  it('posts nothing when the recap says nothing', async () => {
    replies.push(reply({ content: JSON.stringify({ done: [' '], broken: [], asked: [] }) }));
    expect((await postRecap(token, spaces, call)).posted).toBe(false);
    expect(posts).toHaveLength(0);
  });
});
