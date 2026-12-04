import { expect, it, vi } from 'vitest';
import { OidcAuthDriver } from '../src/auth-oidc.js';
import { agentClient, callStructured, restClient, startFakeAs, startTestHarbor } from './helpers.js';
import { zip } from './slack-zip-fixture.js';

it('sign-in only suggests a sender and approval grants membership only on an exported roster', async () => {
  const as = await startFakeAs();
  const harbor = await startTestHarbor({
    auth: new OidcAuthDriver({ issuer: as.issuer }),
    seedMembers: [{ id: 'admin', displayName: 'Admin' }],
    seedSpaces: [{ name: 'Welcome', creator: 'admin' }],
  });
  const admin = { memberId: 'admin' };
  const input = {
    channelIds: ['design', 'former', 'missing'], workspace: 'team.slack.com',
    bytes: zip({
      'channels.json': [{ id: 'missing', name: 'missing' }],
      'groups.json': [{ id: 'design', name: 'design', members: ['future'] }, { id: 'former', name: 'former', members: [] }],
      'users.json': [{ id: 'future', deleted: true, profile: { real_name: 'Slack name', email: ' FUTURE@example.org ' } }],
      'former/2026-01-01.json': [{ ts: '1767225600.000001', type: 'message', user: 'future', text: 'Earlier message' }],
      'missing/2026-01-01.json': [{ ts: '1767225600.000001', type: 'message', user: 'other', text: 'Thanks', reactions: [{name:'wave', users:['future'], count:1}] }],
    }).toString('base64'),
  };
  try {
    await harbor.store.putIdentity(as.issuer, 'admin', 'admin');
    const bearer = await as.mint({ sub: 'admin' });
    const rest = restClient(harbor, bearer);
    const welcome = (await harbor.service.listSpaces(admin))[0]!;
    const invite = await harbor.service.createInvite(admin, { spaceIds: [welcome.id] });
    const job = await harbor.service.startSlackImport(admin, input);
    await vi.waitFor(async () => expect((await harbor.service.getSlackImport(admin, job.id)).status).toBe('completed'));
    expect((await harbor.store.listMemberships(job.channels[0]!.spaceId)).map(m => m.memberId)).toEqual(['admin']);
    const path = '/v1/imports/slack/suggestions';
    expect((await rest.get(path)).body.suggestions).toEqual([]);

    const newcomer = restClient(harbor, await as.mint({ sub: 'future', name: 'New name', email: 'Future@example.org' }));
    const joined = await newcomer.post('/v1/invites/accept', { token: invite.token });
    const memberId = joined.body.membership.memberId;
    expect((await newcomer.get('/v1/me')).status).toBe(200);
    expect((await newcomer.get(path)).status).toBe(403);
    const { suggestions } = (await rest.get(path)).body;
    expect(suggestions).toHaveLength(1);
    const [sender] = suggestions;
    const design = job.channels.find(c => c.id === 'design')!;
    expect(sender).toMatchObject({ memberId, memberName: 'New name', name: 'Slack name', deactivated: true, email: 'future@example.org' });
    expect(sender.destinations).toHaveLength(3);
    expect(sender.destinations.filter((d: {onRoster: boolean}) => d.onRoster)).toMatchObject([{ spaceId: design.spaceId }]);
    const review = (action: string) => rest.post(path + '/review', { ...sender, action });
    expect((await newcomer.post(path + '/review', { ...sender, action: 'approve' })).status).toBe(403);
    expect(await harbor.store.getMembership(design.spaceId, memberId)).toBeUndefined();
    expect(await harbor.store.getSlackProfileLink(design.spaceId, input.workspace, 'future')).toBeUndefined();
    expect((await review('dismiss')).status).toBe(200);
    expect((await review('approve')).status).toBe(400);
    const changed = restClient(harbor, await as.mint({ sub: 'future', email: 'changed@example.org' }));
    await changed.get('/v1/me');
    expect((await rest.get(path)).body.suggestions).toEqual([{ ...sender, dismissed: true }]);
    expect((await review('reopen')).status).toBe(200);
    expect((await review('approve')).status).toBe(400);
    await newcomer.get('/v1/me');

    const agent = await agentClient(harbor, bearer);
    try {
      expect(await callStructured(agent, 'list_slack_suggestions', {})).toMatchObject({ suggestions: expect.arrayContaining([sender]) });
      expect(await callStructured(agent, 'review_slack_suggestion', { ...sender, action: 'approve' })).toEqual({ reviewed: true });
    } finally { await agent.close(); }
    expect(await harbor.store.getMembership(design.spaceId, memberId)).toBeDefined();
    for (const channel of job.channels.filter(c => c.id !== 'design')) {
      expect(await harbor.store.getSlackProfileLink(channel.spaceId, input.workspace, 'future')).toBe(memberId);
      expect(await harbor.store.getMembership(channel.spaceId, memberId)).toBeUndefined();
    }
    expect((await rest.get(path)).body.suggestions).toEqual([]);
  } finally {
    await harbor.close();
    await new Promise<void>(resolve => as.server.close(() => resolve()));
  }
});
