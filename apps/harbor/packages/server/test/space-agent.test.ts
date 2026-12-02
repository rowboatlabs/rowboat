import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mentionToken, type Member, type Message, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, restClient, startTestHarbor } from './helpers.js';

// The space agent (spec §8 The space agent, 2026-12-02), over the wire with a
// scripted model: an org admin's switch on a shared space, the guards that
// keep the agent in its space, and a mention answered by a turn of the
// desktop's agent loop run inside Harbor, writing a space file with its tools
// and remembering the thread on the next mention.

const ISSUER = 'https://auth.example.com';
const RAMNIQUE = '9b2f4c1e-0000-4000-8000-000000000001';

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  readonly keys = new Map<string, { customer: string; key: string; revoked: boolean }>();
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(customer: string, input: { ref: string; name: string }) {
    const key = `rbg_${input.ref}`;
    this.keys.set(input.ref, { customer, key, revoked: false });
    return { key, hint: key.slice(-4) };
  }
  async revokeGatewayKey(_customer: string, ref: string) {
    const k = this.keys.get(ref);
    if (k) k.revoked = true;
  }
}

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** The model: each step answers from the script, and every request is kept to read what the agent was told. */
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: Array<{ key: string | undefined; request: ModelStreamRequest }> = [];
  script: Step[] = [];
  registry(key: string | undefined): IModelRegistry {
    return {
      resolve: async (descriptor) => ({
        descriptor,
        encodeMessages: (messages) => messages as never,
        stream: (request) => this.step(key, request),
      }),
    };
  }
  private async *step(key: string | undefined, request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push({ key, request });
    const next = this.script.shift();
    if (!next) throw new Error('the script ran out');
    const { text, calls } = next(request);
    const content = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(calls ?? []).map((c, i) => ({ type: 'tool-call' as const, toolCallId: `call-${this.requests.length}-${i}`, toolName: c.name, arguments: c.args })),
    ];
    yield { type: 'completed', message: { role: 'assistant', content }, finishReason: calls?.length ? 'tool-calls' : 'stop', usage: {} };
  }
}

let harbor: RunningHarbor;
let billing: FakeBilling;
let models: ScriptedModels;
let spaceId: string;
let otherSpaceId: string;
let dmId: string;
let mcp: Client;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const turn = (enabled: boolean, client = admin(), id = spaceId) => client.post(`/v1/spaces/${id}/agent`, { enabled, actingMode: 'direct' });
const spaceOf = async (id = spaceId): Promise<Space> => ((await admin().get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.id === id)!;
const eventsOf = async (type: string) => (await harbor.store.listEventsAfter(spaceId, 0)).filter((e) => e.event.type === type);
const thread = async (root: string): Promise<Message[]> => {
  const page = (await gagan().get(`/v1/spaces/${spaceId}/threads/${root}`)).body as { root: Message; messages: Message[] };
  return [page.root, ...page.messages];
};

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  billing = new FakeBilling();
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models, billing, pollMs: 20 },
  });
  await harbor.store.putIdentity(ISSUER, RAMNIQUE, 'ramnique');
  spaceId = ((await admin().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space.id;
  otherSpaceId = ((await admin().post('/v1/spaces', { name: 'Design' })).body as { space: Space }).space.id;
  await admin().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  dmId = ((await admin().post('/v1/direct', { memberId: 'gagan' })).body as { space: Space }).space.id;
  mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});

afterAll(async () => {
  await mcp.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

let agent: Member;

describe('the switch', () => {
  it('is off until an org admin turns it on; members and DMs are refused', async () => {
    expect((await spaceOf()).agentId).toBeUndefined();
    expect((await turn(true, gagan())).status).toBe(403);
    expect((await turn(true, admin(), dmId)).body).toMatchObject({ code: 'invalid_request' });
    expect(await eventsOf('space_agent_changed')).toHaveLength(0);
  });

  it('on: an agent the admin owns joins the space, a super agent, with a gateway key billed to them', async () => {
    const res = await turn(true);
    expect(res.status).toBe(200);
    const space = (res.body as { space: Space }).space;
    expect(space.agentId).toBeDefined();
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    agent = roster.members.find((m) => m.id === space.agentId)!;
    expect(agent).toMatchObject({ kind: 'agent', ownerId: 'ramnique', agentKind: 'rowboat', agentConnection: 'builtin', displayName: 'Engineering agent' });
    expect(agent.superAgent).toBeDefined();
    expect(agent.personal).toBeUndefined();
    expect(billing.keys.get(agent.id)).toMatchObject({ customer: RAMNIQUE, revoked: false });
    expect(await eventsOf('space_agent_changed')).toHaveLength(1);
  });

  it('on again is a no-op: no event, the same agent', async () => {
    expect(((await turn(true)).body as { space: Space }).space.agentId).toBe(agent.id);
    expect(await eventsOf('space_agent_changed')).toHaveLength(1);
  });
});

describe('the agent stays in its space', () => {
  it('can’t be removed, deleted, DMed, added elsewhere or made personal', async () => {
    expect((await admin().post(`/v1/spaces/${spaceId}/members/${agent.id}/remove`, { actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request' });
    expect((await admin().delete(`/v1/agents/${agent.id}`)).body).toMatchObject({ code: 'invalid_request' });
    expect((await gagan().post('/v1/direct', { memberId: agent.id })).body).toMatchObject({ code: 'invalid_request' });
    expect((await admin().post(`/v1/spaces/${otherSpaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request' });
    expect((await admin().put(`/v1/agents/${agent.id}/personal`, { personal: true })).body).toMatchObject({ code: 'invalid_request' });
  });
});

describe('a mention', () => {
  let root: string;

  it('runs a turn of the agent loop: tools act as the agent, and its answer is posted in the thread', async () => {
    models.script = [
      (req) => {
        // It was told the space and the request, with tokens to mention people by.
        expect(req.systemPrompt).toContain('the agent of the space "Engineering"');
        expect(req.systemPrompt).toContain(mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' }));
        expect(req.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['post_message', 'read_thread', 'create_agent', 'file_write', 'wait_for_reply']));
        expect(req.tools.map((t) => t.name)).not.toContain('set_space_agent');
        return { calls: [{ name: 'file_write', args: { path: 'tasks.md', content: '- [ ] Ship the web login fix\n', reason: 'Gagan asked for a task list' } }] };
      },
      () => ({ text: `Added it to tasks.md, ${mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' })}.` }),
    ];
    const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} start a task list with the web login fix`;
    root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;

    const reply = await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');
    expect(reply.body).toContain('Added it to tasks.md');
    expect(models.requests[0]!.key).toBe(`rbg_${agent.id}`);

    const files = (await gagan().get(`/v1/spaces/${spaceId}/assets`)).body as { entries: Array<{ id: string; path: string }> };
    const tasks = files.entries.find((a) => a.path === 'tasks.md')!;
    expect(tasks).toBeDefined();
    const read = (await gagan().get(`/v1/spaces/${spaceId}/assets/${tasks.id}`)).body as { content: string; recentHistory: Array<{ attribution: { memberId: string }; threadRootId?: string }> };
    expect(read.content).toBe('- [ ] Ship the web login fix\n');
    expect(read.recentHistory[0]).toMatchObject({ attribution: { memberId: agent.id }, threadRootId: root });
  });

  it('remembers the thread on the next mention', async () => {
    const before = models.requests.length;
    models.script = [() => ({ text: 'Still one task.' })];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} how many tasks now?`, threadRoot: root, actingMode: 'direct' });
    await until(async () => (await thread(root)).filter((m) => m.author.memberId === agent.id).length === 2, 'the second reply');
    const told = JSON.stringify(models.requests[before]!.request.messages);
    expect(told).toContain('start a task list with the web login fix');
    expect(told).toContain('how many tasks now?');
  });

  it('a model failure fails the invocation with words, not silence', async () => {
    models.script = [];
    const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} anything`;
    const id = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;
    const failed = await until(async () => {
      const list = (await gagan().get(`/v1/spaces/${spaceId}/invocations?threadRootId=${id}`)).body as { invocations?: Array<{ state: string; error?: string }> };
      return list.invocations?.find((i) => i.state === 'failed');
    }, 'the failed invocation');
    expect(failed.error).toContain('script ran out');
  });
});

describe('its name', () => {
  const nameOf = async (id: string) => ((await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] }).members.find((m) => m.id === id)?.displayName;

  it('follows the space’s renames while it is the default, and stops once its owner names it', async () => {
    await admin().post(`/v1/spaces/${spaceId}/rename`, { name: 'Platform', actingMode: 'direct' });
    expect(await nameOf(agent.id)).toBe('Platform agent');
    expect((await admin().put(`/v1/agents/${agent.id}/name`, { displayName: 'Scout' })).status).toBe(200);
    await admin().post(`/v1/spaces/${spaceId}/rename`, { name: 'Engineering', actingMode: 'direct' });
    expect(await nameOf(agent.id)).toBe('Scout');
  });
});

describe('off', () => {
  it('deletes the agent over the agent face, and revokes its key', async () => {
    const result = await mcp.callTool({ name: 'set_space_agent', arguments: { spaceId, enabled: false } });
    expect(result.isError).toBeFalsy();
    expect((await spaceOf()).agentId).toBeUndefined();
    expect(billing.keys.get(agent.id)!.revoked).toBe(true);
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    expect(roster.members.find((m) => m.id === agent.id)).toBeUndefined();
    expect(await eventsOf('space_agent_changed')).toHaveLength(2);
  });

  it('on again with a name: the admin names the new agent', async () => {
    const space = ((await admin().post(`/v1/spaces/${spaceId}/agent`, { enabled: true, name: '  Ops   helper ', actingMode: 'direct' })).body as { space: Space }).space;
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    expect(roster.members.find((m) => m.id === space.agentId)!.displayName).toBe('Ops helper');
  });
});

describe('the space agent as an autonomous space’s DRI (2026-12-02)', () => {
  it('is the DRI when an admin makes an autonomous space and names none; others name an agent', async () => {
    const made = await admin().post('/v1/spaces', { name: 'Growth', autonomous: { charter: 'More of the right customers.' } });
    expect(made.body).toMatchObject({ space: { name: 'Growth' } });
    const space = (made.body as { space: Space }).space;
    expect(space.agentId).toBeDefined();
    expect(space).toMatchObject({ autonomous: true, dri: space.agentId });
    // A member who is no admin cannot turn a space's agent on, so names no DRI in vain: no space is made.
    const before = ((await gagan().get('/v1/spaces')).body as { spaces: Space[] }).spaces.length;
    const refused = await gagan().post('/v1/spaces', { name: 'Ops', autonomous: {} });
    expect(refused.status).toBe(403);
    expect(((await gagan().get('/v1/spaces')).body as { spaces: Space[] }).spaces.length).toBe(before);
  });

  it('never runs another space: a space agent is the DRI of its own space only', async () => {
    const first = (await spaceOf()).agentId ?? ((await turn(true)).body as { space: Space }).space.agentId!;
    const r = await admin().put(`/v1/spaces/${otherSpaceId}/autonomy`, { dri: first, actingMode: 'direct' });
    expect(r.status).toBe(400);
    expect((r.body as { message: string }).message).toContain('works only in its space');
    expect((await admin().put(`/v1/spaces/${spaceId}/autonomy`, { dri: first, actingMode: 'direct' })).status).toBe(200);
  });
});

