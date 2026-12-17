import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Asset } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, startTestHarbor } from './helpers.js';

// Files view's "Last edited by" (2026-12-17): a listing entry names who made
// its head version. Only content edits count; a move keeps the editor it found.

let harbor: RunningHarbor;
let spaceId: string;
let agent: Client;

async function rest(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await fetch(`${harbor.url}${path}`, {
    method,
    headers: { authorization: 'Bearer dev-ramnique', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await res.json()) as any;
}

const entry = async (id: string): Promise<Asset> =>
  ((await rest('GET', `/v1/spaces/${spaceId}/assets`)).entries as Asset[]).find((e) => e.id === id)!;

describe('listAssets lastEditedBy', () => {
  beforeAll(async () => {
    harbor = await startTestHarbor({ orgName: 'Last Edited Org', seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }] });
    spaceId = (await rest('POST', '/v1/spaces', { name: 'Edits' })).space.id;
    agent = await agentClient(harbor, 'dev-ramnique', { agentName: 'claude' });
  }, 20_000);

  afterAll(async () => {
    await agent.close();
    await harbor.close();
  });

  it('names the creator, then whoever made the head version, and ignores a move', async () => {
    const created = await rest('POST', `/v1/spaces/${spaceId}/assets`, {
      path: 'plan.md', newContent: '# Plan\n', reason: 'start', actingMode: 'direct',
    });
    const id = created.asset.id as string;
    expect((await entry(id)).lastEditedBy).toMatchObject({ memberId: 'ramnique', actingMode: 'direct' });

    const edit = await callStructured<{ outcome: string }>(agent, 'propose_change', {
      spaceId, assetId: id, baseVersion: 1, newContent: '# Plan\n- ship\n', reason: 'expand',
    });
    expect(edit.outcome).toBe('applied');
    const byAgent = (await entry(id)).lastEditedBy;
    expect(byAgent).toMatchObject({ memberId: 'ramnique', agentName: 'claude' });
    expect(byAgent?.actingMode).not.toBe('direct');

    const moved = await rest('POST', `/v1/spaces/${spaceId}/assets/move`, {
      assetId: id, baseVersion: 2, toPath: 'plans/plan.md', reason: 'tidy', actingMode: 'direct',
    });
    expect(moved.asset?.path ?? moved.outcome).toBeTruthy();
    const after = await entry(id);
    expect(after.path).toBe('plans/plan.md');
    expect(after.lastEditedBy).toEqual(byAgent);

    // The agent face's list_assets carries the same field.
    const listed = await callStructured<{ entries: Asset[] }>(agent, 'list_assets', { spaceId });
    expect(listed.entries.find((e) => e.id === id)?.lastEditedBy).toEqual(byAgent);
  });
});
