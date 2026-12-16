import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { schedulePlatform, SCHEDULE_WORDS } from '../src/connectors/wake/schedule.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { freshStore, restClient } from './helpers.js';

// Muse as an agent (2026-12-16): added with no key, never called by Harbor,
// and answering when its own scheduled task checks in through the agent's MCP
// address. Work no check picks up fails with a line that says why.

let harbor: RunningHarbor;
let spaceId = '';
let muse: { agent: Member; key: string };
const clients: Client[] = [];
const as = (token: string) => restClient(harbor, token);

async function keyed(key: string): Promise<Client> {
  const client = new Client({ name: 'muse', version: '0.0.1' });
  clients.push(client);
  await client.connect(new StreamableHTTPClientTransport(new URL(`${harbor.url}/mcp/a/${key}`)));
  return client;
}

async function ask(text: string): Promise<{ root: string; invocationId: string }> {
  const r = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `[@Muse](#member:${muse.agent.id}) ${text}`, actingMode: 'direct' });
  expect(r.status).toBe(200);
  const posted = routes.postMessage.response.parse(r.body);
  return { root: posted.message.id, invocationId: posted.invocations[0]!.id };
}

const invocation = async (id: string) =>
  ((await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((i) => i.id === id);

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'f'.repeat(64);
  harbor = await startHarbor({
    store: (await freshStore()).store,
    orgName: 'Rowboat Labs',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'harsh', displayName: 'Harsh' }],
    blobs: new MemoryBlobStore(),
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Launch' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  const created = await as('dev-ramnique').post('/v1/agents', { displayName: 'Muse', kind: 'muse', connection: 'schedule' });
  expect(created.status).toBe(200);
  muse = { agent: created.body.agent, key: created.body.key.secret };
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [muse.agent.id], actingMode: 'direct' });
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.close()));
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('Muse, checking its work on its own schedule', () => {
  it('takes no key, at Add or after', async () => {
    const withKey = await as('dev-ramnique').post('/v1/agents', { displayName: 'Muse 2', kind: 'muse', connection: 'schedule', credential: 'anything' });
    expect(withKey.status).toBe(400);
    const set = await as('dev-ramnique').put(`/v1/agents/${muse.agent.id}/credential`, { secret: 'anything' });
    expect(set).toMatchObject({ status: 400, body: { message: 'A Muse needs no key: it checks for its work on its own schedule.' } });
  });

  it('leaves a mention waiting for the next check, and the check answers in the thread', async () => {
    const { root, invocationId } = await ask('what changed in the launch plan?');
    // Harbor calls no one: the work waits, neither started nor failed.
    await new Promise((r) => setTimeout(r, 200));
    expect((await invocation(invocationId))?.state).toBe('pending');

    const client = await keyed(muse.key);
    const listed = (await client.callTool({ name: 'list_my_invocations', arguments: {} })).structuredContent as { invocations: Invocation[] };
    expect(listed.invocations.find((i) => i.id === invocationId)?.trigger.body).toContain('what changed in the launch plan?');
    await client.callTool({ name: 'update_invocation', arguments: { invocationId, state: 'working', activity: 'Reading the plan' } });
    await client.callTool({ name: 'post_message', arguments: { spaceId, threadRoot: root, body: 'Two dates moved.' } });
    await client.callTool({ name: 'update_invocation', arguments: { invocationId, state: 'done' } });
    expect((await invocation(invocationId))?.state).toBe('done');
    const thread = (await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root}`)).body.messages as Message[];
    expect(thread.map((m) => m.body)).toContain('Two dates moved.');
  });

  it('fails work no check picks up, saying what to look at', async () => {
    const { invocationId } = await ask('anyone there?');
    // The org's own connector waits two hours; one with no wait shows what the thread reads.
    const failures: Array<{ id: string; error: string }> = [];
    const running = schedulePlatform({ pickupMs: -1, tickMs: 60_000 }).start({
      agent: muse.agent,
      service: { now: () => new Date().toISOString(), listAgentInvocations: async () => [await invocation(invocationId)], failPendingInvocation: async (_ctx: unknown, id: string, error: string) => failures.push({ id, error }) },
      ctx: { memberId: muse.agent.id, agent: true },
      log: () => {},
    } as never);
    for (let i = 0; i < 100 && failures.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await running.stop();
    expect(failures).toEqual([{ id: invocationId, error: SCHEDULE_WORDS.unclaimed }]);
  });
});
