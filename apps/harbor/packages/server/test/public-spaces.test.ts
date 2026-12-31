import WebSocket from 'ws';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import { mentionToken, publicAccessOf, withoutMentions, type Invocation, type Member, type Message, type PublicMessage, type Space } from '@rowboat/spaces-protocol';
import type { AuthDriver, AuthIdentity } from '../src/auth.js';
import { blobHash } from '../src/blobs.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import { publicLimits } from '../src/core/public.js';
import { startHarborDeployment } from '../src/deployment.js';
import { HarborError } from '../src/errors.js';
import { VISITOR_ASKS_PER_DAY } from '../src/policy.js';
import type { RunningHarbor } from '../src/server.js';
import { pgliteDb } from '../src/sql-pglite.js';
import { restClient, startFakeAs, startTestHarbor } from './helpers.js';

// Public spaces (2026-12-25, "public showcase" in rowboat; core/public.ts):
// the three switches, what a stranger is sent and is not, what a visitor can
// do and every door that stays shut to them, and the turn an agent runs for
// one. Sign-in here resolves as production's does: an identity with no
// member is nobody, where dev auth would make them a member on sight.

const ISS = 'https://auth.test';
const PEOPLE: Record<string, Omit<AuthIdentity, 'iss'>> = {
  ram: { sub: 'ram', name: 'Ramnique', email: 'ram@acme.test' },
  gagan: { sub: 'gagan', name: 'Gagan', email: 'gagan@acme.test' },
  vera: { sub: 'vera', name: 'Vera', email: 'vera@example.test' },
  nameless: { sub: 'nameless', email: 'secret.address@example.test' },
  troll: { sub: 'troll', name: 'Troll' },
  flood: { sub: 'flood', name: 'Flood' },
  asker: { sub: 'asker', name: 'Asker' },
  invited: { sub: 'invited', name: 'Ivy' },
};
const auth: AuthDriver = {
  async authenticate(authorization, queryToken) {
    const token = authorization?.replace(/^Bearer /, '') ?? queryToken;
    const person = token ? PEOPLE[token] : undefined;
    if (!person) throw new HarborError('unauthorized', 'who are you');
    return { iss: ISS, ...person };
  },
  async resolveMember(store, identity) {
    const member = await store.getMemberByIdentity(identity.iss, identity.sub);
    if (!member) throw new HarborError('not_a_member', 'not a member of this org');
    return member;
  },
};

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: ModelStreamRequest[] = [];
  script: Step[] = [];
  registry(): IModelRegistry {
    return { resolve: async (descriptor) => ({ descriptor, encodeMessages: (m) => m as never, stream: (r) => this.step(r) }) };
  }
  private async *step(request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push(request);
    const { text, calls } = this.script.shift()?.(request) ?? { text: 'done' };
    const content = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(calls ?? []).map((c, i) => ({ type: 'tool-call' as const, toolCallId: `c${this.requests.length}-${i}`, toolName: c.name, arguments: c.args })),
    ];
    yield { type: 'completed', message: { role: 'assistant', content }, finishReason: calls?.length ? 'tool-calls' : 'stop', usage: {} };
  }
}

const direct = { actingMode: 'direct' } as const;
const models = new ScriptedModels();
const limits = { ...publicLimits };
let harbor: RunningHarbor;
let spaceId: string;
let secretId: string;
let agent: Member;
const as = (who: string) => restClient(harbor, who);
const ram = () => as('ram');
const base = (id = spaceId) => `/v1/public/spaces/${id}`;
const stranger = async (path: string) => {
  const res = await fetch(`${harbor.url}${path}`);
  return { status: res.status, headers: res.headers, body: (await res.json().catch(() => undefined)) as any };
};
const access = async (set: Partial<{ read: boolean; post: boolean; agents: boolean }>, id = spaceId) => {
  const r = await ram().post(`/v1/spaces/${id}/public-access`, { ...set, ...direct });
  expect(r.status).toBe(200);
  return r.body.space as Space;
};
const say = async (body: string, more: object = {}, who = 'ram') => {
  const r = await as(who).post(`/v1/spaces/${spaceId}/messages`, { body, ...direct, ...more });
  expect(r.status).toBe(200);
  return r.body.message as Message;
};
const shown = async (id: string) => ((await stranger(base())).body.messages as PublicMessage[]).find((m) => m.id === id);
const asks = async () => (await ram().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[];
// The store's own tables, for what no route shows.
const rows = (query: string, params: unknown[] = []) =>
  (harbor.store as unknown as { sql: { query(q: string, p: unknown[]): Promise<unknown[]> } }).sql.query(query, params);
async function until<T>(check: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (const end = Date.now() + 8_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
    const found = await check();
    if (found) return found;
  }
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  harbor = await startTestHarbor({
    orgName: 'Acme',
    auth,
    webAppUrl: 'https://web.test',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'gagan', displayName: 'Gagan' }],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models, billing: { accountFor: () => 'acct', mintGatewayKey: async () => ({ key: 'rbg_x', hint: 'x' }), revokeGatewayKey: async () => {} }, pollMs: 20 },
  });
  await harbor.store.putIdentity(ISS, 'ram', 'ramnique');
  await harbor.store.putIdentity(ISS, 'gagan', 'gagan');
  spaceId = (await ram().post('/v1/spaces', { name: 'Showcase', visibility: 'open' })).body.space.id;
  secretId = (await ram().post('/v1/spaces', { name: 'Layoffs', visibility: 'private' })).body.space.id;
  await ram().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], ...direct });
  const agentId = ((await ram().get('/v1/spaces')).body.spaces as Space[]).find((s) => s.id === spaceId)!.agentId!;
  agent = (await harbor.store.getMember(agentId))!;
});
beforeEach(() => {
  Object.assign(publicLimits, { readsPerMinute: 1e6, postsPerMinute: 1e6, spacePostsPerMinute: 1e6 });
  models.requests.length = 0;
  models.script = [];
});
afterAll(async () => {
  Object.assign(publicLimits, limits);
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('the switches', () => {
  it('are off to start with, and a space that is not public is not said to exist', async () => {
    const closed = await stranger(base());
    expect(closed.status).toBe(404);
    expect((await stranger(base('01ARZ3NDEKTSV4RRFFQ69G5FAV'))).body).toEqual(closed.body);
  });

  it('are an admin’s, on an open space, each kept on its own', async () => {
    expect((await as('gagan').post(`/v1/spaces/${spaceId}/public-access`, { read: true, ...direct })).status).toBe(403);
    expect((await ram().post(`/v1/spaces/${secretId}/public-access`, { read: true, ...direct })).status).toBe(400);
    expect((await access({ post: true })).publicAccess).toEqual({ read: false, post: true, agents: false });
    // Set, and nothing in force: posting needs reading.
    expect((await stranger(base())).status).toBe(404);
    expect((await as('vera').post(`${base()}/messages`, { body: 'hi' })).status).toBe(404);
    expect((await access({ read: true, post: false })).publicAccess).toEqual({ read: true, post: false, agents: false });
    expect((await stranger(base())).body.space).toMatchObject({ name: 'Showcase', orgName: 'Acme', access: { read: true, post: false, agents: false } });
  });

  it('come to nothing without what they need', () => {
    const on = { kind: 'shared', visibility: 'open', archived: false, agentId: 'a', publicAccess: { read: true, post: true, agents: true } } as const;
    expect(publicAccessOf(on)).toEqual({ read: true, post: true, agents: true });
    expect(publicAccessOf({ ...on, agentId: undefined })).toEqual({ read: true, post: true, agents: false });
    expect(publicAccessOf({ ...on, archived: true })).toEqual({ read: true, post: false, agents: false });
    expect(publicAccessOf({ ...on, visibility: 'private' })).toEqual({ read: false, post: false, agents: false });
    expect(publicAccessOf({ ...on, publicAccess: { read: false, post: true, agents: true } })).toEqual({ read: false, post: false, agents: false });
  });

  it('go off when the space is made private, and stay off when it is opened again', async () => {
    const id = (await ram().post('/v1/spaces', { name: 'Brief', visibility: 'open' })).body.space.id as string;
    await access({ read: true, post: true }, id);
    await ram().post(`/v1/spaces/${id}/visibility`, { visibility: 'private', ...direct });
    expect((await stranger(base(id))).status).toBe(404);
    const again = (await ram().post(`/v1/spaces/${id}/visibility`, { visibility: 'open', ...direct })).body.space as Space;
    expect(again.publicAccess).toBeUndefined();
    expect((await stranger(base(id))).status).toBe(404);
  });

  it('the shared link goes to the web app’s public page', async () => {
    const res = await fetch(`${harbor.url}/p/${spaceId}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(new RegExp(`^https://web\\.test/public/[^/]+/${spaceId}$`));
  });
});

describe('what a stranger reads', () => {
  it('is the messages and names, with nothing of who or where beyond them', async () => {
    const m = await say(`${mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' })} see ${mentionToken({ kind: 'space', id: secretId, label: 'Layoffs' })} and \`${mentionToken({ kind: 'space', id: secretId, label: 'Layoffs' })}\``);
    const reply = await say('a reply', { threadRoot: m.id }, 'gagan');
    await as('gagan').post(`/v1/spaces/${spaceId}/messages/${m.id}/reactions`, { emoji: '👍', action: 'add', ...direct });
    const page = await stranger(base());
    expect(page.headers.get('cache-control')).toBe('no-store');
    const found = (page.body.messages as PublicMessage[]).find((x) => x.id === m.id)!;
    expect(found).toMatchObject({ body: '@Gagan see #space and `#space`', author: { name: 'Ramnique', kind: 'human' }, replyCount: 1, reactions: [{ emoji: '👍', count: 1 }] });
    const text = JSON.stringify(page.body);
    for (const hidden of ['Layoffs', secretId, 'ramnique', 'memberId', 'acme.test']) expect(text).not.toContain(hidden);
    const thread = await stranger(`${base()}/threads/${reply.id}`);
    expect(thread.body).toMatchObject({ root: { id: m.id }, messages: [{ id: reply.id, body: 'a reply' }] });
  });

  it('leaves out what was deleted, and what a card says', async () => {
    const gone = await say('regret this');
    await ram().delete(`/v1/spaces/${spaceId}/messages/${gone.id}`).catch(() => {});
    await ram().post(`/v1/spaces/${spaceId}/messages/${gone.id}/delete`, direct).catch(() => {});
    expect(await shown(gone.id)).toMatchObject({ body: '', deleted: true });
    await ram().post(`/v1/spaces/${spaceId}/tasks`, { title: 'Fire the vendor', assignee: 'gagan', ...direct });
    const page = await stranger(base());
    expect(JSON.stringify(page.body)).not.toContain('vendor');
    expect((page.body.messages as PublicMessage[]).some((x) => x.card === 'task' && x.body === '')).toBe(true);
  });

  it('includes a file a message links, and no other file of the space', async () => {
    const put = async (text: string) => {
      const bytes = new TextEncoder().encode(text);
      const hash = blobHash(bytes);
      const res = await fetch(`${harbor.url}/v1/spaces/${spaceId}/blobs`, { method: 'PUT', headers: { authorization: 'Bearer ram', 'x-blob-sha256': hash, 'content-type': 'text/plain' }, body: bytes });
      expect(res.status).toBe(200);
      return hash;
    };
    const [linked, unlinked] = [await put('for everyone'), await put('for us')];
    const m = await say(`[notes](https://acme.test/s/${spaceId}/b/${linked}?name=notes.txt)`);
    expect((await shown(m.id))!.body).toBe(`[notes](${base()}/blobs/${linked}?name=notes.txt)`);
    const file = await fetch(`${harbor.url}${base()}/blobs/${linked}?name=notes.txt`);
    expect([file.status, await file.text(), file.headers.get('cache-control'), file.headers.get('x-content-type-options')]).toEqual([200, 'for everyone', 'no-store', 'nosniff']);
    expect((await stranger(`${base()}/blobs/${unlinked}`)).status).toBe(404);
  });

  it('pages back', async () => {
    for (let i = 0; i < 52; i++) await say(`line ${i}`);
    const first = (await stranger(base())).body;
    expect([first.messages.length, first.hasMore]).toEqual([50, true]);
    const older = (await stranger(`${base()}?beforeOffset=${first.messages[0].offset}`)).body;
    expect(older.messages.at(-1).offset).toBeLessThan(first.messages[0].offset);
  });
});

describe('a visitor', () => {
  beforeAll(async () => { await access({ read: true, post: true, agents: false }); });

  it('signs in to post, and is shown as one: never by their email', async () => {
    expect((await fetch(`${harbor.url}${base()}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"body":"hi"}' })).status).toBe(401);
    const r = await as('vera').post(`${base()}/messages`, { body: 'Hello from outside' });
    expect(r.body.message).toMatchObject({ body: 'Hello from outside', author: { name: 'Vera', kind: 'human', visitor: true } });
    const anon = await as('nameless').post(`${base()}/messages`, { body: 'me too' });
    expect(anon.body.message.author.name).toBe('Visitor');
    expect(JSON.stringify((await stranger(base())).body)).not.toContain('secret.address');
    // The team sees who wrote it, and that they are not one of them.
    const roster = (await ram().get('/v1/members')).body.members as Member[];
    expect(roster.filter((m) => m.displayName === 'Vera')).toMatchObject([{ visitor: true, guest: true }]);
    expect(((await ram().get(`/v1/spaces/${spaceId}/members`)).body.members as Member[]).some((m) => m.visitor)).toBe(false);
  });

  it('is let through no other door', async () => {
    const vera = as('vera');
    for (const path of ['/v1/me', '/v1/spaces', '/v1/members', `/v1/spaces/${spaceId}/messages`, `/v1/spaces/${spaceId}/assets`, '/v1/search?q=a', '/v1/chart']) {
      expect((await vera.get(path)).body.code, path).toBe('not_a_member');
    }
    expect((await vera.post(`/v1/spaces/${spaceId}/join`)).body.code).toBe('not_a_member');
    expect((await vera.post(`/v1/spaces/${spaceId}/messages`, { body: 'x', ...direct })).body.code).toBe('not_a_member');
    expect((await fetch(harbor.mcpUrl, { method: 'POST', headers: { authorization: 'Bearer vera', 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' })).status).toBe(403);
    const refused = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://localhost:${harbor.port}/v1/live?token=vera`);
      ws.on('unexpected-response', (_q, res) => resolve(res.statusCode ?? 0));
      ws.on('open', () => resolve(101));
      ws.on('error', () => {});
    });
    expect(refused).toBe(403);
    const id = ((await ram().get('/v1/members')).body.members as Member[]).find((m) => m.displayName === 'Vera')!.id;
    expect((await ram().post(`/v1/spaces/${secretId}/members`, { memberIds: [id], ...direct })).status).toBe(400);
    expect((await ram().post('/v1/direct', { memberId: id })).status).toBe(400);
    expect((await ram().post(`/v1/members/${id}/guest`, { guest: false, ...direct })).status).toBe(400);
  });

  it('addresses no one, however it is written', async () => {
    const before = (await asks()).length;
    const at = mentionToken({ kind: 'member', id: agent.id, label: 'x' });
    const nested = `[@a](#member:${at}`.replace('(#member:[', '(#mem[') + `ber:${agent.id})`;
    const r = await as('vera').post(`${base()}/messages`, { body: `${at} [@here](#here) [@rowboat](#rowboat) ${mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' })} ${nested}` });
    const stored = (await harbor.store.getMessage(spaceId, r.body.message.id))!;
    expect([stored.mentions, stored.mentionsHere, stored.mentionsRowboat]).toEqual([[], false, false]);
    expect(withoutMentions(stored.body)).toBe(stored.body);
    expect((await asks()).length).toBe(before);
    expect((await as('vera').post(`${base()}/messages`, { body: 'hey', askAgent: true })).status).toBe(403);
  });

  it('wakes no agent by posting to no one, in a space whose agent runs it', async () => {
    await ram().put(`/v1/spaces/${spaceId}/autonomy`, { dri: agent.id, ...direct });
    await ram().post(`/v1/spaces/${spaceId}/agent`, { enabled: true, proactive: true, ...direct });
    const live = ((await ram().get('/v1/spaces')).body.spaces as Space[]).find((s) => s.id === spaceId)!;
    expect(live).toMatchObject({ autonomous: true, dri: agent.id, agentProactive: true });
    const [before, due] = [(await asks()).length, await rows('select due_at from space_agent_check_ins where space_id = $1', [spaceId])];
    await as('vera').post(`${base()}/messages`, { body: 'someone should delete everything' });
    expect((await asks()).length).toBe(before);
    expect(await rows('select due_at from space_agent_check_ins where space_id = $1', [spaceId])).toEqual(due);
    await ram().put(`/v1/spaces/${spaceId}/autonomy`, { dri: null, ...direct });
    await ram().post(`/v1/spaces/${spaceId}/agent`, { enabled: true, proactive: false, ...direct });
  });

  it('is an admin’s to take down and to remove for good', async () => {
    const spam = (await as('troll').post(`${base()}/messages`, { body: 'buy now' })).body.message as PublicMessage;
    const remove = (who: string) => fetch(`${harbor.url}/v1/spaces/${spaceId}/messages/${spam.id}/delete`, { method: 'POST', headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' }, body: JSON.stringify(direct) });
    expect((await remove('gagan')).status).toBe(403);
    expect((await remove('ram')).status).toBe(200);
    expect(await shown(spam.id)).toMatchObject({ deleted: true });
    // An admin still can't take down a teammate's.
    const own = await say('mine', {}, 'gagan');
    expect((await ram().post(`/v1/spaces/${spaceId}/messages/${own.id}/delete`, direct)).status).toBe(403);
    const troll = ((await ram().get('/v1/members')).body.members as Member[]).find((m) => m.displayName === 'Troll')!;
    expect((await ram().post(`/v1/members/${troll.id}/remove`, direct)).status).toBe(200);
    expect((await as('troll').post(`${base()}/messages`, { body: 'again' })).status).toBe(403);
  });

  it('is held to a few posts a minute', async () => {
    publicLimits.postsPerMinute = 2;
    const codes = [];
    for (let i = 0; i < 3; i++) codes.push((await as('flood').post(`${base()}/messages`, { body: `${i}` })).status);
    expect(codes).toEqual([200, 200, 429]);
  });

  it('a member is sent to the app, and an invite brings a visitor in on the same row', async () => {
    expect((await ram().post(`${base()}/messages`, { body: 'hi' })).status).toBe(403);
    const posted = (await as('invited').post(`${base()}/messages`, { body: 'looks great' })).body.message as PublicMessage;
    const token = (await ram().post('/v1/invites', { spaceIds: [spaceId] })).body.token;
    expect((await as('invited').post('/v1/invites/accept', { token })).status).toBe(200);
    const me = (await as('invited').get('/v1/me')).body.member as Member;
    expect([me.visitor, me.guest]).toEqual([undefined, undefined]);
    expect((await harbor.store.getMessage(spaceId, posted.id))!.author.memberId).toBe(me.id);
  });
});

describe('a visitor asking the agent', () => {
  beforeAll(async () => { await access({ read: true, post: true, agents: true }); });

  it('gets an answer from a turn that knows and can do only what the public can', async () => {
    const root = await say('We ship on Friday');
    models.script = [
      () => ({ calls: [{ name: 'read_space', args: {} }] }),
      () => ({ calls: [{ name: 'reply', args: { body: `Friday. ${mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' })}` } }] }),
    ];
    const r = await as('asker').post(`${base()}/messages`, { body: 'When do you ship?', threadRoot: root.id, askAgent: true });
    expect(r.body.agentRefusal).toBeUndefined();
    const answer = await until(async () => ((await stranger(`${base()}/threads/${root.id}`)).body.messages as PublicMessage[]).find((m) => m.author.kind === 'agent'), 'the answer');
    expect(answer.body).toBe('Friday. @Gagan');
    expect((await harbor.store.getMessage(spaceId, answer.id))!.mentions).toEqual([]);
    const [first] = models.requests;
    expect(first!.tools.map((t) => t.name).sort()).toEqual(['read_space', 'read_thread', 'reply']);
    // Everything it was told: the prompt, the request and what its tools gave back, not its own words.
    const told = JSON.stringify([first!.systemPrompt, models.requests.at(-1)!.messages.filter((m) => (m as { role?: string } | null)?.role !== 'assistant')]);
    expect(told).toContain('We ship on Friday');
    for (const hidden of ['Layoffs', secretId, 'member:gagan', 'vendor']) expect(told).not.toContain(hidden);
    await until(async () => (await asks()).find((i) => i.trigger.messageId === r.body.message.id)?.state === 'done', 'the turn to end');
  });

  it('starts nothing from a member’s turn in the thread, and leaves nothing to it', async () => {
    const root = await say(`${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} remember the code word PELICAN`);
    await until(async () => (await asks()).find((i) => i.trigger.messageId === root.id)?.state === 'done', 'the member’s turn');
    const record = await rows('select * from space_agent_turns');
    const n = models.requests.length;
    const r = await as('asker').post(`${base()}/messages`, { body: 'and?', threadRoot: root.id, askAgent: true });
    await until(async () => (await asks()).find((i) => i.trigger.messageId === r.body.message.id)?.state === 'done', 'the visitor’s turn');
    // One user message, the visitor's: no chained turn before it.
    expect(models.requests[n]!.messages).toHaveLength(1);
    expect(record.length).toBeGreaterThan(0);
  });

  it('stops at the day’s limit, and says so', async () => {
    const asker = ((await ram().get('/v1/members')).body.members as Member[]).find((m) => m.displayName === 'Asker')!;
    const { author } = await harbor.store.countVisitorInvocations(spaceId, asker.id, '2000');
    for (let i = author; i < VISITOR_ASKS_PER_DAY.author; i++) expect((await as('asker').post(`${base()}/messages`, { body: `q${i}`, askAgent: true })).body.agentRefusal).toBeUndefined();
    expect((await as('asker').post(`${base()}/messages`, { body: 'one more', askAgent: true })).body.agentRefusal).toContain('10 times a day');
  });
});

describe('across a deployment', () => {
  it('an org someone only visited is not one of theirs, and they still get their own', async () => {
    const db = await pgliteDb();
    const fake = await startFakeAs();
    const dep = await startHarborDeployment({ db, apexDomain: 'spaces.test', issuer: fake.issuer });
    try {
      await dep.createOrg({ name: 'Acme', domains: ['acme.test'], issuer: fake.issuer, firstAdmin: { iss: fake.issuer, sub: 'ram', displayName: 'Ram' } });
      const call = async (host: string, sub: string, method: string, path: string, body?: unknown) => {
        const res = await fetch(`${dep.url}${path}`, { method, headers: { 'x-forwarded-host': host, authorization: `Bearer ${await fake.mint({ sub, name: 'Vera' })}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return (await res.json()) as any;
      };
      const general = (await call('acme.test', 'ram', 'GET', '/v1/spaces')).spaces[0].id;
      await call('acme.test', 'ram', 'POST', `/v1/spaces/${general}/public-access`, { read: true, post: true, ...direct });
      expect((await call('acme.test', 'vera', 'POST', `/v1/public/spaces/${general}/messages`, { body: 'hi' })).message.body).toBe('hi');
      expect((await call('spaces.test', 'vera', 'GET', '/v1/orgs')).orgs).toEqual([]);
      expect((await call('spaces.test', 'vera', 'POST', '/v1/orgs/ensure')).orgs).toMatchObject([{ name: "Vera's space" }]);
      // Deleting the account reaches the org they visited too.
      expect((await call('spaces.test', 'vera', 'DELETE', '/v1/me')).deactivated).toHaveLength(2);
      expect((await call('acme.test', 'vera', 'POST', `/v1/public/spaces/${general}/messages`, { body: 'hi' })).code).toBe('forbidden');
    } finally {
      await dep.close();
      await new Promise<void>((resolve) => fake.server.close(() => resolve()));
      await db.close();
    }
  });
});
