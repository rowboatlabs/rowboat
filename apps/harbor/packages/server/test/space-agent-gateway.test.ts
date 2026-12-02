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
let url: string;
const seen: Array<{ auth: string | undefined; body: { model: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }>; stream?: boolean } }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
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
  url = `http://localhost:${(server.address() as AddressInfo).port}/v1/llm`;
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
