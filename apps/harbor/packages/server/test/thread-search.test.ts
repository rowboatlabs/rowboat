import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SearchResults } from '@rowboat/spaces-protocol';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, restClient, startTestHarbor } from './helpers.js';

// Threads in search (2026-12-11, the "search" thread in rowboat): the message
// matches grouped by thread, so a long thread is one result rather than a
// page of its replies, and a thread is found by its name (its discussion's or
// session's title). Name matches first, then most matches, then newest.

let harbor: RunningHarbor;
let ram: ReturnType<typeof restClient>;
let harsh: ReturnType<typeof restClient>;
let mcp: Client;
const by = { actingMode: 'direct' };
const ids: Record<string, string> = {};

const search = async (query: string) => {
  const res = await ram.get(`/v1/search?${query}`);
  expect(res.status).toBe(200);
  return SearchResults.parse(res.body);
};

beforeAll(async () => {
  harbor = await startTestHarbor({
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique Singh' },
      { id: 'harshv01', displayName: 'Harsh Verma' },
    ],
    seedSpaces: [{ name: 'General', creator: 'ramnique' }],
  });
  ram = restClient(harbor, 'dev-ramnique');
  harsh = restClient(harbor, 'dev-harshv01');
  const post = async (client: typeof ram, spaceId: string, body: string, threadRoot?: string) => {
    const res = await client.post(`/v1/spaces/${spaceId}/messages`, { ...by, body, ...(threadRoot ? { threadRoot } : {}) });
    expect(res.status).toBe(200);
    return res.body.message.id as string;
  };
  ids.general = (await ram.get('/v1/spaces')).body.spaces[0].id;
  ids.design = (await ram.post('/v1/spaces', { name: 'Design', visibility: 'open' })).body.space.id;
  await ram.post(`/v1/spaces/${ids.design}/members`, { memberIds: ['harshv01'], ...by });

  // A long thread: an untitled root and four replies that say "search".
  ids.long = await post(ram, ids.general, 'the bar at the top right, does it look in one space or all of them?');
  for (const n of [1, 2, 3, 4]) await post(n % 2 ? harsh : ram, ids.general, `search reply ${n}`, ids.long);
  // A discussion whose title says it, and whose messages don't.
  ids.named = await post(harsh, ids.design, 'kicking this off');
  await post(ram, ids.design, 'sounds good', ids.named);
  expect((await harsh.post(`/v1/spaces/${ids.design}/topics`, { ...by, rootMessageId: ids.named, title: 'Search panel redesign' })).status).toBe(200);
  // A session whose title says it.
  ids.session = await post(ram, ids.general, 'working through it');
  expect((await ram.post(`/v1/spaces/${ids.general}/threads/${ids.session}/session`, { ...by, session: { title: 'Search ranking session' } })).status).toBe(200);
  // One match inside a titled thread, and a lone root with no replies.
  ids.titled = await post(ram, ids.design, 'pricing page notes');
  expect((await ram.post(`/v1/spaces/${ids.design}/topics`, { ...by, rootMessageId: ids.titled, title: 'Pricing page' })).status).toBe(200);
  ids.single = await post(harsh, ids.design, 'one search mention in here', ids.titled);
  ids.lone = await post(harsh, ids.general, 'a lone search question');

  mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});
afterAll(async () => {
  await mcp.close();
  await harbor.close();
});

describe('threads in search', () => {
  it('puts named threads first, then the thread with most matches, then the newest', async () => {
    const { threads } = await search('q=search');
    expect(threads.map((t) => t.threadRootId)).toEqual([ids.session, ids.named, ids.long, ids.lone, ids.titled]);
    const [session, named, long] = threads;
    expect(session).toMatchObject({ title: 'Search ranking session', titleMatch: true, matches: 0 });
    expect(session!.hit).toBeUndefined();
    expect(named).toMatchObject({ spaceId: ids.design, title: 'Search panel redesign', titleMatch: true, matches: 0, replyCount: 1 });
    expect(long).toMatchObject({ titleMatch: false, matches: 4, replyCount: 4, rootText: 'the bar at the top right, does it look in one space or all of them?' });
    expect(long!.title).toBeUndefined();
    // Who is in it: the root's author, then whoever replied, each once (2026-12-17).
    expect(long!.participants).toEqual(['ramnique', 'harshv01']);
    expect(named!.participants).toEqual(['harshv01', 'ramnique']);
    expect(long!.hit).toMatchObject({ snippet: 'search reply 4', threadRootId: ids.long });
  });

  it('shows one match in a thread with the thread it is in, and a lone root as a thread of one', async () => {
    const { threads } = await search('q=search');
    const titled = threads.find((t) => t.threadRootId === ids.titled)!;
    expect(titled).toMatchObject({ title: 'Pricing page', titleMatch: false, matches: 1, replyCount: 1 });
    expect(titled.hit).toMatchObject({ messageId: ids.single, topicTitle: 'Pricing page' });
    const lone = threads.find((t) => t.threadRootId === ids.lone)!;
    expect(lone).toMatchObject({ matches: 1, replyCount: 0, rootText: 'a lone search question', participants: ['harshv01'] });
    expect(lone.hit!.messageId).toBe(ids.lone);
  });

  it('narrows to one space, keeps limit and truncated, and groups filtered matches without names', async () => {
    expect((await search(`q=search&spaceId=${ids.design}`)).threads.map((t) => t.threadRootId)).toEqual([ids.named, ids.titled]);
    const two = await search('q=search&kinds=threads&limit=2');
    expect(two.threads).toHaveLength(2);
    expect(two.truncated.threads).toBe(true);
    expect(two.messages).toEqual([]);
    const fromHarsh = await search('q=search%20from:harsh');
    expect(fromHarsh.threads.map((t) => [t.threadRootId, t.matches])).toEqual([[ids.long, 2], [ids.lone, 1], [ids.titled, 1]]);
    expect(fromHarsh.threads.every((t) => !t.titleMatch)).toBe(true);
  });

  it('is on the agent face too', async () => {
    const viaMcp = await callStructured<SearchResults>(mcp, 'search_space', { query: 'search', kinds: ['threads'] });
    expect(viaMcp.threads.map((t) => t.threadRootId)).toEqual((await search('q=search')).threads.map((t) => t.threadRootId));
  });

  it('never names a thread from a space the caller is not in', async () => {
    const secret = (await harsh.post('/v1/spaces', { name: 'Secret' })).body.space.id;
    const root = (await harsh.post(`/v1/spaces/${secret}/messages`, { ...by, body: 'hidden' })).body.message.id;
    await harsh.post(`/v1/spaces/${secret}/topics`, { ...by, rootMessageId: root, title: 'Search secrets' });
    expect((await search('q=search')).threads.some((t) => t.spaceId === secret)).toBe(false);
  });
});
