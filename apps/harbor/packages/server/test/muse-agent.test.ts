import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type AgentSignal, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { watchPlatform, WATCH_WORDS } from '../src/connectors/watch/index.js';
import { signalLimits } from '../src/core/agents.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { freshStore, restClient } from './helpers.js';

// Muse as an agent (2026-12-17): added with no key, never called by Harbor.
// It checks its signal, a public address that says only whether work waits
// and since when, and when that changes signs in to /mcp with its own key,
// reads its work with the recent conversation, and answers and finishes in
// one call. Work no check picks up fails with a line that says why.

let harbor: RunningHarbor;
let spaceId = '';
let muse: { agent: Member; key: string };
const clients: Client[] = [];
const as = (token: string) => restClient(harbor, token);

async function signedIn(key: string): Promise<Client> {
  const client = new Client({ name: 'muse', version: '0.0.1' });
  clients.push(client);
  // Muse keeps its key in its connector's secure field: a header, never the URL.
  await client.connect(new StreamableHTTPClientTransport(new URL(`${harbor.url}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  return client;
}

async function ask(text: string): Promise<{ root: string; invocationId: string; createdAt: string }> {
  const r = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `[@Muse](#member:${muse.agent.id}) ${text}`, actingMode: 'direct' });
  expect(r.status).toBe(200);
  const posted = routes.postMessage.response.parse(r.body);
  return { root: posted.message.id, invocationId: posted.invocations[0]!.id, createdAt: posted.invocations[0]!.createdAt };
}

const invocation = async (id: string) =>
  ((await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((i) => i.id === id);
const signal = async (): Promise<AgentSignal> => (await as('dev-ramnique').get(`/v1/agents/${muse.agent.id}/signal`)).body.signal;
const note = async (url: string, since?: string) => {
  const r = await fetch(since ? `${url}?since=${encodeURIComponent(since)}` : url);
  return { status: r.status, body: await r.json() as { events: Array<{ id: string; type: string; at: string }>; cursor: string }, cache: r.headers.get('cache-control'), retryAfter: r.headers.get('retry-after') };
};
let cursor = '';

beforeAll(async () => {
  harbor = await startHarbor({
    store: (await freshStore()).store,
    orgName: 'Rowboat Labs',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'harsh', displayName: 'Harsh' }],
    blobs: new MemoryBlobStore(),
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Launch' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  const created = await as('dev-ramnique').post('/v1/agents', { displayName: 'Muse', kind: 'muse', connection: 'watch' });
  expect(created.status).toBe(200);
  muse = { agent: created.body.agent, key: created.body.key.secret };
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [muse.agent.id], actingMode: 'direct' });
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await harbor.close();
  signalLimits.readsPerMinute = 20;
});

describe('Muse, checking its signal', () => {
  it('takes no key from its owner, at Add or after', async () => {
    const withKey = await as('dev-ramnique').post('/v1/agents', { displayName: 'Muse 2', kind: 'muse', connection: 'watch', credential: 'anything' });
    expect(withKey.status).toBe(400);
    const set = await as('dev-ramnique').put(`/v1/agents/${muse.agent.id}/credential`, { secret: 'anything' });
    expect(set.status).toBe(400);
  });

  it('has a signal only its owner sees; a first read hands out a cursor and no events', async () => {
    expect((await as('dev-harsh').get(`/v1/agents/${muse.agent.id}/signal`)).status).toBe(403);
    const { url } = await signal();
    expect(url).toMatch(/\/v1\/signals\/rbs_/);
    expect((await signal()).url).toBe(url); // made once, the same on every read
    signalLimits.readsPerMinute = 1;
    const first = await note(url);
    expect(first).toMatchObject({ status: 200, body: { events: [] }, cache: 'no-store' });
    cursor = first.body.cursor;
    // Past the limit: refused, saying when to come back.
    const limited = await note(url, cursor);
    expect(limited.status).toBe(429);
    expect(Number(limited.retryAfter)).toBeGreaterThan(0);
    signalLimits.readsPerMinute = 1_000;
    expect((await signal()).polledAt).toBeDefined();
    // Nothing new: no events, the same cursor.
    expect((await note(url, cursor)).body).toEqual({ events: [], cursor });
  });

  it('hands out new work as an id, a type and a time, and moves the cursor past it', async () => {
    const { invocationId, createdAt } = await ask('what changed in the launch plan?');
    const { url } = await signal();
    const { body } = await note(url, cursor);
    expect(body).toEqual({ events: [{ id: invocationId, type: 'work', at: createdAt }], cursor: createdAt });
    expect(JSON.stringify(body)).not.toContain('launch plan');
    // Claimed as the check sees it (2026-12-21): the thread shows Muse working, as any connector's acknowledge does.
    expect((await invocation(invocationId))?.state).toBe('working');
    // Still handed out after the old cursor, so a note lost on its way is read again.
    expect((await note(url, cursor)).body.events).toEqual([{ id: invocationId, type: 'work', at: createdAt }]);
    cursor = body.cursor;
    expect((await note(url, cursor)).body).toEqual({ events: [], cursor });
  });

  it('hands over the work with its conversation, and takes the answer and done in one call', async () => {
    const client = await signedIn(muse.key);
    const listed = (await client.callTool({ name: 'list_my_invocations', arguments: {} })).structuredContent as { invocations: Array<Invocation & { thread?: string }> };
    const inv = listed.invocations.find((i) => i.trigger.body.includes('what changed in the launch plan?'))!;
    expect(inv.thread).toContain('what changed in the launch plan?');
    await client.callTool({ name: 'update_invocation', arguments: { invocationId: inv.id, state: 'done', reply: 'Two dates moved.' } });
    expect((await invocation(inv.id))?.state).toBe('done');
    const thread = (await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${inv.conversation.threadRootId}`)).body.messages as Message[];
    expect(thread.map((m) => m.body)).toContain('Two dates moved.');
  });

  it('is tested by a ping its next read of its work answers', async () => {
    const tested = (await as('dev-ramnique').post(`/v1/agents/${muse.agent.id}/signal/test`)).body.signal as AgentSignal;
    expect(tested.testedAt).toBeDefined();
    expect(tested.testAnsweredAt).toBeUndefined();
    const { body } = await note(tested.url, cursor);
    expect(body.events).toEqual([{ id: expect.stringMatching(/^ping-/), type: 'ping', at: tested.testedAt }]);
    await (await signedIn(muse.key)).callTool({ name: 'list_my_invocations', arguments: {} });
    expect((await signal()).testAnsweredAt).toBeDefined();
    expect((await note(tested.url, cursor)).body.events).toEqual([]);
  });

  it('gets a new address when the old one leaks, and the old one stops', async () => {
    const old = (await signal()).url;
    const replaced = (await as('dev-ramnique').post(`/v1/agents/${muse.agent.id}/signal/replace`)).body.signal as AgentSignal;
    expect(replaced.url).not.toBe(old);
    expect((await note(old)).status).toBe(404);
    expect((await note(replaced.url)).status).toBe(200);
  });

  it('fails work no check picks up, saying what to look at', async () => {
    const { invocationId } = await ask('anyone there?');
    // The org's own connector waits fifteen minutes; one with no wait shows what the thread reads.
    const failures: Array<{ id: string; error: string }> = [];
    const running = watchPlatform({ pickupMs: -1, tickMs: 60_000 }).start({
      agent: muse.agent,
      service: { now: () => new Date().toISOString(), listAgentInvocations: async () => [await invocation(invocationId)], failPendingInvocation: async (_ctx: unknown, id: string, error: string) => failures.push({ id, error }) },
      ctx: { memberId: muse.agent.id, agent: true },
      log: () => {},
    } as never);
    for (let i = 0; i < 100 && failures.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await running.stop();
    expect(failures).toEqual([{ id: invocationId, error: WATCH_WORDS.unclaimed }]);
  });

  it('fails work a check claimed that Muse never reported on, and leaves work it reports on', async () => {
    const claimed = { id: 'claimed', state: 'working', updatedAt: new Date(0).toISOString() } as Invocation;
    const reporting = { ...claimed, id: 'reporting', activity: 'Reading the plan' } as Invocation;
    const failed: Array<{ id: string; error?: string }> = [];
    const running = watchPlatform({ pickupMs: 60_000, tickMs: 60_000 }).start({
      agent: muse.agent,
      service: { now: () => new Date(120_000).toISOString(), listAgentInvocations: async () => [claimed, reporting], updateInvocation: async (_ctx: unknown, id: string, u: { error?: string }) => failed.push({ id, error: u.error }) },
      ctx: { memberId: muse.agent.id, agent: true },
      log: () => {},
    } as never);
    for (let i = 0; i < 100 && failed.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await running.stop();
    expect(failed).toEqual([{ id: 'claimed', error: WATCH_WORDS.unclaimed }]);
  });
});
