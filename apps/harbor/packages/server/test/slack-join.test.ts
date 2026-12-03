import { expect, it, vi } from 'vitest';
import { OidcAuthDriver } from '../src/auth-oidc.js';
import { agentClient, callStructured, restClient, startFakeAs, startTestHarbor } from './helpers.js';
import { zip } from './slack-zip-fixture.js';

it('links a later verified invitee to their imported spaces and delivers a durable personal notice', async () => {
  const as = await startFakeAs();
  const harbor = await startTestHarbor({
    auth: new OidcAuthDriver({ issuer: as.issuer }),
    seedMembers: [{ id: 'admin', displayName: 'Admin' }, { id: 'current', displayName: 'Current member' }],
    seedSpaces: [{ name: 'Welcome', creator: 'admin' }],
  });
  const admin = { memberId: 'admin' };
  const input = {
    channelIds: ['design', 'other'], workspace: 'team.slack.com', linkByEmail: true,
    bytes: zip({
      'channels.json': [{ id: 'design', name: 'design', members: ['existing', 'future', 'ambiguous', 'first-sign-in'] },
        { id: 'other', name: 'other', members: ['existing'] }],
      'users.json': [
        { id: 'future', profile: { real_name: 'Old name', email: ' FUTURE@example.org ' } },
        { id: 'first-sign-in', profile: { email: 'first@example.org' } },
        { id: 'existing', profile: { email: 'current@example.org' } },
        { id: 'ambiguous', profile: { email: 'shared@example.org' } },
        { id: 'same-email', profile: { email: 'shared@example.org' } },
      ],
      'design/2026-01-01.json': [{ ts: '1767225600.000001', type: 'message', user: 'future', text: 'Earlier message' }],
    }).toString('base64'),
  };
  const waitJob = async (jobId: string) => vi.waitFor(async () =>
    expect((await harbor.service.getSlackImport(admin, jobId)).status).toBe('completed'), { timeout: 6000 });
  try {
    await harbor.store.recordVerifiedEmail('current', 'current@example.org', 1);
    await expect(harbor.service.startSlackImport({ memberId: 'current' }, input)).rejects.toThrow(/admin/);
    const review = await harbor.service.previewSlackPeople(admin, input);
    expect(review.people.find(p => p.id === 'future')).toMatchObject({ linkOnJoin: true });
    expect(review.people.find(p => p.id === 'ambiguous')).toMatchObject({ reason: 'conflict', candidates: [] });

    const welcome = (await harbor.service.listSpaces(admin))[0]!;
    const invite = await harbor.service.createInvite(admin, { spaceIds: [welcome.id] });
    const kept = await harbor.service.startSlackImport(admin, { ...input, workspace: 'keep.slack.com', linkByEmail: false });
    await waitJob(kept.id);
    const job = await harbor.service.startSlackImport(admin, input);
    await waitJob(job.id);
    const design = job.channels.find(c => c.id === 'design')!.spaceId;
    const other = job.channels.find(c => c.id === 'other')!.spaceId;
    expect(await harbor.store.getMembership(other, 'current')).toBeDefined();
    expect(await harbor.store.slackLinkNotices('current')).toEqual([]);

    const first = restClient(harbor, await as.mint({ sub: 'first', email: 'first@example.org', email_verified: true }));
    const joined = await first.post('/v1/invites/accept', { token: invite.token });
    expect(joined.status).toBe(200);
    const firstId = joined.body.membership.memberId as string;
    await vi.waitFor(async () => expect(await harbor.store.slackLinkNotices(firstId)).toHaveLength(1), { timeout: 6000 });

    const identity = { sub: 'newcomer', email: 'Future@Example.org', name: 'New name' };
    const now = Math.floor(Date.now() / 1000);
    const unverified = restClient(harbor, await as.mint({ ...identity, email_verified: false, iat: now }));
    const accepted = await unverified.post('/v1/invites/accept', { token: invite.token });
    expect(accepted.status).toBe(200);
    const newcomer = accepted.body.membership.memberId as string;
    expect(await harbor.store.matchedSlackEmailLinks()).toEqual([]);
    expect(await harbor.store.getMembership(design, newcomer)).toBeUndefined();

    const bearer = await as.mint({ ...identity, email_verified: true, iat: now + 1 });
    const rest = restClient(harbor, bearer);
    expect((await rest.get('/v1/me')).status).toBe(200);
    await vi.waitFor(async () => expect(await harbor.store.getSlackProfileLink(design, input.workspace, 'future')).toBe(newcomer), { timeout: 6000 });
    expect(await harbor.store.getMembership(design, newcomer)).toBeDefined();
    expect(await harbor.store.getMembership(other, newcomer)).toBeUndefined();
    expect(await harbor.store.getMembership(kept.channels[0]!.spaceId, newcomer)).toBeUndefined();
    const [message] = await harbor.store.listMessagesBySpace(design);
    expect((await rest.get(`/v1/spaces/${design}/messages/${message!.id}/slack-profile`)).body.memberId).toBe(newcomer);
    const notices = (await rest.get('/v1/spaces')).body.slackLinkNotices;
    expect(notices).toEqual([{ id: expect.any(String), spaceId: design }]);
    const ids = notices.map((n: { id: string }) => n.id);
    await harbor.service.dismissSlackLinkNotices(admin, ids);
    const agent = await agentClient(harbor, bearer);
    try {
      expect(await callStructured(agent, 'list_spaces', {})).toMatchObject({ slackLinkNotices: notices });
      expect(await callStructured(agent, 'dismiss_slack_link_notices', { ids })).toEqual({ dismissed: true });
    } finally { await agent.close(); }
    expect((await rest.post('/v1/me/slack-link-notices/dismiss', { ids })).status).toBe(200);
    expect((await rest.get('/v1/spaces')).body.slackLinkNotices).toBeUndefined();
    const append = await harbor.service.startSlackImport(admin, { ...input, existingChannels: 'append' });
    await waitJob(append.id);
    expect(await harbor.store.slackLinkNotices(newcomer)).toEqual([]);
    expect((await harbor.store.listEventsAfter(design, 0)).filter(({ event }) => event.type === 'slack_profile_linked' && event.memberId === newcomer)).toHaveLength(1);
  } finally {
    await harbor.close();
    await new Promise<void>(resolve => as.server.close(() => resolve()));
  }
}, 30000);
