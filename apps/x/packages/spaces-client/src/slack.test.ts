import { describe, expect, it } from 'vitest';
import { harborChannelHandlers } from './channels.js';
import { SpacesClient } from './client.js';
import type { SpacesLive } from './live.js';
import type { SpaceSubscriptions } from './subscriptions.js';

// The Slack channel channels (spec §8 Slack channels, 2026-12-10): what the
// desktop and the web app ask Harbor for. Mocked fetch, as the connection
// tools are tested: the routes are declared by the protocol, and this pins
// the path, the method and the body each channel sends, and that an answer is
// checked against the contract on the way back.

const SPACE = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const WORKSPACE = { id: 'T0123ACME', name: 'Acme', domain: 'acme.slack.com' };
const mirror = {
  spaceId: SPACE, workspace: WORKSPACE, channel: { id: 'C0456SUPPORT', name: 'support', shared: true },
  memberId: 'slack-1', status: 'active', createdBy: 'ramnique', createdAt: '2026-12-10T00:00:00.000Z',
};

function channels(body: unknown, status = 200) {
  const calls: { url: string; method: string | undefined; body: unknown }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const client = new SpacesClient({ baseUrl: 'http://org.test', token: 'dev-ramnique', fetchImpl });
  const table = harborChannelHandlers({
    getClient: () => client,
    getLive: () => ({}) as SpacesLive,
    subscriptions: {} as SpaceSubscriptions,
    emit: () => {},
  });
  return { calls, table };
}

describe('the Slack channels', () => {
  it('read what this server has: the app, your identities, the org’s installs', async () => {
    const status = {
      available: true,
      identities: [{ workspace: WORKSPACE, userId: 'U0789ARJUN', name: 'arjun', status: 'active', connectedAt: '2026-12-10T00:00:00.000Z' }],
      installs: [{ workspace: WORKSPACE, status: 'broken', installedBy: 'ramnique', installedAt: '2026-12-10T00:00:00.000Z' }],
    };
    const { calls, table } = channels(status);
    expect(await table['spaces:getSlack']({ orgId: 'org' })).toEqual(status);
    expect(calls).toEqual([{ url: 'http://org.test/v1/slack', method: 'GET', body: undefined }]);
  });

  it('ask where to sign in with Slack, to connect yourself or to add the app', async () => {
    const connect = channels({ authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=a' });
    expect(await connect.table['spaces:connectSlack']({ orgId: 'org' })).toEqual({ authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=a' });
    expect(connect.calls).toEqual([{ url: 'http://org.test/v1/slack/connect', method: 'POST', body: {} }]);

    const install = channels({ authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=b' });
    await install.table['spaces:installSlack']({ orgId: 'org' });
    expect(install.calls).toEqual([{ url: 'http://org.test/v1/slack/install', method: 'POST', body: {} }]);
  });

  it('disconnect an identity and remove an install, by workspace', async () => {
    const { calls, table } = channels({});
    expect(await table['spaces:disconnectSlack']({ orgId: 'org', workspaceId: WORKSPACE.id })).toEqual({});
    expect(await table['spaces:removeSlackInstall']({ orgId: 'org', workspaceId: WORKSPACE.id })).toEqual({});
    expect(calls).toEqual([
      { url: `http://org.test/v1/slack/identities/${WORKSPACE.id}`, method: 'DELETE', body: undefined },
      { url: `http://org.test/v1/slack/installs/${WORKSPACE.id}`, method: 'DELETE', body: undefined },
    ]);
  });

  it('list a workspace’s channels, narrowed by name on the server', async () => {
    const found = [{ id: 'C0456SUPPORT', name: 'support', private: false, shared: true, member: true }];
    const { calls, table } = channels({ channels: found });
    expect(await table['spaces:listSlackChannels']({ orgId: 'org', workspaceId: WORKSPACE.id, search: 'sup port' })).toEqual({ channels: found });
    await table['spaces:listSlackChannels']({ orgId: 'org', workspaceId: WORKSPACE.id });
    expect(calls.map((c) => c.url)).toEqual([
      `http://org.test/v1/slack/installs/${WORKSPACE.id}/channels?search=sup+port`,
      `http://org.test/v1/slack/installs/${WORKSPACE.id}/channels`,
    ]);
  });

  it('read, set and stop a space’s mirror, as a person acting directly', async () => {
    const read = channels({ mirror: null, available: true });
    expect(await read.table['spaces:getSlackMirror']({ orgId: 'org', spaceId: SPACE })).toEqual({ mirror: null, available: true });
    expect(read.calls).toEqual([{ url: `http://org.test/v1/spaces/${SPACE}/slack`, method: 'GET', body: undefined }]);

    const set = channels({ mirror });
    expect(await set.table['spaces:setSlackMirror']({ orgId: 'org', spaceId: SPACE, workspaceId: WORKSPACE.id, channelId: 'C0456SUPPORT' })).toEqual({ mirror });
    expect(set.calls).toEqual([{ url: `http://org.test/v1/spaces/${SPACE}/slack`, method: 'PUT', body: { workspaceId: WORKSPACE.id, channelId: 'C0456SUPPORT', actingMode: 'direct' } }]);

    const stop = channels({});
    expect(await stop.table['spaces:removeSlackMirror']({ orgId: 'org', spaceId: SPACE })).toEqual({});
    expect(stop.calls).toEqual([{ url: `http://org.test/v1/spaces/${SPACE}/slack`, method: 'DELETE', body: undefined }]);
  });

  it('pass Harbor’s refusal on as it worded it, and refuse an answer that breaks the contract', async () => {
    const refused = channels({ code: 'conflict', message: '#support is mirrored to another space', retryable: false }, 409);
    await expect(refused.table['spaces:setSlackMirror']({ orgId: 'org', spaceId: SPACE, workspaceId: WORKSPACE.id, channelId: 'C0456SUPPORT' }))
      .rejects.toMatchObject({ status: 409, code: 'conflict', message: '#support is mirrored to another space' });
    const broken = channels({ mirror: { ...mirror, channel: { id: 'not a slack id', name: 'support', shared: false } }, available: true });
    await expect(broken.table['spaces:getSlackMirror']({ orgId: 'org', spaceId: SPACE })).rejects.toMatchObject({ code: 'internal' });
  });
});
