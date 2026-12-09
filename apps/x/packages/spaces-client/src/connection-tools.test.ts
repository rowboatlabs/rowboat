import { describe, expect, it } from 'vitest';
import { harborChannelHandlers } from './channels.js';
import { SpacesClient } from './client.js';
import type { SpacesLive } from './live.js';
import type { SpaceSubscriptions } from './subscriptions.js';

// The tools side of the space-connection channels (spec §8 Space connections,
// tools, 2026-12-01): what the desktop and the web app ask Harbor for. Mocked
// fetch, as SpacesClient.listOrgMembers is tested: the routes are declared by
// the protocol, and this pins the path, the query and the body each channel
// sends, and that an answer is checked against the contract on the way back.

const SPACE = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const CONNECTION = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
const base = `http://org.test/v1/spaces/${SPACE}/connections/${CONNECTION}`;

const connection = {
  id: CONNECTION, spaceId: SPACE, memberId: 'conn-1', app: { slug: 'linear', name: 'Linear' }, name: 'Linear – Eng', status: 'active', triggers: [],
  filter: true, paused: false, createdBy: 'ramnique', createdAt: '2026-12-01T00:00:00.000Z', posted: 0, skipped: 0,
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

describe('the connection tools channels', () => {
  it('list the apps with a limit, and say when more matched than came back', async () => {
    const apps = [{ slug: 'cal', name: 'Cal.com', triggersCount: 0, toolsCount: 31 }];
    const { calls, table } = channels({ apps, available: true, truncated: true });
    expect(await table['spaces:listConnectionApps']({ orgId: 'org', search: 'cal com', limit: 20 })).toEqual({ apps, available: true, truncated: true });
    expect(calls).toEqual([{ url: 'http://org.test/v1/connections/apps?search=cal+com&limit=20', method: 'GET', body: undefined }]);

    // A server that predates tools says nothing of either, and the app gets neither.
    const old = channels({ apps: [{ slug: 'linear', name: 'Linear', triggersCount: 3 }], available: true });
    expect(await old.table['spaces:listConnectionApps']({ orgId: 'org' })).toEqual({ apps: [{ slug: 'linear', name: 'Linear', triggersCount: 3 }], available: true });
    expect(old.calls[0]!.url).toBe('http://org.test/v1/connections/apps');
  });

  it('send what agents may do with a connection, alone or with other changes', async () => {
    const { calls, table } = channels({ connection: { ...connection, agentAccess: 'read' } });
    const { connection: updated } = await table['spaces:updateSpaceConnection']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION, agentAccess: 'read' });
    expect(updated.agentAccess).toBe('read');
    expect(calls).toEqual([{ url: base, method: 'POST', body: { agentAccess: 'read', actingMode: 'direct' } }]);
  });

  it('read a connection from a server that predates tools as one agents cannot use', async () => {
    const { table } = channels({ connections: [connection], available: true, filterAvailable: false });
    expect((await table['spaces:listSpaceConnections']({ orgId: 'org', spaceId: SPACE })).connections[0]!.agentAccess).toBe('off');
  });

  it('list the actions a connection’s app offers', async () => {
    const tools = [{ slug: 'LINEAR_LIST_ISSUES', name: 'List issues', description: 'The issues of a team', input: { type: 'object' }, readOnly: true }];
    const { calls, table } = channels({ tools });
    expect(await table['spaces:listConnectionTools']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION, search: 'open issues', limit: 5 })).toEqual({ tools });
    expect(calls).toEqual([{ url: `${base}/tools?search=open+issues&limit=5`, method: 'GET', body: undefined }]);
  });

  it('list how a connection’s tools were used', async () => {
    const used = [
      { id: '01ARZ3NDEKTSV4RRFFQ69G5FAX', tool: 'LINEAR_CREATE_LINEAR_ISSUE', toolName: 'Create issue', readOnly: false, calledBy: 'scout', askedBy: 'arjun', decidedBy: 'harsh', status: 'done', successful: true, at: '2026-12-01T10:00:00.000Z' },
    ];
    const { calls, table } = channels({ calls: used });
    expect(await table['spaces:listConnectionCalls']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION, limit: 50 })).toEqual({ calls: used });
    expect(calls).toEqual([{ url: `${base}/calls?limit=50`, method: 'GET', body: undefined }]);

    const bare = channels({ calls: [] });
    await bare.table['spaces:listConnectionCalls']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION });
    expect(bare.calls[0]!.url).toBe(`${base}/calls`);
  });

  it('pass Harbor’s refusal on as it worded it, and refuse an answer that breaks the contract', async () => {
    const refused = channels({ code: 'forbidden', message: 'agents may not use Linear – Eng', retryable: false }, 403);
    await expect(refused.table['spaces:listConnectionTools']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION }))
      .rejects.toMatchObject({ status: 403, code: 'forbidden', message: 'agents may not use Linear – Eng' });
    const broken = channels({ calls: [{ id: 'not-a-ulid' }] });
    await expect(broken.table['spaces:listConnectionCalls']({ orgId: 'org', spaceId: SPACE, connectionId: CONNECTION })).rejects.toMatchObject({ code: 'internal' });
  });
});
