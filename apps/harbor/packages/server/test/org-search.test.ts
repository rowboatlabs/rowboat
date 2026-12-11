import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SearchResults } from '@rowboat/spaces-protocol';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ensureMember } from '../src/auth.js';
import { SpaceHub } from '../src/hub.js';
import { PgStore } from '../src/pg-store.js';
import type { RunningHarbor } from '../src/server.js';
import { HarborService } from '../src/service.js';
import { pgliteDb } from '../src/sql-pglite.js';
import { agentClient, callStructured, restClient, startTestHarbor } from './helpers.js';

// The org's search (2026-12-10, the "search" thread in rowboat): one query
// over every space and DM the caller is a member of, over both faces. Most of
// this file is what it must never return.

let harbor: RunningHarbor;
let ram: ReturnType<typeof restClient>;
let harsh: ReturnType<typeof restClient>;
let olga: ReturnType<typeof restClient>;
let mcp: Client;
const by = { actingMode: 'direct' };
const ids: Record<string, string> = {};

const search = async (query: string) => {
  const res = await ram.get(`/v1/search?${query}`);
  expect(res.status).toBe(200);
  return SearchResults.parse(res.body);
};
const where = (results: SearchResults) => new Set(results.messages.map((m) => m.spaceId));

beforeAll(async () => {
  harbor = await startTestHarbor({
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique Singh' },
      { id: 'harshv01', displayName: 'Harsh Verma' },
      { id: 'olga0001', displayName: 'Olga Petrova' },
    ],
    seedSpaces: [{ name: 'General', creator: 'ramnique' }],
  });
  ram = restClient(harbor, 'dev-ramnique');
  harsh = restClient(harbor, 'dev-harshv01');
  olga = restClient(harbor, 'dev-olga0001');
  const space = async (client: typeof ram, name: string, members: string[], visibility = 'private') => {
    const id = (await client.post('/v1/spaces', { name, visibility })).body.space.id as string;
    if (members.length > 0) expect((await client.post(`/v1/spaces/${id}/members`, { memberIds: members, ...by })).status).toBe(200);
    return id;
  };
  const post = async (client: typeof ram, spaceId: string, body: string) => {
    const res = await client.post(`/v1/spaces/${spaceId}/messages`, { ...by, body });
    expect(res.status).toBe(200);
    return res.body.message.id as string;
  };

  ids.general = (await ram.get('/v1/spaces')).body.spaces.find((s: { name: string }) => s.name === 'General').id;
  await post(olga, ids.general, 'needle in general from olga');

  ids.design = await space(ram, 'Design', ['harshv01']);
  const root = await post(harsh, ids.design, 'needle in design from harsh');
  expect((await harsh.post(`/v1/spaces/${ids.design}/topics`, { ...by, rootMessageId: root, title: 'Needle plan' })).status).toBe(200);
  expect((await harsh.post(`/v1/spaces/${ids.design}/assets`, { ...by, path: 'needle-notes.md', newContent: 'the needle file\n' })).status).toBe(200);

  ids.dm = (await ram.post('/v1/direct', { memberId: 'harshv01' })).body.space.id;
  await post(ram, ids.dm, 'needle in our dm');

  ids.archived = await space(ram, 'Old', []);
  await post(ram, ids.archived, 'needle in an archived space');
  expect((await ram.post(`/v1/spaces/${ids.archived}/archive`, by)).status).toBe(200);

  // Never Ramnique's: a private space, a DM between two others, an open space he has not joined.
  ids.secret = await space(harsh, 'Secret', ['olga0001']);
  await post(harsh, ids.secret, 'needle secret');
  ids.theirDm = (await harsh.post('/v1/direct', { memberId: 'olga0001' })).body.space.id;
  await post(harsh, ids.theirDm, 'needle in their dm');
  ids.open = await space(olga, 'Open', [], 'open');
  await post(olga, ids.open, 'needle in an open space');
  expect((await olga.post(`/v1/spaces/${ids.open}/assets`, { ...by, path: 'needle-open.md', newContent: 'needle\n' })).status).toBe(200);

  mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});
afterAll(async () => {
  await mcp.close();
  await harbor.close();
});

describe('GET /v1/search', () => {
  it('searches every space and DM the caller is in, archived ones included, each hit naming its space', async () => {
    const results = await search('q=needle');
    expect(where(results)).toEqual(new Set([ids.general, ids.design, ids.dm, ids.archived]));
    for (const hit of results.messages) {
      const thread = await ram.get(`/v1/spaces/${hit.spaceId}/threads/${hit.threadRootId}`);
      expect(thread.status).toBe(200);
    }
    expect(results.topics.map((t) => [t.topic.spaceId, t.topic.title])).toEqual([[ids.design, 'Needle plan']]);
    expect(results.assets.map((a) => [a.spaceId, a.path])).toEqual([[ids.design, 'needle-notes.md']]);
    const design = results.messages.find((m) => m.spaceId === ids.design)!;
    expect(design.topicTitle).toBe('Needle plan');
  });

  it('never returns a space the caller is not a member of', async () => {
    const results = await search('q=needle&limit=50');
    for (const id of [ids.secret, ids.theirDm, ids.open]) {
      expect(results.messages.some((m) => m.spaceId === id)).toBe(false);
      expect(results.assets.some((a) => a.spaceId === id)).toBe(false);
    }
    expect((await search('q=secret')).messages).toEqual([]);
  });

  it('orders messages newest first across spaces and keeps limit and truncated', async () => {
    const results = await search('q=needle');
    const times = results.messages.map((m) => m.postedAt);
    expect(times).toEqual([...times].sort().reverse());
    const two = await search('q=needle&limit=2&kinds=messages');
    expect(two.messages).toHaveLength(2);
    expect(two.truncated.messages).toBe(true);
    expect(two.messages.map((m) => m.messageId)).toEqual(results.messages.slice(0, 2).map((m) => m.messageId));
  });

  it('resolves names against the whole org', async () => {
    // Olga is in General only; the design space's roster would not know her.
    expect(where(await search('q=from:olga'))).toEqual(new Set([ids.general]));
    expect(where(await search('q=from:harsh'))).toEqual(new Set([ids.design]));
    expect(where(await search('q=needle from:me'))).toEqual(new Set([ids.dm, ids.archived]));
  });

  it('narrows to one space with spaceId, an open space the caller browses included', async () => {
    expect(where(await search(`q=needle&spaceId=${ids.design}`))).toEqual(new Set([ids.design]));
    const open = await search(`q=needle&spaceId=${ids.open}`);
    expect(where(open)).toEqual(new Set([ids.open]));
    expect(open.assets.map((a) => a.spaceId)).toEqual([ids.open]);
    expect((await ram.get(`/v1/search?q=needle&spaceId=${ids.secret}`)).status).toBe(403);
  });

  it('puts spaceId on the per-space route too', async () => {
    const res = await ram.get(`/v1/spaces/${ids.design}/search?q=needle`);
    const results = SearchResults.parse(res.body);
    expect(results.messages.map((m) => m.spaceId)).toEqual([ids.design]);
    expect(results.assets.map((a) => a.spaceId)).toEqual([ids.design]);
  });

  it('returns nothing for a query with no words and no filters', async () => {
    const results = await search('q=%20%20');
    expect(results.messages).toEqual([]);
    expect(results.topics).toEqual([]);
  });
});

describe('search_space without a spaceId', () => {
  it('is the org search on the agent face', async () => {
    const viaMcp = await callStructured<SearchResults>(mcp, 'search_space', { query: 'needle' });
    const viaRest = await search('q=needle');
    expect(viaMcp.messages.map((m) => m.messageId)).toEqual(viaRest.messages.map((m) => m.messageId));
    expect(viaMcp.assets.map((a) => a.spaceId)).toEqual([ids.design]);
  });
});

describe('membership changes', () => {
  it('a space left drops out of the next search', async () => {
    expect((await ram.post(`/v1/spaces/${ids.design}/leave`)).status).toBe(200);
    const results = await search('q=needle');
    expect(where(results).has(ids.design)).toBe(false);
    expect(results.topics).toEqual([]);
    expect(results.assets).toEqual([]);
  });
});

describe('org isolation', () => {
  it('the same member id in another org on the same database finds nothing there', async () => {
    const db = await pgliteDb();
    const stores = { alpha: new PgStore(db, 'org-alpha'), beta: new PgStore(db, 'org-beta') };
    await stores.alpha.init();
    const service = (store: PgStore) => new HarborService(store, new SpaceHub(), { name: 'Org', address: 'org.test' });
    const alpha = service(stores.alpha);
    const beta = service(stores.beta);
    const me = { memberId: 'shared-id' };
    await ensureMember(stores.alpha, 'shared-id');
    await ensureMember(stores.beta, 'shared-id');
    const mine = await alpha.createSpace(me, 'Alpha');
    await alpha.postMessage(me, mine.id, { body: 'needle alpha', actingMode: 'direct' });
    const theirs = await beta.createSpace(me, 'Beta');
    await beta.postMessage(me, theirs.id, { body: 'needle beta', actingMode: 'direct' });

    expect((await alpha.search(me, undefined, 'needle')).messages.map((m) => m.spaceId)).toEqual([mine.id]);
    expect((await beta.search(me, undefined, 'needle')).messages.map((m) => m.spaceId)).toEqual([theirs.id]);
    await db.close();
  });
});
