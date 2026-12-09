import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Message } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { restClient, startTestHarbor } from './helpers.js';

// Follow and notify (2026-12-07, "follow and notify" in rowboat): one state
// per member per thread. `unfollowed` = out of their world, `followed` =
// shown and quiet (also: no row at all), `notify` = the bell, which every
// existing reading of "following" still means. Set in one write; the implicit
// rules run in the post's own transaction.

let harbor: RunningHarbor;
let ramnique: ReturnType<typeof restClient>;
let arjun: ReturnType<typeof restClient>;
let main: string;

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'arjun', displayName: 'Arjun' },
    ],
    seedSpaces: [{ name: 'Main', creator: 'ramnique' }],
  });
  ramnique = restClient(harbor, 'dev-ramnique');
  arjun = restClient(harbor, 'dev-arjun');
  main = (await ramnique.get('/v1/spaces')).body.spaces[0].id;
  const invite = await ramnique.post('/v1/invites', { spaceId: main });
  expect((await arjun.post('/v1/invites/accept', { token: invite.body.token })).status).toBe(200);
});
afterAll(async () => {
  await harbor.close();
});

async function post(client: ReturnType<typeof restClient>, body: string, threadRoot?: string): Promise<Message> {
  const r = await client.post(`/v1/spaces/${main}/messages`, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) });
  expect(r.status).toBe(200);
  return r.body.message as Message;
}
const stateOf = async (client: ReturnType<typeof restClient>, root: string) => {
  const r = await client.get(`/v1/spaces/${main}/threads/${root}`);
  return { state: r.body.state, following: r.body.following };
};
const follow = (client: ReturnType<typeof restClient>, root: string, body: object) =>
  client.post(`/v1/spaces/${main}/threads/${root}/follow`, body);
async function spaceOf(client: ReturnType<typeof restClient>) {
  const r = await client.get('/v1/unread');
  return (r.body.spaces as Array<{ spaceId: string; unfollowed: string[]; threads: Array<{ rootMessageId: string }> }>).find((s) => s.spaceId === main)!;
}

describe('follow and notify', () => {
  it('a thread nobody touched is followed, quietly', async () => {
    const root = await post(arjun, 'hourly check');
    expect(await stateOf(ramnique, root.id)).toEqual({ state: 'followed', following: false });
  });

  it('sets the follow and the bell in one write, and unfollowing takes the bell with it', async () => {
    const root = await post(arjun, 'ad spend');
    const on = await follow(ramnique, root.id, { state: 'notify' });
    expect(on.body).toMatchObject({ state: 'notify', following: true });
    const off = await follow(ramnique, root.id, { state: 'unfollowed' });
    expect(off.body).toMatchObject({ state: 'unfollowed', following: false });
    expect(await stateOf(ramnique, root.id)).toEqual({ state: 'unfollowed', following: false });
    // Following again gives the thread back without the bell.
    expect((await follow(ramnique, root.id, { state: 'followed' })).body).toMatchObject({ state: 'followed', following: false });
  });

  it('an unfollowed thread never badges and is named in the unread snapshot', async () => {
    const root = await post(arjun, 'noisy bot thread');
    await follow(ramnique, root.id, { state: 'unfollowed' });
    await post(arjun, 'reply 1', root.id);
    const space = await spaceOf(ramnique);
    expect(space.unfollowed).toContain(root.id);
    expect(space.threads.map((t) => t.rootMessageId)).not.toContain(root.id);
  });

  it("an older client's `following` is the bell alone: off leaves an unfollow standing, on brings the thread back", async () => {
    const root = await post(arjun, 'legacy client');
    await follow(ramnique, root.id, { state: 'unfollowed' });
    expect((await follow(ramnique, root.id, { following: false })).body).toMatchObject({ state: 'unfollowed' });
    expect((await follow(ramnique, root.id, { following: true })).body).toMatchObject({ state: 'notify' });
    expect((await follow(ramnique, root.id, { following: false })).body).toMatchObject({ state: 'followed' });
  });

  it('refuses both or neither of following and state', async () => {
    const root = await post(arjun, 'bad request');
    expect((await follow(ramnique, root.id, {})).status).toBe(400);
    expect((await follow(ramnique, root.id, { following: true, state: 'notify' })).status).toBe(400);
  });

  it('replying in a thread you unfollowed brings it back, with the bell', async () => {
    const root = await post(arjun, 'come back');
    await follow(ramnique, root.id, { state: 'unfollowed' });
    await post(ramnique, 'actually, one thing', root.id);
    expect(await stateOf(ramnique, root.id)).toEqual({ state: 'notify', following: true });
    expect((await spaceOf(ramnique)).unfollowed).not.toContain(root.id);
  });

  it('a mention reaches you in a thread you unfollowed, and leaves it unfollowed', async () => {
    const root = await post(arjun, 'stay away');
    await follow(ramnique, root.id, { state: 'unfollowed' });
    await post(arjun, '[@Ramnique](#member:ramnique) quick look?', root.id);
    expect(await stateOf(ramnique, root.id)).toEqual({ state: 'unfollowed', following: false });
    const activity = await ramnique.get(`/v1/activity?spaceId=${main}&kinds=mention`);
    expect((activity.body.items as Array<{ message: Message }>).some((i) => i.message.threadRoot === root.id)).toBe(true);
  });

  it('a mention in a followed thread turns the bell on, as before', async () => {
    const root = await post(arjun, 'normal thread');
    await post(arjun, '[@Ramnique](#member:ramnique) thoughts?', root.id);
    expect(await stateOf(ramnique, root.id)).toEqual({ state: 'notify', following: true });
  });
});
