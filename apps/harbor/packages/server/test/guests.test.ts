import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Member } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, liveClient, restClient, startTestHarbor } from './helpers.js';

// Guests (spec §4 Guests, built 2026-12-10): a person in the spaces they were
// invited to and nowhere else. What the flag removes is pinned here, on both
// faces: browsing, self-join, the org-wide roster, and every way to grow the
// org. A new person coming in as a guest through an invite needs a real
// identity binding, so that is pinned in multi-org.test.ts.

let harbor: RunningHarbor;
let adminAgent: Client;
let guestAgent: Client;
const admin = () => restClient(harbor, 'dev-ramnique'); // the seed space's creator is the org's admin
const gagan = () => restClient(harbor, 'dev-gagan');
const guest = () => restClient(harbor, 'dev-tushar');
const direct = { actingMode: 'direct' } as const;
const ids = (members: Member[]) => members.map((m) => m.id).sort();
let lobby: string; // the seed space, with the three seeded members
let open: string; // open, the admin and gagan
let side: string; // private, the admin and prakhar

let gaganClient: Client | undefined;
const gaganAgent = async () => (gaganClient ??= await agentClient(harbor, 'dev-gagan', { agentName: 'Rowboat' }));

async function refused(client: Client, name: string, args: Record<string, unknown>): Promise<{ code: string }> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { code: string };
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'tushar', displayName: 'Tushar' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
  });
  lobby = (await admin().get('/v1/spaces')).body.spaces[0].id;
  // First sight makes these two members; neither is in the lobby.
  await restClient(harbor, 'dev-prakhar').get('/v1/me');
  await restClient(harbor, 'dev-arjun').get('/v1/me');
  open = (await admin().post('/v1/spaces', { name: 'Town hall', visibility: 'open' })).body.space.id;
  await admin().post(`/v1/spaces/${open}/members`, { memberIds: ['gagan'], ...direct });
  side = (await admin().post('/v1/spaces', { name: 'Side', visibility: 'private' })).body.space.id;
  await admin().post(`/v1/spaces/${side}/members`, { memberIds: ['prakhar'], ...direct });
  adminAgent = await agentClient(harbor, 'dev-ramnique', { agentName: 'Rowboat' });
  guestAgent = await agentClient(harbor, 'dev-tushar', { agentName: 'Rowboat' });
});

afterAll(async () => {
  await adminAgent.close();
  await guestAgent.close();
  await gaganClient?.close();
  await harbor.close();
});

describe('making a guest', () => {
  it('only an admin does; an admin or an agent is never one; the same value writes nothing', async () => {
    expect((await gagan().post('/v1/members/tushar/guest', { guest: true, ...direct })).status).toBe(403);
    const self = await admin().post('/v1/members/ramnique/guest', { guest: true, ...direct });
    expect(self.status).toBe(400);
    expect(self.body.message).toContain('make them a member first');

    const live = await liveClient(harbor, 'dev-gagan');
    const made = await admin().post('/v1/members/tushar/guest', { guest: true, ...direct });
    expect(made.status).toBe(200);
    expect(made.body.member.guest).toBe(true);
    await live.until((f) => f.some((x) => x.kind === 'profile_updated' && x.member.id === 'tushar' && x.member.guest === true), 'the guest’s profile frame');
    const before = live.frames.length;
    expect((await admin().post('/v1/members/tushar/guest', { guest: true, ...direct })).body.member.guest).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    expect(live.frames.length).toBe(before);
    live.close();

    expect((await admin().get('/v1/members')).body.members.find((m: Member) => m.id === 'tushar').guest).toBe(true);
    // A guest is made a full member before they are made an admin.
    const promoted = await admin().post('/v1/members/tushar/role', { role: 'admin', ...direct });
    expect(promoted.status).toBe(400);
    expect(promoted.body.message).toContain('full member first');
  });
});

describe('what a guest sees', () => {
  it('the roster is the people in their spaces, on both faces', async () => {
    const inLobby = ['gagan', 'ramnique', 'tushar'];
    expect(ids((await guest().get('/v1/members')).body.members)).toEqual(inLobby);
    expect(ids((await callStructured<{ members: Member[] }>(guestAgent, 'list_members', {})).members)).toEqual(inLobby);
    // Everyone else still sees the whole org, the guest in it.
    expect(ids((await gagan().get('/v1/members')).body.members)).toEqual(['arjun', 'gagan', 'prakhar', 'ramnique', 'tushar']);
  });

  it('browsing lists only open spaces they are in, and an open space they are not in does not read', async () => {
    // The seed put them in general, the org's default, before they were a guest.
    const browsed = (await guest().get('/v1/spaces/browse')).body.spaces as Array<{ space: { name: string }; joined: boolean }>;
    expect(browsed.map((s) => [s.space.name, s.joined])).toEqual([['general', true]]);
    expect((await gagan().get('/v1/spaces/browse')).body.spaces.map((s: { space: { id: string } }) => s.space.id)).toContain(open);
    expect((await guest().get(`/v1/spaces/${open}/members`)).status).toBe(403);
    expect((await guest().get(`/v1/spaces/${open}/stream`)).status).toBe(403);
    expect((await refused(guestAgent, 'read_stream', { spaceId: open })).code).toBe('forbidden');
    expect((await guest().get('/v1/chart')).status).toBe(403);
  });

  it('is told of a profile change only for someone they share a space with', async () => {
    const live = await liveClient(harbor, 'dev-tushar');
    await restClient(harbor, 'dev-arjun').put('/v1/me', { displayName: 'Arjun M' });
    await gagan().put('/v1/me', { title: 'Engineer' });
    await live.until((f) => f.some((x) => x.kind === 'profile_updated' && x.member.id === 'gagan'), 'gagan’s profile frame');
    expect(live.frames.some((x) => x.kind === 'profile_updated' && x.member.id === 'arjun')).toBe(false);
    live.close();
  });
});

describe('what a guest can’t do', () => {
  it('self-join, create a space, invite, add people or agents', async () => {
    const join = await guest().post(`/v1/spaces/${open}/join`, {});
    expect(join.status).toBe(403);
    expect(join.body.message).toContain('by invitation');
    expect((await refused(guestAgent, 'join_space', { spaceId: open })).code).toBe('forbidden');
    expect((await guest().post('/v1/spaces', { name: 'Mine' })).status).toBe(403);
    expect((await refused(guestAgent, 'create_space', { name: 'Mine' })).code).toBe('forbidden');
    expect((await guest().post('/v1/invites', { spaceId: lobby })).status).toBe(403);
    expect((await guest().post(`/v1/spaces/${lobby}/members`, { memberIds: ['arjun'], ...direct })).status).toBe(403);
    expect((await guest().post('/v1/agents', { displayName: 'Bot' })).status).toBe(403);
  });

  it('DM someone they can’t see; anyone may DM a guest, who then sees them', async () => {
    expect((await guest().post('/v1/direct', { memberId: 'gagan' })).status).toBe(200);
    const hidden = await guest().post('/v1/direct', { memberId: 'arjun' });
    expect(hidden.status).toBe(404);
    expect((await restClient(harbor, 'dev-arjun').post('/v1/direct', { memberId: 'tushar' })).status).toBe(200);
    expect(ids((await guest().get('/v1/members')).body.members)).toContain('arjun');
    expect((await guest().post('/v1/direct', { memberId: 'arjun' })).status).toBe(200);
  });

  it('still writes in their spaces, and is added to more by a member', async () => {
    expect((await guest().post(`/v1/spaces/${lobby}/messages`, { body: 'hello from outside', ...direct })).status).toBe(200);
    expect((await admin().post(`/v1/spaces/${side}/members`, { memberIds: ['tushar'], ...direct })).status).toBe(200);
    expect(ids((await guest().get('/v1/members')).body.members)).toContain('prakhar');
    expect((await guest().post(`/v1/spaces/${side}/messages`, { body: 'hi', ...direct })).status).toBe(200);
  });
});

describe('adding a guest to a space (Slack’s rule, 2026-12-18)', () => {
  it('a member adds a guest to a private space; only an admin to an open one', async () => {
    const priv = (await gagan().post('/v1/spaces', { name: 'Gagan’s', visibility: 'private' })).body.space.id;
    expect((await gagan().post(`/v1/spaces/${priv}/members`, { memberIds: ['tushar'], ...direct })).status).toBe(200);
    // All or nothing: the member in the same call is not added either.
    const refusedAdd = await gagan().post(`/v1/spaces/${open}/members`, { memberIds: ['prakhar', 'tushar'], ...direct });
    expect(refusedAdd.status).toBe(403);
    expect(refusedAdd.body.message).toContain('only an admin can add a guest to an open space');
    expect(ids((await gagan().get(`/v1/spaces/${open}/members`)).body.members)).not.toContain('prakhar');
    expect((await refused(await gaganAgent(), 'add_members', { spaceId: open, memberIds: ['tushar'] })).code).toBe('forbidden');

    // A member's link takes a guest into its private space and not its open one; an admin's into both.
    const priv2 = (await gagan().post('/v1/spaces', { name: 'Gagan’s 2', visibility: 'private' })).body.space.id;
    const link = (await gagan().post('/v1/invites', { spaceIds: [open, priv2] })).body;
    const viaMember = await guest().post('/v1/invites/accept', { token: link.token });
    expect(viaMember.body.spaces.map((s: { id: string }) => s.id)).toEqual([priv2]);
    expect((await admin().post(`/v1/spaces/${open}/members`, { memberIds: ['tushar'], ...direct })).status).toBe(200);
    expect((await guest().post(`/v1/spaces/${open}/messages`, { body: 'in', ...direct })).status).toBe(200);
    // Out again, so the tests below find them where they were.
    expect((await guest().post(`/v1/spaces/${open}/leave`, {})).status).toBe(200);
  });
});

describe('guest invites', () => {
  it('only an admin makes one, and it lists a space; the preview says guest', async () => {
    expect((await gagan().post('/v1/invites', { spaceId: lobby, guest: true })).status).toBe(403);
    const bare = await admin().post('/v1/invites', { guest: true });
    expect(bare.status).toBe(400);
    expect(bare.body.message).toContain('at least one space');
    const invite = await callStructured<{ token: string }>(adminAgent, 'create_invite', { spaceIds: [lobby], guest: true });
    const preview = (await restClient(harbor, 'dev-gagan').post('/v1/invites/resolve', { token: invite.token })).body;
    expect(preview.guest).toBe(true);
    expect(preview.spaces.map((s: { id: string }) => s.id)).toEqual([lobby]);
    const ordinary = (await admin().post('/v1/invites', { spaceId: lobby })).body;
    expect((await gagan().post('/v1/invites/resolve', { token: ordinary.token })).body.guest).toBeUndefined();
  });
});

describe('a full member again', () => {
  it('an admin turns the flag off; the org opens up', async () => {
    const back = await callStructured<{ member: Member }>(adminAgent, 'set_member_guest', { memberId: 'tushar', guest: false });
    expect(back.member.guest).toBeUndefined();
    expect(ids((await guest().get('/v1/members')).body.members)).toEqual(['arjun', 'gagan', 'prakhar', 'ramnique', 'tushar']);
    expect((await guest().post(`/v1/spaces/${open}/join`, {})).status).toBe(200);
  });
});
