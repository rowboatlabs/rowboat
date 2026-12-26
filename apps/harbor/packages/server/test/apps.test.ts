import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { APP_HTML_MAX_BYTES, appToolNames, mcpTools, type App } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor } from './helpers.js';

// Server apps (spec §8 Server apps, 2026-12-26): pages the org's members and
// agents write, a version of which an admin turns on for everyone; what a
// page may call, as whom; and what it stores.

let harbor: RunningHarbor;
let spaceId: string;
let gaganAgent: Client;
const admin = () => restClient(harbor, 'dev-ramnique'); // the seed space's creator is the org's admin
const gagan = () => restClient(harbor, 'dev-gagan');
const prakhar = () => restClient(harbor, 'dev-prakhar');
const guest = () => restClient(harbor, 'dev-visitor');
const direct = { actingMode: 'direct' } as const;
const PAGE = '<!doctype html><title>Standup</title><script>rowboat.call("list_spaces", {})</script>';

async function tool<T>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

async function refused(client: Client, name: string, args: Record<string, unknown>): Promise<{ code: string; message: string }> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { code: string; message: string };
}

async function newApp(tools: string[] = ['list_spaces', 'post_message']): Promise<App> {
  const res = await gagan().post('/v1/apps', { name: 'Standup', description: 'Who is doing what', icon: '📋', tools, html: PAGE, ...direct });
  expect(res.status).toBe(200);
  return res.body.app as App;
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'prakhar', displayName: 'Prakhar' },
      { id: 'visitor', displayName: 'Visitor' },
    ],
    seedSpaces: [{ name: 'General', creator: 'ramnique' }],
  });
  spaceId = (await harbor.service.listSpaces({ memberId: 'ramnique' }))[0]!.id;
  expect((await admin().post('/v1/members/visitor/guest', { guest: true, ...direct })).status).toBe(200);
  gaganAgent = await agentClient(harbor, 'dev-gagan', { agentName: 'Rowboat' });
});

afterAll(async () => {
  await gaganAgent.close();
  await harbor.close();
});

describe('making and changing an app', () => {
  it('starts as a draft any member made, and every member is told', async () => {
    const live = await liveClient(harbor, 'dev-prakhar');
    const app = await newApp();
    expect(app).toMatchObject({ createdBy: 'gagan', latest: { version: 1, name: 'Standup', icon: '📋', tools: ['list_spaces', 'post_message'], by: { memberId: 'gagan', actingMode: 'direct' } } });
    expect(app.enabled).toBeUndefined();
    await live.until((frames) => frames.some((f) => f.kind === 'apps_changed'), 'apps_changed');
    live.close();
    expect((await prakhar().get('/v1/apps')).body.apps.map((a: App) => a.id)).toContain(app.id);
    const read = await prakhar().get(`/v1/apps/${app.id}`);
    expect(read.body).toMatchObject({ version: { version: 1 }, html: PAGE });
  });

  it('refuses a tool no app may be given, and a document over the limit', async () => {
    expect(appToolNames.has('post_message')).toBe(true);
    for (const withheld of ['set_member_role', 'remove_org_member', 'create_invite', 'delete_space', 'create_agent', 'update_app', 'no_such_tool']) {
      const res = await gagan().post('/v1/apps', { name: 'Bad', tools: [withheld], html: PAGE, ...direct });
      expect(res.status, withheld).toBe(400);
      expect(res.body.message).toContain(withheld);
    }
    const big = await gagan().post('/v1/apps', { name: 'Big', html: 'x'.repeat(APP_HTML_MAX_BYTES + 1), ...direct });
    expect(big.status).toBe(413);
  });

  it('makes a change a new version, by anyone, and no change nothing', async () => {
    const app = await newApp();
    const changed = await prakhar().post(`/v1/apps/${app.id}/versions`, { name: 'Daily standup', icon: '', ...direct });
    expect(changed.body.app.latest).toMatchObject({ version: 2, name: 'Daily standup', description: 'Who is doing what', tools: ['list_spaces', 'post_message'], by: { memberId: 'prakhar' } });
    expect(changed.body.app.latest.icon).toBeUndefined();
    expect((await prakhar().get(`/v1/apps/${app.id}`)).body.html).toBe(PAGE);
    const same = await prakhar().post(`/v1/apps/${app.id}/versions`, { name: 'Daily standup', html: PAGE, ...direct });
    expect(same.body.app.latest.version).toBe(2);
    // The first version is still there to read, and to turn on.
    expect((await gagan().get(`/v1/apps/${app.id}?version=1`)).body.version).toMatchObject({ version: 1, name: 'Standup', icon: '📋' });
    expect((await gagan().get(`/v1/apps/${app.id}?version=9`)).status).toBe(404);
  });

  it('is deleted by an admin or whoever made it, with what it stored', async () => {
    const app = await newApp();
    await gagan().put(`/v1/apps/${app.id}/data/notes`, { value: 'x' });
    expect((await prakhar().delete(`/v1/apps/${app.id}`)).status).toBe(403);
    expect((await gagan().delete(`/v1/apps/${app.id}`)).status).toBe(200);
    expect((await gagan().get(`/v1/apps/${app.id}`)).status).toBe(404);
    expect((await gagan().get(`/v1/apps/${app.id}/data`)).status).toBe(404);
    const second = await newApp();
    expect((await admin().delete(`/v1/apps/${second.id}`)).status).toBe(200);
  });
});

describe('turning an app on', () => {
  it('is an admin’s, for one version, which later changes do not move', async () => {
    const app = await newApp();
    expect((await gagan().put(`/v1/apps/${app.id}/enabled`, { version: 1, ...direct })).status).toBe(403);
    // A person's assistant acting for an admin is not the admin's OK.
    expect((await admin().put(`/v1/apps/${app.id}/enabled`, { version: 1, actingMode: 'agent' })).status).toBe(403);
    expect((await admin().put(`/v1/apps/${app.id}/enabled`, { version: 7, ...direct })).status).toBe(404);
    const on = await admin().put(`/v1/apps/${app.id}/enabled`, { version: 1, ...direct });
    expect(on.body.app.enabled).toMatchObject({ version: 1, name: 'Standup', enabledBy: 'ramnique' });

    await gagan().post(`/v1/apps/${app.id}/versions`, { html: PAGE + '<p>more</p>', tools: ['list_spaces', 'post_message', 'read_stream'], ...direct });
    const after = (await prakhar().get(`/v1/apps/${app.id}`)).body;
    expect(after.app.latest.version).toBe(2);
    expect(after.app.enabled.version).toBe(1);
    // Read with no version, a member gets the one turned on.
    expect(after.version.version).toBe(1);
    expect(after.html).toBe(PAGE);

    const off = await admin().put(`/v1/apps/${app.id}/enabled`, { version: null, ...direct });
    expect(off.body.app.enabled).toBeUndefined();
  });
});

describe('what an app calls', () => {
  it('runs a tool its version lists, as the person using it, labelled with its name', async () => {
    const app = await newApp();
    const posted = await prakhar().post(`/v1/apps/${app.id}/call`, { version: 1, tool: 'post_message', arguments: { spaceId, body: 'From the standup app' } });
    expect(posted.body.isError).toBe(false);
    const { messageId } = JSON.parse(posted.body.text);
    const stream = (await admin().get(`/v1/spaces/${spaceId}/stream`)).body.messages as any[];
    expect(stream.find((m) => m.id === messageId).author).toMatchObject({ memberId: 'prakhar', actingMode: 'agent', agentName: 'Standup' });
  });

  it('refuses a tool the version does not list, whatever a later version lists', async () => {
    const app = await newApp(['list_spaces']);
    await gagan().post(`/v1/apps/${app.id}/versions`, { tools: ['list_spaces', 'post_message'], ...direct });
    const v1 = await prakhar().post(`/v1/apps/${app.id}/call`, { version: 1, tool: 'post_message', arguments: { spaceId, body: 'no' } });
    expect(v1.status).toBe(403);
    expect(v1.body.message).toContain('list_spaces');
    const v2 = await prakhar().post(`/v1/apps/${app.id}/call`, { version: 2, tool: 'post_message', arguments: { spaceId, body: 'yes' } });
    expect(v2.body.isError).toBe(false);
    expect((await prakhar().post(`/v1/apps/${app.id}/call`, { version: 3, tool: 'list_spaces' })).status).toBe(404);
  });

  it('gives the app no more than its user has', async () => {
    const app = await newApp(['read_stream']);
    const privateSpace = (await admin().post('/v1/spaces', { name: 'Founders', visibility: 'private' })).body.space.id as string;
    const res = await prakhar().post(`/v1/apps/${app.id}/call`, { version: 1, tool: 'read_stream', arguments: { spaceId: privateSpace } });
    expect(res.body.isError).toBe(true);
    expect(res.body.text).toContain('forbidden');
  });
});

describe('what an app stores', () => {
  it('keeps one store everyone shares and one for each member', async () => {
    const app = await newApp();
    const set = await gagan().put(`/v1/apps/${app.id}/data/board`, { value: { cards: [1, 2] } });
    expect(set.body.entry).toMatchObject({ key: 'board', value: { cards: [1, 2] }, updatedBy: 'gagan' });
    await gagan().put(`/v1/apps/${app.id}/data/draft`, { value: 'mine only', scope: 'mine' });
    expect((await prakhar().get(`/v1/apps/${app.id}/data`)).body.entries).toMatchObject([{ key: 'board', value: { cards: [1, 2] } }]);
    expect((await prakhar().get(`/v1/apps/${app.id}/data?scope=mine`)).body.entries).toEqual([]);
    expect((await gagan().get(`/v1/apps/${app.id}/data?scope=mine&key=draft`)).body.entries).toMatchObject([{ key: 'draft', value: 'mine only' }]);
    // The last write wins.
    await prakhar().put(`/v1/apps/${app.id}/data/board`, { value: { cards: [] } });
    expect((await gagan().get(`/v1/apps/${app.id}/data?key=board`)).body.entries[0]).toMatchObject({ value: { cards: [] }, updatedBy: 'prakhar' });
    expect((await prakhar().delete(`/v1/apps/${app.id}/data/board`)).status).toBe(200);
    expect((await prakhar().delete(`/v1/apps/${app.id}/data/board`)).status).toBe(200);
    expect((await gagan().get(`/v1/apps/${app.id}/data`)).body.entries).toEqual([]);
    expect((await gagan().put(`/v1/apps/${app.id}/data/bad key`, { value: 1 })).status).toBe(400);
    expect((await gagan().put(`/v1/apps/${app.id}/data/k`, {})).status).toBe(400);
  });
});

describe('guests', () => {
  it('are told of no apps and can open none', async () => {
    const app = await newApp();
    expect((await guest().get('/v1/apps')).body.apps).toEqual([]);
    expect((await guest().get(`/v1/apps/${app.id}`)).status).toBe(403);
    expect((await guest().post(`/v1/apps/${app.id}/call`, { version: 1, tool: 'list_spaces' })).status).toBe(403);
    expect((await guest().post('/v1/apps', { name: 'Mine', html: PAGE, ...direct })).status).toBe(403);
  });
});

describe('the agent face', () => {
  it('makes, reads, changes and deletes an app, and feeds it data', async () => {
    const { app } = await tool<{ app: App }>(gaganAgent, 'create_app', { name: 'Metrics', tools: ['list_tasks'], html: PAGE });
    expect(app.latest).toMatchObject({ version: 1, description: '', by: { memberId: 'gagan', actingMode: 'agent', agentName: 'Rowboat' } });
    expect((await tool<{ apps: App[] }>(gaganAgent, 'list_apps')).apps.map((a) => a.id)).toContain(app.id);
    const updated = await tool<{ app: App }>(gaganAgent, 'update_app', { appId: app.id, html: PAGE + '<p>v2</p>' });
    expect(updated.app.latest.version).toBe(2);
    const read = await tool<{ html: string; version: { version: number } }>(gaganAgent, 'read_app', { appId: app.id });
    expect(read).toMatchObject({ version: { version: 2 }, html: PAGE + '<p>v2</p>' });

    await tool(gaganAgent, 'write_app_data', { appId: app.id, key: 'data.json', value: { rows: 3 } });
    expect((await prakhar().get(`/v1/apps/${app.id}/data`)).body.entries).toMatchObject([{ key: 'data.json', value: { rows: 3 } }]);
    expect((await tool<{ entries: unknown[] }>(gaganAgent, 'read_app_data', { appId: app.id, key: 'data.json' })).entries).toHaveLength(1);
    await tool(gaganAgent, 'write_app_data', { appId: app.id, key: 'data.json', value: null });
    expect((await tool<{ entries: unknown[] }>(gaganAgent, 'read_app_data', { appId: app.id })).entries).toEqual([]);

    expect(await refused(gaganAgent, 'create_app', { name: 'Bad', tools: ['set_member_role'], html: PAGE })).toMatchObject({ code: 'invalid_request' });
    await tool(gaganAgent, 'delete_app', { appId: app.id });
    expect(await refused(gaganAgent, 'read_app', { appId: app.id })).toMatchObject({ code: 'not_found' });
  });

  it('has no tool that turns an app on, and no app may manage apps', () => {
    const names = mcpTools.map((t) => t.name);
    expect(names.filter((n) => /enable|call_app/.test(n))).toEqual([]);
    for (const name of ['list_apps', 'read_app', 'create_app', 'update_app', 'delete_app', 'read_app_data', 'write_app_data']) {
      expect(names).toContain(name);
      expect(appToolNames.has(name), name).toBe(false);
    }
  });
});
