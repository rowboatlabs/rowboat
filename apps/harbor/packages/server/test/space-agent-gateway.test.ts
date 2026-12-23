import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { LlmStreamEvent } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import { gatewayModels } from '../src/connectors/space-agent/models.js';

// The space agent's model call (2026-12-02) against a stand-in for Rowboat's
// LLM gateway, which speaks OpenAI's chat completions: the request carries
// the agent's key, its tools and the system prompt, and a streamed answer
// with a tool call comes back as the loop's events.

let server: Server;
let origin: string;
const searched: Array<{ auth: string | undefined; body: Record<string, unknown> }> = [];
let url: string;
const seen: Array<{ auth: string | undefined; body: { model: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }>; stream?: boolean } }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/v1/search/exa') {
        searched.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
        if (req.headers.authorization === 'Bearer rbg_broke') return void res.writeHead(402).end('{"error":"Not enough credits"}');
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ results: [{ title: 'Nvidia news', url: 'https://example.com/nvda', publishedDate: '2026-12-17', highlights: ['shares rose'], text: 'Body', extra: 1 }, { url: 'https://example.com/bare' }] }));
      }
      seen.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: unknown, finish: string | null = null, usage?: unknown) =>
        res.write(`data: ${JSON.stringify({ id: 'gen-1', model: 'Auto', created: 0, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`);
      chunk({ role: 'assistant', content: 'Writing it ' });
      chunk({ content: 'down.' });
      chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'file_write', arguments: '{"path":"tasks.md",' } }] });
      chunk({ tool_calls: [{ index: 0, function: { arguments: '"content":"- [ ] x","reason":"asked"}' } }] });
      chunk({}, 'tool_calls', { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  url = `${origin}/v1/llm`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('the gateway model', () => {
  it('streams one step: text and a tool call, on the agent’s key', async () => {
    const models = gatewayModels({ baseUrl: url });
    const resolved = await models.registry('rbg_agent').resolve(models.descriptor);
    const events: LlmStreamEvent[] = [];
    for await (const e of resolved.stream({
      systemPrompt: 'You are the agent of the space "Engineering".',
      messages: resolved.encodeMessages([{ role: 'user', content: 'start a task list' }]),
      tools: [{ toolId: 'space-agent:file_write', name: 'file_write', description: 'Write a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, execution: 'sync', requiresHuman: false }],
      parameters: {},
      signal: new AbortController().signal,
    })) events.push(e);

    expect(seen[0]!.auth).toBe('Bearer rbg_agent');
    expect(seen[0]!.body.model).toBe('Auto');
    expect(seen[0]!.body.stream).toBe(true);
    expect(seen[0]!.body.messages[0]!.role).toBe('system');
    expect(JSON.stringify(seen[0]!.body.messages[0]!.content)).toContain('You are the agent of the space');
    expect(seen[0]!.body.tools?.map((t) => t.function.name)).toEqual(['file_write']);

    const completed = events.find((e) => e.type === 'completed');
    expect(completed).toMatchObject({
      type: 'completed',
      finishReason: 'tool-calls',
      usage: { inputTokens: 12, outputTokens: 7 },
      message: { role: 'assistant', content: [{ type: 'text', text: 'Writing it down.' }, { type: 'tool-call', toolCallId: 'call_1', toolName: 'file_write', arguments: { path: 'tasks.md', content: '- [ ] x', reason: 'asked' } }] },
    });
  });

  it('refuses without a key', async () => {
    await expect(gatewayModels({ baseUrl: url }).registry(undefined).resolve({ provider: 'rowboat', model: 'Auto' })).rejects.toThrow('no model key');
  });
});

// Web search (2026-12-17): the backend's Exa proxy on the agent's own key, with the desktop's request.
describe('web search', () => {
  const models = () => gatewayModels({ baseUrl: url, searchUrl: `${origin}/v1/search/exa` });

  it('sends the desktop’s request on the agent’s key and reads the results', async () => {
    const results = await models().search!('rbg_agent', { query: 'nvidia', numResults: 50, category: 'news' }, new AbortController().signal);
    expect(searched.at(-1)).toEqual({
      auth: 'Bearer rbg_agent',
      body: { query: 'nvidia', numResults: 20, type: 'auto', contents: { text: { maxCharacters: 1000 }, highlights: true }, category: 'news' },
    });
    expect(results).toEqual([
      { title: 'Nvidia news', url: 'https://example.com/nvda', publishedDate: '2026-12-17', author: '', highlights: ['shares rose'], text: 'Body' },
      { title: '', url: 'https://example.com/bare', publishedDate: '', author: '', highlights: [], text: '' },
    ]);
  });

  it('leaves out the general category, and says when the account is out of credits', async () => {
    await models().search!('rbg_agent', { query: 'weather' , category: 'general' }, new AbortController().signal);
    expect(searched.at(-1)!.body).not.toHaveProperty('category');
    expect(searched.at(-1)!.body.numResults).toBe(5);
    await expect(models().search!('rbg_broke', { query: 'x' }, new AbortController().signal)).rejects.toThrow('out of credits');
  });

  it('is absent without a search address, and refuses without a key', async () => {
    expect(gatewayModels({ baseUrl: url }).search).toBeUndefined();
    await expect(models().search!(undefined, { query: 'x' }, new AbortController().signal)).rejects.toThrow('no key to search with');
  });
});
