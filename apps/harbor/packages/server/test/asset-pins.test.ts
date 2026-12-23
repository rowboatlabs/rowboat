import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Asset } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, restClient, startTestHarbor } from './helpers.js';

// Pinned files (2026-12-21, the Files redesign): one shared list per space.
// Pinning is a property of the file, not a change to it: no version, no
// change-set, one `asset_pinned` event; doing it twice is a no-op.

let harbor: RunningHarbor;
let spaceId: string;
let agent: Client;
const ram = () => restClient(harbor, 'dev-ramnique');

const entry = async (id: string, includeDeleted = false): Promise<Asset> =>
  ((await ram().get(`/v1/spaces/${spaceId}/assets${includeDeleted ? '?includeDeleted=true' : ''}`)).body.entries as Asset[]).find((e) => e.id === id)!;
const pinEvents = async () =>
  (await harbor.service.replay({ memberId: 'ramnique' }, spaceId, 0)).events.filter((e) => e.event.type === 'asset_pinned');

describe('pinAsset', () => {
  beforeAll(async () => {
    harbor = await startTestHarbor({
      orgName: 'Pins Org',
      seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'outsider', displayName: 'Outsider' }],
    });
    spaceId = (await ram().post('/v1/spaces', { name: 'Pins' })).body.space.id;
    agent = await agentClient(harbor, 'dev-ramnique', { agentName: 'claude' });
  }, 20_000);

  afterAll(async () => {
    await agent.close();
    await harbor.close();
  });

  it('pins and unpins on the render face, says who, and leaves the file as it was', async () => {
    const created = await ram().post(`/v1/spaces/${spaceId}/assets`, { path: 'plan.md', newContent: '# Plan\n', actingMode: 'direct' });
    const id = created.body.asset.id as string;
    const before = await entry(id);
    expect(before.pinned).toBeUndefined();

    const pinned = await ram().post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: true, actingMode: 'direct' });
    expect(pinned.status).toBe(200);
    expect(pinned.body).toEqual({ assetId: id, pinned: true });
    const after = await entry(id);
    expect(after.pinned?.by).toMatchObject({ memberId: 'ramnique', actingMode: 'direct' });
    expect(after.version).toBe(before.version);
    expect(after.updatedAt).toBe(before.updatedAt);
    expect((await ram().get(`/v1/spaces/${spaceId}/assets/${id}`)).body.recentHistory).toHaveLength(1);
    expect((await pinEvents()).map((e) => (e.event as any).pinned)).toEqual([true]);

    // Again: no write, no event.
    await ram().post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: true, actingMode: 'direct' });
    expect(await pinEvents()).toHaveLength(1);

    await ram().post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: false, actingMode: 'direct' });
    expect((await entry(id)).pinned).toBeUndefined();
    expect((await pinEvents()).map((e) => (e.event as any).pinned)).toEqual([true, false]);
  });

  it('is a tool on the agent face, attributed to the agent', async () => {
    const created = await callStructured<{ asset: { id: string } }>(agent, 'create_asset', {
      spaceId, path: 'readme.md', newContent: '# Hi\n', reason: 'start',
    });
    const id = created.asset.id;
    expect(await callStructured(agent, 'pin_asset', { spaceId, assetId: id, pinned: true })).toEqual({ assetId: id, pinned: true });
    expect((await entry(id)).pinned?.by).toMatchObject({ memberId: 'ramnique', agentName: 'claude' });
  });

  it('keeps a pin through delete and restore, refuses a file in the trash and a nonmember', async () => {
    const created = await ram().post(`/v1/spaces/${spaceId}/assets`, { path: 'brief.md', newContent: 'x\n', actingMode: 'direct' });
    const id = created.body.asset.id as string;
    await ram().post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: true, actingMode: 'direct' });
    await ram().post(`/v1/spaces/${spaceId}/assets/delete`, { assetId: id, baseVersion: 1, actingMode: 'direct' });
    expect((await entry(id, true)).pinned).toBeDefined();
    const refused = await ram().post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: false, actingMode: 'direct' });
    expect(refused.body.error?.code ?? refused.body.code).toBe('not_found');
    await ram().post(`/v1/spaces/${spaceId}/assets/restore`, { assetId: id, actingMode: 'direct' });
    expect((await entry(id)).pinned).toBeDefined();

    const outsider = await restClient(harbor, 'dev-outsider').post(`/v1/spaces/${spaceId}/assets/pin`, { assetId: id, pinned: false, actingMode: 'direct' });
    expect(outsider.status).toBe(403);
  });
});
