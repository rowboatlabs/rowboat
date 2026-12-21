import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpTools, type OrgSettings, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor } from './helpers.js';

// The org settings page (2026-12-21, Arjun in rowboat): every org-wide choice
// an admin makes, read by any member and set by an admin, over both faces.
// Each setting is pinned by the act it governs: who may create spaces and add
// agents, whether guests may be invited, whether a new space gets its agent,
// and which email domains an invite admits (the provisioned ones until an
// admin names their own). The invite policy is pinned in admin-controls.test.ts.

const ISSUER = 'https://auth.example.com';

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(_customer: string, input: { ref: string }) {
    return { key: `rbg_${input.ref}`, hint: 'abcd' };
  }
  async revokeGatewayKey() {}
}

class IdleModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  registry(): IModelRegistry {
    return { resolve: async (descriptor) => ({ descriptor, encodeMessages: (messages) => messages as never, stream: () => this.step() }) };
  }
  private async *step(): AsyncGenerator<LlmStreamEvent> {
    yield { type: 'completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, finishReason: 'stop', usage: {} };
  }
}

let harbor: RunningHarbor;
let adminAgent: Client;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const direct = { actingMode: 'direct' } as const;
const settings = async (): Promise<OrgSettings> => (await gagan().get('/v1/org/settings')).body.settings;
const patch = (body: Record<string, unknown>) => admin().patch('/v1/org/settings', body);

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    allowedEmailDomains: ['rowboatlabs.com'],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'tushar', displayName: 'Tushar' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models: new IdleModels(), billing: new FakeBilling(), pollMs: 20 },
  });
  await harbor.store.putIdentity(ISSUER, '9b2f4c1e-0000-4000-8000-000000000001', 'ramnique');
  adminAgent = await agentClient(harbor, 'dev-ramnique', { agentName: 'Rowboat' });
});

afterAll(async () => {
  await adminAgent.close();
  await harbor.close();
});

describe('the org settings', () => {
  it('start as the org was before they were settings, with the provisioned email domains', async () => {
    expect(await settings()).toEqual({
      invitePolicy: 'members',
      allowedEmailDomains: ['rowboatlabs.com'],
      newSpaceAgent: true,
      guestsAllowed: true,
      spaceCreation: 'members',
      agentCreation: 'members',
    });
  });

  it('are an admin’s to change; an unchanged value is a no-op with no frame', async () => {
    expect((await gagan().patch('/v1/org/settings', { guestsAllowed: false })).status).toBe(403);
    const live = await liveClient(harbor, 'dev-gagan');
    const same = await patch({ guestsAllowed: true, spaceCreation: 'members' });
    expect(same.status).toBe(200);
    const changed = await patch({ newSpaceAgent: false });
    expect(changed.body.settings).toMatchObject({ newSpaceAgent: false, guestsAllowed: true });
    await live.until((f) => f.some((x) => x.kind === 'invite_policy_changed'), 'invite_policy_changed');
    expect(live.frames.filter((x) => x.kind === 'invite_policy_changed')).toHaveLength(1);
    live.close();
    await patch({ newSpaceAgent: true });
  });

  it('refuse a malformed email domain, and keep domains lowercase and once each', async () => {
    expect((await patch({ allowedEmailDomains: ['@acme.com'] })).status).toBe(400);
    const set = await patch({ allowedEmailDomains: ['Acme.com', 'acme.com', 'rowboatlabs.com'] });
    expect(set.body.settings.allowedEmailDomains).toEqual(['acme.com', 'rowboatlabs.com']);
    // An admin's empty list admits anyone: it no longer falls back to the provisioned domains.
    expect((await patch({ allowedEmailDomains: [] })).body.settings.allowedEmailDomains).toEqual([]);
    await patch({ allowedEmailDomains: ['rowboatlabs.com'] });
  });

  it('spaceCreation: admins keeps space creation to admins', async () => {
    await patch({ spaceCreation: 'admins' });
    const refused = await gagan().post('/v1/spaces', { name: 'Side' });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain('only an admin can create spaces');
    expect((await admin().post('/v1/spaces', { name: 'Admins’ side' })).status).toBe(200);
    await patch({ spaceCreation: 'members' });
    expect((await gagan().post('/v1/spaces', { name: 'Side' })).status).toBe(200);
  });

  it('agentCreation: admins keeps adding agents to admins', async () => {
    await patch({ agentCreation: 'admins' });
    const refused = await gagan().post('/v1/agents', { displayName: 'Gagan’s bot' });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain('only an admin can add agents');
    expect((await admin().post('/v1/agents', { displayName: 'Ram’s bot' })).status).toBe(200);
    await patch({ agentCreation: 'members' });
    expect((await gagan().post('/v1/agents', { displayName: 'Gagan’s bot' })).status).toBe(200);
  });

  it('guestsAllowed: off refuses a guest invite and making a guest, never making a guest a full member', async () => {
    const lobby = (await admin().get('/v1/spaces')).body.spaces.find((s: Space) => s.name === 'Lobby').id;
    await admin().post('/v1/members/tushar/guest', { guest: true, ...direct });
    await patch({ guestsAllowed: false });
    expect((await admin().post('/v1/invites', { spaceId: lobby, guest: true })).status).toBe(403);
    expect((await admin().post('/v1/members/gagan/guest', { guest: true, ...direct })).status).toBe(403);
    expect((await admin().post('/v1/members/tushar/guest', { guest: false, ...direct })).status).toBe(200);
    await patch({ guestsAllowed: true });
    expect((await admin().post('/v1/invites', { spaceId: lobby, guest: true })).status).toBe(200);
  });

  it('newSpaceAgent: off, a new space starts without its agent', async () => {
    const on = (await admin().post('/v1/spaces', { name: 'With agent' })).body.space as Space;
    expect(on.agentId).toBeTruthy();
    await patch({ newSpaceAgent: false });
    const off = (await admin().post('/v1/spaces', { name: 'Without agent' })).body.space as Space;
    expect(off.agentId).toBeUndefined();
    await patch({ newSpaceAgent: true });
  });

  it('are the same over the agent face', async () => {
    const changed = await call<{ settings: OrgSettings }>(adminAgent, 'update_org_settings', { agentCreation: 'admins', guestsAllowed: false });
    expect(changed.settings).toMatchObject({ agentCreation: 'admins', guestsAllowed: false });
    expect((await call<{ settings: OrgSettings }>(adminAgent, 'get_org_settings', {})).settings).toEqual(changed.settings);
    await call(adminAgent, 'update_org_settings', { agentCreation: 'members', guestsAllowed: true });
  });
});
