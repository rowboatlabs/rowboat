import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mentionToken, type Member, type Message, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, restClient, startTestHarbor } from './helpers.js';

// A person's Home (spec §5 Home, 2026-12-24), over the wire with a scripted
// model: opening one, its members following the spaces its owner is in, what
// it refuses of a space's settings, and what fills it: a proactive space's
// check-in (check-ins.test.ts), handed the Homes of the people there.

const ISSUER = 'https://auth.example.com';

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(_customer: string, input: { ref: string; name: string }) {
    return { key: `rbg_${input.ref}`, hint: input.ref.slice(-4) };
  }
  async revokeGatewayKey() {}
}

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** The model: each step answers from the script, and every request is kept to read what the agent was told. */
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: ModelStreamRequest[] = [];
  script: Step[] = [];
  registry(): IModelRegistry {
    return {
      resolve: async (descriptor) => ({
        descriptor,
        encodeMessages: (messages) => messages as never,
        stream: (request) => this.step(request),
      }),
    };
  }
  private async *step(request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push(request);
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

const end: Step = () => ({ text: 'Done.' });

let harbor: RunningHarbor;
let models: ScriptedModels;
let engineering: Space;
let design: Space;
let home: Space;
let mcp: Client;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const spaceOf = async (id: string, client = admin()): Promise<Space> => ((await client.get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.id === id)!;
const membersOf = async (id: string, client = gagan()) => ((await client.get(`/v1/spaces/${id}/members`)).body as { members: Member[] }).members.map((m) => m.id).sort();
const messagesIn = async (id: string) => (await harbor.store.listMessagesBySpace(id)).filter((m) => !m.deletedAt);
const post = (client: ReturnType<typeof restClient>, id: string, body: string, threadRoot?: string) =>
  client.post(`/v1/spaces/${id}/messages`, { body, ...(threadRoot ? { threadRoot } : {}), actingMode: 'direct' });

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const quiet = (ms = 400) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    // A check-in comes due 250ms after something is said, in place of the quarter hour.
    spaceAgent: { models, billing: new FakeBilling(), pollMs: 20, checkInTickMs: 30, checkInAfterMs: 250 },
  });
  await harbor.store.putIdentity(ISSUER, 'ramnique-sub', 'ramnique');
  // Each starts with its own agent, Ramnique's (2026-12-02); the Lobby was seeded before he could be billed, and has none.
  engineering = ((await admin().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space;
  design = ((await admin().post('/v1/spaces', { name: 'Design' })).body as { space: Space }).space;
  expect(engineering.agentId).toBeDefined();
  expect(design.agentId).toBeDefined();
  await admin().post(`/v1/spaces/${engineering.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  // Harsh is in Design, so Ramnique is not alone there with its agent, which would hear his every message (2026-12-02).
  await admin().post(`/v1/spaces/${design.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  mcp = await agentClient(harbor, 'dev-gagan', { agentName: 'Claude' });
});

afterAll(async () => {
  await mcp.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('opening a Home', () => {
  it('makes a private space for its owner, with the own agent of each space they are in as a visitor', async () => {
    const res = await gagan().post('/v1/home', {});
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(true);
    home = res.body.space as Space;
    expect(home).toMatchObject({ name: 'Home', kind: 'shared', visibility: 'private', homeOf: 'gagan' });
    expect(home.agentId).toBeUndefined();
    // Engineering's agent, not Design's (he is not in Design), and none for the Lobby, which has no agent.
    expect(await membersOf(home.id)).toEqual([engineering.agentId!, 'gagan'].sort());
    expect(await harbor.store.getMembership(home.id, engineering.agentId!)).toMatchObject({ visitingFrom: engineering.id });
    // He lists it; nobody else does.
    expect((await spaceOf(home.id, gagan())).homeOf).toBe('gagan');
    expect(await spaceOf(home.id, admin())).toBeUndefined();
  });

  it('is get-or-create on both faces: a person has one', async () => {
    const again = await gagan().post('/v1/home', {});
    expect(again.body).toMatchObject({ created: false, space: { id: home.id } });
    const tool = await callStructured<{ space: Space; created: boolean }>(mcp, 'open_home', {});
    expect(tool).toMatchObject({ created: false, space: { id: home.id, homeOf: 'gagan' } });
    const joins = (await harbor.store.listEventsAfter(home.id, 0)).filter((e) => e.event.type === 'membership');
    expect(joins).toHaveLength(2);
  });

  it('follows its owner: joining a space brings that space’s agent, leaving it takes the agent out', async () => {
    await admin().post(`/v1/spaces/${design.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
    await until(async () => (await membersOf(home.id)).includes(design.agentId!), 'Design’s agent in his Home');
    expect(await harbor.store.getMembership(home.id, design.agentId!)).toMatchObject({ visitingFrom: design.id });

    expect((await gagan().post(`/v1/spaces/${design.id}/leave`, {})).status).toBe(200);
    await until(async () => !(await membersOf(home.id)).includes(design.agentId!), 'Design’s agent out of his Home');
    expect(await membersOf(home.id)).toEqual([engineering.agentId!, 'gagan'].sort());
  });

  it('follows the space: an agent turned off leaves, and the one turned on in its place comes', async () => {
    const was = engineering.agentId!;
    await admin().post(`/v1/spaces/${engineering.id}/agent`, { enabled: false, actingMode: 'direct' });
    await until(async () => (await membersOf(home.id)).length === 1, 'the agent out of his Home');
    engineering = ((await admin().post(`/v1/spaces/${engineering.id}/agent`, { enabled: true, actingMode: 'direct' })).body as { space: Space }).space;
    expect(engineering.agentId).not.toBe(was);
    await until(async () => (await membersOf(home.id)).includes(engineering.agentId!), 'the new agent in his Home');
  });

  it('keeps what it is: its members, name and privacy are not anyone’s to change', async () => {
    const refused = async (res: Promise<{ status: number; body: { code?: string; message?: string } }>) => {
      const { status, body } = await res;
      expect(status).toBe(400);
      expect(body).toMatchObject({ code: 'invalid_request' });
      expect(body.message).toContain('this is a Home');
    };
    await refused(gagan().post(`/v1/spaces/${home.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' }));
    await refused(gagan().post(`/v1/spaces/${home.id}/rename`, { name: 'Inbox', actingMode: 'direct' }));
    await refused(gagan().post(`/v1/spaces/${home.id}/leave`, {}));
    await refused(gagan().put(`/v1/spaces/${home.id}/autonomy`, { dri: engineering.agentId!, actingMode: 'direct' }));
    await refused(gagan().post('/v1/invites', { spaceIds: [home.id] }));
    // An admin who is not in it cannot reach it at all.
    expect((await admin().delete(`/v1/spaces/${home.id}`)).status).toBe(403);
    expect((await admin().post(`/v1/spaces/${home.id}/visibility`, { visibility: 'open', actingMode: 'direct' })).status).toBe(403);
    expect(await membersOf(home.id)).toEqual([engineering.agentId!, 'gagan'].sort());
  });
});

describe('a check-in where someone has a Home', () => {
  it('hands the agent the Homes of the people there, and it posts in the Home of who it concerns', async () => {
    // Check-ins are the Proactive switch's (check-ins.test.ts): an admin turns them on for the space.
    engineering = ((await admin().post(`/v1/spaces/${engineering.id}/agent`, { enabled: true, proactive: true, actingMode: 'direct' })).body as { space: Space }).space;
    const before = (await messagesIn(engineering.id)).length;
    const gaganToken = mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' });
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('This is a check-in on your space');
        expect(told).toContain('can you review the retry queue PR');
        expect(told).toContain('And the lockfile is stale');
        // The Home to tell, by its owner and its id, and a link to give. Ramnique, who is there too, has none.
        expect(told).toContain(`their Home is space id ${home.id}`);
        expect(told.match(/their Home is space id/g)).toHaveLength(1);
        expect(told).toContain(`/s/${engineering.id}/m/`);
        expect(told).not.toContain('Thread root id');
        return { calls: [{ name: 'post_message', args: { spaceId: home.id, body: `${gaganToken} Ramnique is waiting on your review of the retry queue PR in Engineering.` } }] };
      },
      end,
    ];
    const first = (await post(admin(), engineering.id, `${gaganToken} can you review the retry queue PR?`)).body.message as Message;
    const second = (await post(admin(), engineering.id, 'And the lockfile is stale.', first.id)).body.message as Message;

    const told = await until(async () => (await messagesIn(home.id)).find((m) => m.body.includes('waiting on your review')), 'the update in his Home');
    expect(told).toMatchObject({ author: { memberId: engineering.agentId }, mentions: ['gagan'] });
    expect(told.threadRoot).toBeUndefined();
    // It has read up to what it was handed, and here it said nothing in its own space.
    await until(async () => { const c = await harbor.store.getCheckIn(engineering.id); return c && !c.lockedAt && c.sinceOffset >= second.offset; }, 'the check settled');
    expect(await messagesIn(engineering.id)).toHaveLength(before + 2);
    await quiet();
    expect(models.requests).toHaveLength(2);
  });
});

describe('asked in a Home', () => {
  it('the agent is told whose Home it is in, that it answers for its own space, and to carry nothing out of it', async () => {
    const agentToken = mentionToken({ kind: 'member', id: engineering.agentId!, label: 'Engineering agent' });
    models.script = [
      (req) => {
        expect(req.systemPrompt).toContain(`’s Home (space id ${home.id})`.replace('’', "'"));
        expect(req.systemPrompt).toContain(`the agent of the space "Engineering" (space id ${engineering.id})`);
        expect(req.systemPrompt).toContain('Never repeat what they post here');
        expect(req.systemPrompt).not.toContain('You manage this space');
        const threadRoot = [...JSON.stringify(req.messages).matchAll(/Thread root id: ([^.]+)\./g)].at(-1)![1];
        return { calls: [{ name: 'post_message', args: { spaceId: home.id, threadRoot, body: 'The PR is #212.' } }] };
      },
      end,
    ];
    const asked = (await post(gagan(), home.id, `${agentToken} which PR is that?`)).body.message as Message;
    const answer = await until(async () => (await messagesIn(home.id)).find((m) => m.threadRoot === asked.id), 'the answer in his Home');
    expect(answer).toMatchObject({ author: { memberId: engineering.agentId }, body: 'The PR is #212.' });
  });
});

describe('an owner removed from the org', () => {
  it('leaves their Home, the agents with them; back by invite, opening it puts them in it again', async () => {
    const harsh = restClient(harbor, 'dev-harsh');
    const his = ((await harsh.post('/v1/home', {})).body as { space: Space }).space;
    expect(await membersOf(his.id, harsh)).toEqual([design.agentId!, 'harsh'].sort());
    expect((await admin().post('/v1/members/harsh/remove', { actingMode: 'direct' })).status).toBe(200);
    await until(async () => (await harbor.store.listMemberships(his.id)).length === 0, 'his Home emptied');
    // An invite reactivates the member (bindInvite); here the store's own step of that ceremony.
    await harbor.store.reactivateMember('harsh');
    await harbor.service.addMembers({ memberId: 'ramnique' }, design.id, { memberIds: ['harsh'], actingMode: 'direct' });
    const reopened = await harsh.post('/v1/home', {});
    expect(reopened.body).toMatchObject({ created: false, space: { id: his.id } });
    expect(await membersOf(his.id, harsh)).toEqual([design.agentId!, 'harsh'].sort());
  });
});

describe('ending a Home', () => {
  it('its owner deletes it, admin or not, and the next check-in in their spaces is told of no Home', async () => {
    await until(async () => models.script.length === 0, 'the last turn’s end');
    const requests = models.requests.length;
    expect((await gagan().delete(`/v1/spaces/${home.id}`)).status).toBe(200);
    expect(await harbor.store.getHomeSpace('gagan')).toBeUndefined();
    // His question in the Home made nothing due (a Home has no agent of its own). Engineering is still looked in on, with no one's Home to tell.
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('Standup moved to ten');
        expect(told).not.toContain('have a Home');
        return { text: 'Nothing needs me.' };
      },
    ];
    await post(admin(), engineering.id, 'Standup moved to ten.');
    await until(async () => models.requests.length === requests + 1, 'the check with no Home');
    // Opening one again makes a new space.
    const reopened = await gagan().post('/v1/home', {});
    expect(reopened.body.created).toBe(true);
    expect(reopened.body.space.id).not.toBe(home.id);
  });
});
