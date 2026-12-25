import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgStore, pgliteDb, startHarbor, type HarborOptions, type RunningHarbor } from '@rowboat/harbor';
import { harborChannelHandlers, type HarborChannelHandlers } from './channels.js';
import { SpacesClient, SpacesRequestError } from './client.js';
import { SpacesLive } from './live.js';
import { SpaceSubscriptions } from './subscriptions.js';

// The space-connection channels (spec §8 Space connections, 2026-11-28)
// against the REAL Harbor, with stand-ins only for what sits outside it: the
// control plane that holds an app's authorisation, billing, and the model
// that words a post. This is what the desktop and the web app both serve, so
// it is where a wrong path or a dropped field would show. Since 2026-12-01
// (tools) the control plane also lists an app's actions and runs them.

const ISSUE = 'LINEAR_ISSUE_CREATED_TRIGGER';
type Connections = NonNullable<HarborOptions['connections']>;

const LIST_ISSUES = { slug: 'LINEAR_LIST_ISSUES', app: 'linear', name: 'List issues', description: 'List the issues of a team', input: { type: 'object', properties: { team_id: { type: 'string' } } }, readOnly: true };

/** The control plane as Harbor sees it: an app with one trigger that needs a team and one action, an app with actions and no events, accounts a test can authorise. */
const accounts = new Map<string, string>();
let made = 0;
const backend: Connections['backend'] = {
  apps: async () => ({ items: [
    { slug: 'linear', name: 'Linear', logo: 'https://logos.test/linear.svg', description: 'Issue tracking', triggersCount: 1, toolsCount: 1, managedAuth: true },
    { slug: 'cal', name: 'Cal.com', triggersCount: 0, toolsCount: 31, managedAuth: true },
  ] }),
  triggerTypes: async (app) => (app === 'linear' ? [{ slug: ISSUE, name: 'Issue created', description: 'A new issue in a team', config: { type: 'object', properties: { team_id: { type: 'string' } }, required: ['team_id'] } }] : []),
  tools: async (app) => (app === 'linear' ? [LIST_ISSUES] : []),
  tool: async (slug) => (slug === LIST_ISSUES.slug ? LIST_ISSUES : undefined),
  execute: async () => ({ successful: true, data: { issues: [] } }),
  link: async (_ref, input) => {
    const accountId = `ca_${++made}`;
    accounts.set(accountId, 'INITIATED');
    return { accountId, redirectUrl: `https://connect.test/link/${accountId}?app=${input.app}` };
  },
  account: async (_ref, accountId) => (accounts.has(accountId) ? { status: accounts.get(accountId)! } : undefined),
  createTrigger: async () => ({ triggerId: `ti_${++made}` }),
  deleteTrigger: async () => undefined,
  deleteConnection: async () => undefined,
  verify: () => false,
};
const billing: Connections['billing'] = {
  accountFor: () => 'customer-1',
  mintGatewayKey: async (_customer, input) => ({ key: `rbg_${input.ref}`, hint: 'test' }),
  revokeGatewayKey: async () => undefined,
};

let harbor: RunningHarbor;
let live: SpacesLive;
let table: HarborChannelHandlers;
let spaceId: string;
const orgId = 'org-1';

beforeAll(async () => {
  // Harbor seals each connection's gateway key, which needs the deployment's key.
  process.env.HARBOR_INTEGRATION_KEY = 'c'.repeat(64);
  const db = await pgliteDb();
  const store = new PgStore(db);
  await store.init();
  const started = await startHarbor({
    orgName: 'Connections Test Org',
    store,
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    connections: { backend, billing, writer: { write: async () => 'An update.' }, tickMs: 60_000 },
  });
  harbor = { ...started, close: async () => { await started.close(); await db.close(); } };
  const client = new SpacesClient({ baseUrl: harbor.url, token: 'dev-ramnique' });
  live = new SpacesLive({ baseUrl: harbor.url, token: 'dev-ramnique' });
  table = harborChannelHandlers({
    getClient: () => client,
    getLive: () => live,
    subscriptions: new SpaceSubscriptions({ getLive: () => live, onRuntimeReset: () => () => {} }),
    emit: () => {},
  });
  spaceId = (await table['spaces:createSpace']({ orgId, name: 'Engineering' })).space.id;
  // In-process Postgres applies every migration before the first request: seconds, and past the default ten on a loaded machine.
}, 30_000);

afterAll(async () => {
  live.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('the space-connection channels', () => {
  it('list the apps a space can connect and what one can post', async () => {
    expect(await table['spaces:listConnectionApps']({ orgId })).toEqual({
      apps: [
        { slug: 'linear', name: 'Linear', logo: 'https://logos.test/linear.svg', description: 'Issue tracking', triggersCount: 1, toolsCount: 1 },
        // An app with actions and no events (tools, 2026-12-01): a space connects it for its agents to use.
        { slug: 'cal', name: 'Cal.com', triggersCount: 0, toolsCount: 31 },
      ],
      available: true,
    });
    // More matched than the limit let through: the picker says so.
    expect(await table['spaces:listConnectionApps']({ orgId, limit: 1 })).toMatchObject({ apps: [{ slug: 'linear' }], truncated: true });
    expect((await table['spaces:listConnectionApps']({ orgId, search: 'nothing like it' })).apps).toEqual([]);
    // Asked for one space (2026-12-25): a shared space can connect everything; the handler passes the space on, so one you are not in is refused.
    expect((await table['spaces:listConnectionApps']({ orgId, spaceId })).apps.map((a) => a.slug)).toEqual(['linear', 'cal']);
    await expect(table['spaces:listConnectionApps']({ orgId, spaceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).rejects.toThrow();
    // The panel reads "this app sends no events" from an empty list here, since a connection does not say.
    expect(await table['spaces:listConnectionTriggers']({ orgId, app: 'cal' })).toEqual({ triggers: [] });
    const { triggers } = await table['spaces:listConnectionTriggers']({ orgId, app: 'linear' });
    expect(triggers.map((t) => t.slug)).toEqual([ISSUE]);
    expect(triggers[0]!.config).toMatchObject({ required: ['team_id'] });
  });

  it('connect an app, see it authorised, choose what it posts, pause it, read its events and disconnect it', async () => {
    expect(await table['spaces:listSpaceConnections']({ orgId, spaceId })).toEqual({ connections: [], available: true, filterAvailable: false });

    const created = await table['spaces:createSpaceConnection']({ orgId, spaceId, app: 'linear', name: 'Linear – Eng' });
    expect(created.connection).toMatchObject({ name: 'Linear – Eng', status: 'pending', app: { slug: 'linear', name: 'Linear' }, createdBy: 'ramnique', filter: true, paused: false, agentAccess: 'write', askBeforeChanges: true });
    expect(created.authorizeUrl).toMatch(/^https:\/\/connect\.test\/link\/ca_/);
    const connectionId = created.connection.id;
    // Its member is in the space, an agent of the connection kind.
    const members = (await table['spaces:listMembers']({ orgId, spaceId })).members;
    expect(members.find((m) => m.id === created.connection.memberId)).toMatchObject({ kind: 'agent', agentKind: 'connection', displayName: 'Linear – Eng' });

    // Nothing to choose before the app is authorised: Harbor says so, in words the panel shows as they are.
    const early = await table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, triggers: [{ slug: ISSUE, config: { team_id: 'ENG' } }] }).catch((e: unknown) => e);
    expect(early).toBeInstanceOf(SpacesRequestError);
    expect(early).toMatchObject({ code: 'invalid_request', message: expect.stringMatching(/not authorised yet/) });

    // Nor may what agents may do be changed before then (tools, 2026-12-01); a new connection starts open to them (2026-12-08).
    await expect(table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, agentAccess: 'read' })).rejects.toMatchObject({ code: 'invalid_request' });

    // A fresh address, and the read that follows the person's authorising moves it to active.
    const again = await table['spaces:authorizeSpaceConnection']({ orgId, spaceId, connectionId });
    expect(again.authorizeUrl).not.toBe(created.authorizeUrl);
    for (const id of accounts.keys()) accounts.set(id, 'ACTIVE');
    expect((await table['spaces:listSpaceConnections']({ orgId, spaceId })).connections).toMatchObject([{ id: connectionId, status: 'active', triggers: [] }]);

    await expect(table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, triggers: [{ slug: ISSUE, config: {} }] }))
      .rejects.toMatchObject({ code: 'invalid_request', message: 'Issue created needs team_id' });
    const { connection } = await table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, name: 'Linear issues', triggers: [{ slug: ISSUE, config: { team_id: 'ENG' } }], filter: false, paused: true });
    expect(connection).toMatchObject({ name: 'Linear issues', filter: false, paused: true, triggers: [{ slug: ISSUE, name: 'Issue created', config: { team_id: 'ENG' } }] });
    // A field left out is left alone.
    expect((await table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, paused: false })).connection).toMatchObject({ name: 'Linear issues', filter: false, paused: false });

    expect(await table['spaces:listConnectionEvents']({ orgId, spaceId, connectionId, outcome: 'skipped', limit: 10 })).toEqual({ events: [] });

    // Tools (2026-12-01): while agents may not use it, its actions are nobody's to list; let in, they are listed, and a use is recorded for the admin.
    expect((await table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, agentAccess: 'off' })).connection).toMatchObject({ agentAccess: 'off' });
    await expect(table['spaces:listConnectionTools']({ orgId, spaceId, connectionId })).rejects.toMatchObject({ code: 'forbidden' });
    expect((await table['spaces:updateSpaceConnection']({ orgId, spaceId, connectionId, agentAccess: 'read' })).connection).toMatchObject({ agentAccess: 'read', name: 'Linear issues' });
    expect(await table['spaces:listConnectionTools']({ orgId, spaceId, connectionId, search: 'issues', limit: 5 })).toEqual({
      tools: [{ slug: LIST_ISSUES.slug, name: 'List issues', description: 'List the issues of a team', input: LIST_ISSUES.input, readOnly: true }],
    });
    expect(await table['spaces:listConnectionCalls']({ orgId, spaceId, connectionId })).toEqual({ calls: [] });
    // Running an action has no channel (an agent does it through the org's MCP face), so the test speaks the route itself.
    const ran = await fetch(`${harbor.url}/v1/spaces/${spaceId}/connections/${connectionId}/tools/call`, {
      method: 'POST',
      headers: { authorization: 'Bearer dev-ramnique', 'content-type': 'application/json' },
      body: JSON.stringify({ tool: LIST_ISSUES.slug, arguments: { team_id: 'ENG' } }),
    });
    expect(await ran.json()).toMatchObject({ status: 'done', successful: true });
    expect((await table['spaces:listConnectionCalls']({ orgId, spaceId, connectionId, limit: 10 })).calls).toMatchObject([
      { tool: LIST_ISSUES.slug, toolName: 'List issues', readOnly: true, calledBy: 'ramnique', status: 'done', successful: true },
    ]);

    expect(await table['spaces:deleteSpaceConnection']({ orgId, spaceId, connectionId })).toEqual({});
    expect((await table['spaces:listSpaceConnections']({ orgId, spaceId })).connections).toEqual([]);
    // Idempotent, as the route is.
    expect(await table['spaces:deleteSpaceConnection']({ orgId, spaceId, connectionId })).toEqual({});
  });
});
