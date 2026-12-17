import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { wakeTransport } from '../src/connectors/wake/http.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { freshStore, restClient } from './helpers.js';

// Grok Bot as an agent (2026-12-09): added before its routine exists, given
// the routine's webhook URL and key after, woken by a POST that names the work
// and never carries it, and answering through the agent's own MCP address.

interface Call {
  path: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}

async function fake(route: (call: Call) => [number, unknown]): Promise<{ url: string; calls: Call[]; close: () => Promise<void> }> {
  const calls: Call[] = [];
  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const call = { path: req.url ?? '/', headers: req.headers, body: raw ? JSON.parse(raw) : {} };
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

let harbor: RunningHarbor;
let spaceId = '';
let xai: Awaited<ReturnType<typeof fake>>;
let grok: { agent: Member; key: string };
const clients: Client[] = [];
const as = (token: string) => restClient(harbor, token);

async function keyed(key: string): Promise<Client> {
  const client = new Client({ name: 'grok-bot', version: '0.0.1' });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${harbor.url}/mcp/a/${key}`)));
  return client;
}

async function ask(text: string): Promise<{ root: string; invocationId: string }> {
  const r = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `[@Grok Bot](#member:${grok.agent.id}) ${text}`, actingMode: 'direct' });
  expect(r.status).toBe(200);
  const posted = routes.postMessage.response.parse(r.body);
  return { root: posted.message.id, invocationId: posted.invocations[0]!.id };
}

const invocation = async (id: string) =>
  ((await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((i) => i.id === id);

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'f'.repeat(64);
  wakeTransport.allowPrivate = true;
  xai = await fake((call) => (call.headers.authorization === 'Bearer grok-key-good' ? [200, { ok: true }] : [401, { error: 'bad key' }]));
  harbor = await startHarbor({
    store: (await freshStore()).store,
    orgName: 'Rowboat Labs',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'harsh', displayName: 'Harsh' }],
    blobs: new MemoryBlobStore(),
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Launch' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  // Added with no wake URL: its routine needs the agent's address first.
  const created = await as('dev-ramnique').post('/v1/agents', { displayName: 'Grok Bot', kind: 'grok', connection: 'webhook' });
  expect(created.status).toBe(200);
  grok = { agent: created.body.agent, key: created.body.key.secret };
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [grok.agent.id], actingMode: 'direct' });
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await harbor.close();
  await xai.close();
  wakeTransport.allowPrivate = false;
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('Grok Bot, woken through its routine’s webhook', () => {
  it('opens its own MCP address on the key in the path, with the inbox tools', async () => {
    const tools = (await (await keyed(grok.key)).listTools()).tools.map((t) => t.name);
    expect(tools).toEqual(expect.arrayContaining(['list_my_invocations', 'update_invocation', 'post_message']));
  });

  it('refuses a key that is not an agent’s on that address', async () => {
    const r = await fetch(`${harbor.url}/mcp/a/rbk_${'x'.repeat(40)}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    expect(r.status).toBe(401);
  });

  it('says at once that it isn’t set up, while it has no wake URL', async () => {
    const { invocationId } = await ask('anything yet?');
    const failed = await until(async () => { const i = await invocation(invocationId); return i?.state === 'failed' ? i : undefined; }, 'the failure');
    expect(failed.error).toMatch(/^it isn’t set up yet\. Its owner can add the Grok webhook URL and key/);
    expect(xai.calls).toHaveLength(0);
    const test = await as('dev-ramnique').post(`/v1/agents/${grok.agent.id}/credential/test`);
    expect(test).toMatchObject({ status: 400, body: { message: 'Add the Grok webhook URL and key first.' } });
  });

  it('takes the URL and key once the routine exists, refusing one that is not public', async () => {
    wakeTransport.allowPrivate = false;
    const refused = await as('dev-ramnique').put(`/v1/agents/${grok.agent.id}/credential`, { secret: 'http://127.0.0.1:9/hook grok-key-good' });
    expect(refused).toMatchObject({ status: 400, body: { message: expect.stringContaining('https') } });
    wakeTransport.allowPrivate = true;
    const set = await as('dev-ramnique').put(`/v1/agents/${grok.agent.id}/credential`, { secret: `${xai.url}/routines/r1/webhook grok-key-good` });
    expect(set.status).toBe(200);
    // Its owner sees where it points, not the key's last characters.
    expect(set.body.credential.hint).toBe(new URL(xai.url).host);
  });

  it('Send test wakes the routine with no work, and only its owner may send one', async () => {
    const before = xai.calls.length;
    expect(await as('dev-ramnique').post(`/v1/agents/${grok.agent.id}/credential/test`)).toMatchObject({ status: 200, body: { ok: true } });
    expect(xai.calls).toHaveLength(before + 1);
    expect(xai.calls.at(-1)!.body).toMatchObject({ test: true });
    expect(xai.calls.at(-1)!.body.invocationId).toBeUndefined();
    expect((await as('dev-harsh').post(`/v1/agents/${grok.agent.id}/credential/test`)).status).toBe(403);
  });

  it('wakes the routine with a pointer to the work, and the run answers in the thread', async () => {
    const { root, invocationId } = await ask('summarise the launch checklist');
    const wake = await until(async () => xai.calls.find((c) => c.body.invocationId === invocationId), 'the wake');
    expect(wake.path).toBe('/routines/r1/webhook');
    expect(wake.headers.authorization).toBe('Bearer grok-key-good');
    expect(String(wake.body.text)).toContain(invocationId);
    expect(JSON.stringify(wake.body)).not.toContain('summarise the launch checklist');

    const client = await keyed(grok.key);
    const listed = (await client.callTool({ name: 'list_my_invocations', arguments: {} })).structuredContent as { invocations: Invocation[] };
    const inv = listed.invocations.find((i) => i.id === invocationId)!;
    expect(inv.trigger.body).toContain('summarise the launch checklist');
    await client.callTool({ name: 'update_invocation', arguments: { invocationId, state: 'working', activity: 'Reading the checklist' } });
    expect((await invocation(invocationId))).toMatchObject({ state: 'working', activity: 'Reading the checklist' });
    await client.callTool({ name: 'post_message', arguments: { spaceId, threadRoot: root, body: 'Three items left.' } });
    await client.callTool({ name: 'update_invocation', arguments: { invocationId, state: 'done' } });
    expect((await invocation(invocationId))?.state).toBe('done');
    const thread = (await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root}`)).body.messages as Message[];
    expect(thread.map((m) => m.body)).toContain('Three items left.');
  });

  it('fails the work and marks the key rejected when the routine refuses it', async () => {
    await as('dev-ramnique').put(`/v1/agents/${grok.agent.id}/credential`, { secret: `${xai.url}/routines/r1/webhook grok-key-revoked` });
    const { invocationId } = await ask('again');
    const failed = await until(async () => { const i = await invocation(invocationId); return i?.state === 'failed' ? i : undefined; }, 'the failure');
    expect(failed.error).toBe('Grok rejected the webhook key. Its owner can paste the key again on its page in Agents.');
    const test = await as('dev-ramnique').post(`/v1/agents/${grok.agent.id}/credential/test`);
    expect(test).toMatchObject({ status: 400, body: { message: 'Grok rejected the webhook key. Its owner can paste the key again on its page in Agents.' } });
  });
});
