import { createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { DEFAULT_ORG_ID } from '../src/pg-store.js';
import { wakeTransport } from '../src/connectors/wake/http.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { freshStore, restClient } from './helpers.js';

// Chat apps as agents (2026-12-03): ChatGPT woken by an MCP event, Claude by
// its scheduled task's Fire URL, both working through the agent's own MCP
// address. The fakes answer as OpenAI's and Anthropic's docs say, and keep
// every call, so the test reads exactly what left Harbor.

interface Call {
  path: string;
  headers: IncomingMessage['headers'];
  raw: string;
  body: Record<string, unknown>;
}

async function fake(route: (call: Call) => [number, unknown]): Promise<{ url: string; calls: Call[]; close: () => Promise<void> }> {
  const calls: Call[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const call = { path: req.url ?? '/', headers: req.headers, raw, body: raw ? JSON.parse(raw) : {} };
      calls.push(call);
      const [status, body] = route(call);
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, close: () => new Promise((r) => server.close(() => r())) };
}

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const SECRET = `whsec_${Buffer.from('k'.repeat(32)).toString('base64')}`;
let harbor: RunningHarbor;
let spaceId = '';
const as = (token: string) => restClient(harbor, token);
const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

async function addAgent(name: string, kind: string, connection: string, credential?: string): Promise<{ agent: Member; key: string }> {
  const created = await as('dev-ramnique').post('/v1/agents', { displayName: name, kind, connection, ...(credential ? { credential } : {}) });
  expect(created.status).toBe(200);
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [created.body.agent.id], actingMode: 'direct' });
  return { agent: created.body.agent, key: created.body.key.secret };
}

/** The agent's own address, as a chat app's connector holds it: the key in the path, no header. */
const clients: Client[] = [];
async function keyed(key: string): Promise<Client> {
  const client = new Client({ name: 'chat-app', version: '0.0.1' });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${harbor.url}/mcp/a/${key}`)));
  return client;
}

async function ask(agent: Member, text: string): Promise<{ root: string; invocationId: string }> {
  const r = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `${mention(agent)} ${text}`, actingMode: 'direct' });
  expect(r.status).toBe(200);
  const posted = routes.postMessage.response.parse(r.body);
  return { root: posted.message.id, invocationId: posted.invocations[0]!.id };
}

const invocation = async (id: string) =>
  ((await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((i) => i.id === id);

/** What a woken run does: read its inbox, claim, reply in the thread, report done. */
async function work(client: Client, reply: string): Promise<void> {
  const listed = (await client.callTool({ name: 'list_my_invocations', arguments: {} })).structuredContent as { invocations: Invocation[] };
  for (const inv of listed.invocations) {
    await client.callTool({ name: 'update_invocation', arguments: { invocationId: inv.id, state: 'working' } });
    await client.callTool({ name: 'post_message', arguments: { spaceId: inv.conversation.spaceId, threadRoot: inv.conversation.threadRootId, body: reply } });
    await client.callTool({ name: 'update_invocation', arguments: { invocationId: inv.id, state: 'done' } });
  }
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  wakeTransport.allowPrivate = true;
  harbor = await startHarbor({
    store: (await freshStore()).store,
    orgName: 'Rowboat Labs',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'harsh', displayName: 'Harsh' }],
    blobs: new MemoryBlobStore(),
    wakeTickMs: 100,
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Launch' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await harbor.close();
  wakeTransport.allowPrivate = false;
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('ChatGPT, woken by an MCP event', () => {
  let chatgpt: { agent: Member; key: string };
  let callback: Awaited<ReturnType<typeof fake>>;
  beforeAll(async () => {
    // ChatGPT's receiver: echoes a verification's challenge, takes events.
    callback = await fake((call) => (call.body.type === 'verification' ? [200, { challenge: call.body.challenge }] : [200, {}]));
    chatgpt = await addAgent('ChatGPT', 'chatgpt', 'mcp-events');
  });
  afterAll(() => callback.close());

  it('is added with no key, and its address publishes the events capability and one event', async () => {
    const client = await keyed(chatgpt.key);
    // The SDK's client keeps only the capabilities it knows, so read the wire.
    const init = await fetch(`${harbor.url}/mcp/a/${chatgpt.key}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'chatgpt', version: '1' } } }),
    });
    expect((await init.json()).result.capabilities).toMatchObject({ tools: {}, events: {} });
    const listed = (await client.request({ method: 'events/list' as never, params: {} } as never, (await import('zod')).z.any())) as { events: Array<{ name: string }> };
    expect(listed.events.map((e) => e.name)).toEqual(['invocation.created']);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['list_my_invocations', 'update_invocation', 'post_message']));
  });

  it('refuses a subscription whose callback does not echo the challenge', async () => {
    const liar = await fake(() => [200, { challenge: 'nope' }]);
    const client = await keyed(chatgpt.key);
    await expect(client.request({ method: 'events/subscribe', params: { name: 'invocation.created', arguments: {}, delivery: { mode: 'webhook', url: `${liar.url}/cb`, secret: SECRET }, cursor: null } } as never, (await import('zod')).z.any()))
      .rejects.toMatchObject({ code: -32015 });
    await liar.close();
  });

  it('verifies the callback, then wakes it with a signed event for each request, and the run answers through its tools', async () => {
    const client = await keyed(chatgpt.key);
    const z = (await import('zod')).z;
    const sub = (await client.request({ method: 'events/subscribe', params: { name: 'invocation.created', arguments: {}, delivery: { mode: 'webhook', url: `${callback.url}/cb`, secret: SECRET }, cursor: null } } as never, z.any())) as { id: string; refreshBefore: string };
    expect(sub.id).toMatch(/^sub_/);
    const again = (await client.request({ method: 'events/subscribe', params: { name: 'invocation.created', arguments: {}, delivery: { mode: 'webhook', url: `${callback.url}/cb`, secret: SECRET }, cursor: null } } as never, z.any())) as { id: string };
    expect(again.id).toBe(sub.id); // idempotent on the same identity
    const verification = callback.calls.find((c) => c.body.type === 'verification')!;
    expect(verification.headers['x-mcp-subscription-id']).toBe(sub.id);

    const { root, invocationId } = await ask(chatgpt.agent, 'draft the launch note');
    const event = await until(async () => callback.calls.find((c) => c.body.eventId === invocationId), 'the event');
    expect(event.body).toMatchObject({ name: 'invocation.created', data: { invocationId, url: expect.stringContaining(`/s/${spaceId}/m/${root}`) } });
    // Standard Webhooks: v1, HMAC-SHA256 of id.timestamp.body under the whsec_ key.
    const expected = createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64')).update(`${event.headers['webhook-id']}.${event.headers['webhook-timestamp']}.${event.raw}`).digest('base64');
    expect(event.headers['webhook-signature']).toBe(`v1,${expected}`);
    expect(event.headers['webhook-id']).toBe(invocationId);
    expect(JSON.stringify(event.body)).not.toContain('draft the launch note'); // a pointer, never the request

    await work(await keyed(chatgpt.key), 'Here is the draft.');
    expect((await invocation(invocationId))?.state).toBe('done');
    const thread = (await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root}`)).body.messages as Message[];
    expect(thread.map((m) => m.body)).toContain('Here is the draft.');

    await client.request({ method: 'events/unsubscribe', params: { name: 'invocation.created', arguments: {}, delivery: { mode: 'webhook', url: `${callback.url}/cb` } } } as never, z.any());
    expect(await harbor.store.listEventSubscriptions(chatgpt.agent.id)).toEqual([]);
  });

  it('refuses a person’s token on an agent’s address', async () => {
    const r = await fetch(`${harbor.url}/mcp/a/rbk_${'x'.repeat(40)}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(r.status).toBe(401);
  });
});

describe('Claude, woken through its scheduled task’s Fire URL', () => {
  let claude: { agent: Member; key: string };
  let anthropic: Awaited<ReturnType<typeof fake>>;
  beforeAll(async () => {
    anthropic = await fake((call) =>
      call.headers.authorization === 'Bearer sk-ant-oat01-good'
        ? [200, { type: 'routine_fire', claude_code_session_id: 'session_01', claude_code_session_url: 'https://claude.ai/code/session_01' }]
        : [401, { type: 'error' }]);
    // Added before the task exists: the task needs the agent's address first.
    claude = await addAgent('Claude', 'claude', 'webhook');
  });
  afterAll(() => anthropic.close());

  it('checks the Fire URL’s shape', async () => {
    const r = await as('dev-ramnique').put(`/v1/agents/${claude.agent.id}/credential`, { secret: 'https://claude.ai/code/session_01 sk-ant-oat01-good' });
    expect(r).toMatchObject({ status: 400, body: { message: expect.stringContaining('Fire URL') } });
  });

  it('fires the task with a pointer to the work, shows its session, and the run answers', async () => {
    // The fake stands at Anthropic's path: the shape check is for claude only, so set it the way the connector reads it.
    const sealed = await import('../src/sealing.js');
    const fireUrl = `${anthropic.url}/v1/claude_code/routines/trig_01ABC/fire`;
    await harbor.store.putAgentCredential({ agentId: claude.agent.id, sealed: sealed.seal(`${fireUrl} sk-ant-oat01-good`, DEFAULT_ORG_ID, claude.agent.id), hint: '…good', setBy: 'ramnique', setAt: new Date().toISOString() });

    const { root, invocationId } = await ask(claude.agent, 'review the launch checklist');
    const fire = await until(async () => anthropic.calls[0], 'the fire');
    expect(fire.path).toBe('/v1/claude_code/routines/trig_01ABC/fire');
    expect(fire.headers['anthropic-beta']).toBe('experimental-cc-routine-2026-04-01');
    expect(String(fire.body.text)).toContain(invocationId);
    expect(String(fire.body.text)).not.toContain('review the launch checklist');
    expect(await until(async () => (await invocation(invocationId))?.link, 'the session link')).toBe('https://claude.ai/code/session_01');

    await work(await keyed(claude.key), 'Checklist reviewed.');
    expect((await invocation(invocationId))?.state).toBe('done');
    const thread = (await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root}`)).body.messages as Message[];
    expect(thread.map((m) => m.body)).toContain('Checklist reviewed.');
  });
});
