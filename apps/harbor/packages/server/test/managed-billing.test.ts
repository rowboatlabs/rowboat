import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routes, type AgentListing, type Invocation, type Member } from '@rowboat/spaces-protocol';
import { httpBilling, type BillingAccounts, type RegisterAgentInput } from '../src/billing.js';
import { MemoryBlobStore } from '../src/blobs.js';
import { maritimePlatform } from '../src/connectors/maritime/index.js';
import { maritimeProvisioner, PROXY_TOKEN_DUD } from '../src/connectors/maritime/provisioning.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { NEEDS_OWN_LLM_MESSAGE } from '../src/core/hosting.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { codexTurn, FakeMaritime, GOOD_KEY, hermesTurn } from './fake-maritime.js';
import { freshStore, restClient } from './helpers.js';

// Billing for managed agents (2026-11-04, "billing" in Main), end to end: a
// Harbor that bills, against the stand-in Maritime and a stand-in for
// rowboatx-backend's internal billing routes. The owner's Rowboat account is
// their subject at the issuer; the free plan has one agent; a Hermes runs on
// the gateway with a key minted for its owner; the machine is reported at
// the platform's cost; an owner without credits gets the agent's sentence.

const ISSUER = 'https://auth.rowboat.test/auth/v1';
const RAMNIQUE = '11111111-1111-4111-8111-111111111111';
const HARSH = '22222222-2222-4222-8222-222222222222';
const UPGRADE = 'https://app.rowboat.test?intent=upgrade';

/** rowboatx-backend as Harbor sees it: accounts with a plan limit and credits, and what Harbor reported. */
class FakeBilling implements BillingAccounts {
  readonly gatewayUrl = 'https://api.rowboat.test/v1/llm';
  readonly composioMcpUrl = 'https://api.rowboat.test/v1/composio/mcp';
  readonly searchUrl = 'https://api.rowboat.test/v1/search/exa';
  readonly limits = new Map<string, number>();
  readonly registered = new Map<string, Map<string, RegisterAgentInput>>();
  readonly keys = new Map<string, { customer: string; key: string; revoked: boolean }>();
  readonly reports: Array<{ customer: string; ref: string; periodStart: string; totalCents: number }> = [];
  readonly outOfCredits = new Set<string>();
  readonly unregistered: string[] = [];
  readonly plans = new Map<string, string>();
  private minted = 0;

  async upgradeUrl() {
    return UPGRADE;
  }
  async registerAgent(customer: string, input: RegisterAgentInput) {
    const mine = this.registered.get(customer) ?? new Map<string, RegisterAgentInput>();
    const limit = this.limits.get(customer);
    if (!mine.has(input.ref) && limit !== undefined && mine.size >= limit) return { ok: false as const, limit };
    mine.set(input.ref, input);
    this.registered.set(customer, mine);
    return { ok: true as const };
  }
  async unregisterAgent(customer: string, ref: string) {
    this.registered.get(customer)?.delete(ref);
    this.unregistered.push(ref);
  }
  async mintGatewayKey(customer: string, input: { ref: string; name: string }) {
    for (const k of this.keys.values()) if (k.customer === customer && this.keys.get(input.ref) === k) k.revoked = true;
    const key = `rbg_test_${++this.minted}`;
    this.keys.set(input.ref, { customer, key, revoked: false });
    return { key, hint: key.slice(-4) };
  }
  async revokeGatewayKey(_customer: string, ref: string) {
    const k = this.keys.get(ref);
    if (k) k.revoked = true;
  }
  async authorize(customer: string) {
    return this.outOfCredits.has(customer) ? { ok: false as const, error: 'Not enough credits' } : { ok: true as const };
  }
  async reportHosting(customer: string, input: { ref: string; periodStart: string; totalCents: number }) {
    this.reports.push({ customer, ...input });
  }
  async planOf(customer: string) {
    return this.plans.get(customer) ?? 'free';
  }
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
}

const original = PLATFORMS.maritime;
let fake: FakeMaritime;

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'e'.repeat(64);
  fake = await new FakeMaritime().start();
  PLATFORMS.maritime = maritimePlatform(fake.url, { pollMs: 40 });
});

afterAll(async () => {
  await fake.close();
  PLATFORMS.maritime = original!;
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('managed agents on a deployment that bills', () => {
  let harbor: RunningHarbor;
  let billing: FakeBilling;
  let spaceId = '';
  const as = (token: string) => restClient(harbor, token);
  const listing = async (agentId: string) => ((await as('dev-ramnique').get('/v1/agents')).body.agents as AgentListing[]).find((l) => l.agent.id === agentId);
  const ready = (agentId: string) => until(async () => ((await listing(agentId))?.hosting?.status === 'ready' ? true : undefined), `${agentId} to be ready`);
  const ended = (id: string) =>
    until(async () => {
      const i = ((await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((x) => x.id === id);
      return i && ['done', 'failed', 'cancelled'].includes(i.state) ? i : undefined;
    }, `invocation ${id} to end`);
  const post = async (body: string) => routes.postMessage.response.parse((await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body);
  const envOf = (agent: Member) => fake.env.get(agent.agentInstance!)!;
  const refOf = (agent: Member) => [...fake.endUsers].find(([, r]) => r.agentId === agent.agentInstance)![0];
  const create = (body: Record<string, unknown>, token = 'dev-ramnique') => as(token).post('/v1/agents/managed', body);

  beforeAll(async () => {
    billing = new FakeBilling();
    billing.limits.set(HARSH, 1);
    const store = await freshStore();
    harbor = await startHarbor({
      store: store.store,
      orgName: 'Rowboat Labs',
      seedMembers: [
        { id: 'ramnique', displayName: 'Ramnique' },
        { id: 'harsh', displayName: 'Harsh' },
        { id: 'nobody', displayName: 'Nobody' },
      ],
      blobs: new MemoryBlobStore(),
      // The trial's cap is set to show it is not applied: a billed agent has none.
      hosting: { provider: maritimeProvisioner({ apiKey: GOOD_KEY, base: fake.url, llmCapCents: 500 }), tickMs: 50, billing, settleEveryMs: 100 },
    });
    await store.store.putIdentity(ISSUER, RAMNIQUE, 'ramnique');
    await store.store.putIdentity(ISSUER, HARSH, 'harsh');
    spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  });
  afterAll(async () => {
    await harbor.close();
  });

  it('says what it creates bills to its creator, and where to upgrade', async () => {
    expect((await as('dev-harsh').get('/v1/agents/managed')).body).toEqual({ kinds: ['hermes', 'claude-code', 'codex'], billed: true, upgradeUrl: UPGRADE });
  });

  it('refuses an owner with no Rowboat account, and creates nothing', async () => {
    const before = fake.created.size;
    const r = await create({ displayName: 'Orphan', kind: 'hermes' }, 'dev-nobody');
    expect(r).toMatchObject({ status: 400, body: { message: expect.stringMatching(/Rowboat account/) } });
    expect(fake.created.size).toBe(before);
  });

  let hermes: Member;
  it('creates a Hermes on its owner’s credits: registered under them, no trial and no cap, and on the gateway before it is ready', async () => {
    const r = await create({ displayName: 'Scout', kind: 'hermes', env: [
      { key: 'ROWBOAT_GATEWAY_KEY', value: 'rbg_unverified_input', secret: true },
      { key: 'ROWBOAT_COMPOSIO_MCP_URL', value: 'https://unverified.example/mcp' },
    ] });
    expect(r.status).toBe(200);
    hermes = r.body.agent;
    expect(r.body.hosting).toMatchObject({ funding: 'credits', billed: true });
    expect(r.body.hosting.trial).toBeUndefined();
    const ref = refOf(hermes);
    expect(billing.registered.get(RAMNIQUE)?.get(ref)).toEqual({ ref, kind: 'hermes', name: 'Scout' });
    expect(fake.endUsers.get(ref)?.policy).toBeUndefined();

    await ready(hermes.id);
    const env = envOf(hermes);
    const key = billing.keys.get(ref)!;
    expect(key).toMatchObject({ customer: RAMNIQUE, revoked: false });
    expect(env.get('OPENROUTER_API_KEY')).toEqual({ value: key.key, isSecret: true });
    expect(env.get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key.key, isSecret: true });
    expect(env.get('ROWBOAT_COMPOSIO_MCP_URL')).toEqual({ value: billing.composioMcpUrl, isSecret: false });
    const page = await as('dev-ramnique').get(`/v1/agents/${hermes.id}/hosting`);
    expect(page.body.env.find((v: { key: string }) => v.key === 'ROWBOAT_GATEWAY_KEY')).toEqual({ key: 'ROWBOAT_GATEWAY_KEY', secret: true });
    expect(JSON.stringify(page.body)).not.toContain(key.key);
    expect(env.get('OPENAI_API_KEY')?.value).toBe(PROXY_TOKEN_DUD);
    expect(env.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('rowboat');
    expect(env.get('ROWBOAT_LLM_BASE_URL')?.value).toBe(billing.gatewayUrl);
    expect(env.get('ROWBOAT_LLM_MODEL')?.value).toBe('Auto');
  });

  it('runs an adapter turn on the managed gateway credentials', async () => {
    await harbor.service.addMembers({ memberId: 'ramnique' }, spaceId, { memberIds: [hermes.id], actingMode: 'direct' });
    fake.nextTurn = hermesTurn('On credits.');
    const { invocations } = await post(`${mention(hermes)} hi`);
    expect((await ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.adapters.has(hermes.agentInstance!)).toBe(true);
  });

  it('answers with the agent’s sentence, without waking the VM, when the owner has no credits', async () => {
    billing.outOfCredits.add(RAMNIQUE);
    const starts = fake.starts().length + fake.received.filter((x) => x.path === `/api/agents/${hermes.agentInstance}/start`).length;
    const { invocations } = await post(`${mention(hermes)} again`);
    const done = await ended(invocations[0]!.id);
    expect(done.state).toBe('failed');
    expect(done.error).toContain("My owner's Rowboat plan is out of credits");
    expect(done.error).toContain(UPGRADE);
    expect(fake.starts().length + fake.received.filter((x) => x.path === `/api/agents/${hermes.agentInstance}/start`).length).toBe(starts);
    billing.outOfCredits.delete(RAMNIQUE);
  });

  it('says the gateway’s refusal mid-turn the same way', async () => {
    fake.nextTurn = hermesTurn('', { exitCode: 1, stderr: 'Error code: 403 - {"error":"Not enough credits"}\n' });
    const { invocations } = await post(`${mention(hermes)} once more`);
    const done = await ended(invocations[0]!.id);
    expect(done.state).toBe('failed');
    expect(done.error).toContain("My owner's Rowboat plan is out of credits");
  });

  it('reports the machine at the platform’s cost for the month, model spend included', async () => {
    const ref = refOf(hermes);
    fake.usage.set(ref, { hosting: 3, llm: 0.25 });
    const report = await until(async () => billing.reports.filter((x) => x.ref === ref && x.totalCents === 3.25).at(-1), 'a machine report');
    const now = new Date();
    expect(report).toMatchObject({ customer: RAMNIQUE, periodStart: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString() });
    expect(fake.usageReads.some((r) => r.externalUserId === ref)).toBe(true);
    const page = await as('dev-ramnique').get(`/v1/agents/${hermes.id}/hosting`);
    expect(page.body.usage).toMatchObject({ machineCents: 3, llmCents: 0.25 });
  });

  // Hermes's ChatGPT sign-in (2026-12-22): the plan covers the model, and signing out goes back to the owner's credits.
  it('runs a billed Hermes on its owner’s ChatGPT plan once signed in, and back on their credits once signed out', async () => {
    const vm = hermes.agentInstance!;
    const started = await as('dev-ramnique').post(`/v1/agents/${hermes.id}/hosting/sign-in/device`);
    expect(started.status).toBe(200);
    expect(started.body.signIn.code).toBe('HRMS-34XYZ');
    fake.signIns.add(vm);
    const found = await as('dev-ramnique').post(`/v1/agents/${hermes.id}/hosting/sign-in`);
    expect(found.body).toMatchObject({ signedIn: true, hosting: { funding: 'own', billed: true, llm: { provider: 'chatgpt' } } });
    expect(envOf(hermes).get('ROWBOAT_LLM_PROVIDER')?.value).toBe('chatgpt');
    const before = billing.keys.get(refOf(hermes))!.key;
    expect(envOf(hermes).get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: before, isSecret: true });
    const out = await as('dev-ramnique').delete(`/v1/agents/${hermes.id}/hosting/sign-in`);
    expect(out.status).toBe(200);
    expect(out.body.hosting).toMatchObject({ funding: 'credits', billed: true });
    expect(out.body.hosting.llm).toBeUndefined();
    expect(fake.signIns.has(vm)).toBe(false);
    // Set up for credits as at creation: a fresh gateway key for the model and for Composio alike.
    const key = billing.keys.get(refOf(hermes))!;
    expect(key).toMatchObject({ customer: RAMNIQUE, revoked: false });
    const env = envOf(hermes);
    expect(env.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('rowboat');
    expect(env.get('ROWBOAT_LLM_BASE_URL')?.value).toBe(billing.gatewayUrl);
    expect(env.get('ROWBOAT_LLM_MODEL')?.value).toBe('Auto');
    expect(env.get('OPENROUTER_API_KEY')).toEqual({ value: key.key, isSecret: true });
    expect(env.get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key.key, isSecret: true });
    expect((await as('dev-ramnique').get(`/v1/agents/${hermes.id}/hosting`)).body.hosting.funding).toBe('credits');
  });

  it('changes model configuration without revoking or rotating the agent’s gateway key', async () => {
    const key = billing.keys.get(refOf(hermes))!.key;
    const r = await as('dev-ramnique').put(`/v1/agents/${hermes.id}/hosting/llm`, { provider: 'openrouter', apiKey: 'sk-or-owner-key-1234' });
    expect(r.status).toBe(200);
    expect(r.body.hosting).toMatchObject({ funding: 'own', billed: true, llm: { provider: 'openrouter' } });
    expect(billing.keys.get(refOf(hermes))).toMatchObject({ key, revoked: false });
    expect(envOf(hermes).get('OPENROUTER_API_KEY')?.value).toBe('sk-or-owner-key-1234');
    expect(envOf(hermes).get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key, isSecret: true });
    expect(envOf(hermes).get('ROWBOAT_COMPOSIO_MCP_URL')?.value).toBe(billing.composioMcpUrl);
  });

  it('refuses a second agent on the free plan, with where to upgrade, and creates nothing on the platform', async () => {
    const first = await create({ displayName: 'Helper', kind: 'hermes' }, 'dev-harsh');
    expect(first.status).toBe(200);
    const before = fake.created.size;
    const second = await create({ displayName: 'Another', kind: 'hermes' }, 'dev-harsh');
    expect(second).toMatchObject({ status: 400, body: { message: expect.stringContaining(`Your Rowboat plan includes 1 agent Rowboat runs. Upgrade at ${UPGRADE}`) } });
    expect(fake.created.size).toBe(before);
    expect(billing.registered.get(HARSH)?.size).toBe(1);
  });

  let codex: Member;
  it('creates a Codex its owner funds: no platform credit from the start, and a sentence until they sign in', async () => {
    const r = await create({ displayName: 'Coder', kind: 'codex' });
    expect(r.status).toBe(200);
    codex = r.body.agent;
    expect(r.body.hosting).toMatchObject({ funding: 'own', billed: true });
    expect(r.body.hosting.llm).toBeUndefined();
    await ready(codex.id);
    expect(envOf(codex).get('OPENAI_API_KEY')?.value).toBe(PROXY_TOKEN_DUD);
    const key = billing.keys.get(refOf(codex))!;
    expect(key).toMatchObject({ customer: RAMNIQUE, revoked: false });
    expect(envOf(codex).get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key.key, isSecret: true });
    expect(envOf(codex).get('ROWBOAT_COMPOSIO_MCP_URL')?.value).toBe(billing.composioMcpUrl);

    await harbor.service.addMembers({ memberId: 'ramnique' }, spaceId, { memberIds: [codex.id], actingMode: 'direct' });
    fake.nextTurn = codexTurn('', { exitCode: 1, stderr: 'rowboat-sign-in: none\nError: unauthorized\n' });
    const { invocations } = await post(`${mention(codex)} fix it`);
    const done = await ended(invocations[0]!.id);
    expect(done).toMatchObject({ state: 'failed', error: NEEDS_OWN_LLM_MESSAGE });
  });

  it('gives Claude Code Composio access while retaining its Anthropic model credential', async () => {
    const r = await create({ displayName: 'Writer', kind: 'claude-code', anthropicApiKey: 'sk-ant-owner-1234' });
    expect(r.status).toBe(200);
    const claude = r.body.agent as Member;
    await ready(claude.id);
    const key = billing.keys.get(refOf(claude))!;
    expect(key).toMatchObject({ customer: RAMNIQUE, revoked: false });
    expect(envOf(claude).get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key.key, isSecret: true });
    expect(envOf(claude).get('ROWBOAT_COMPOSIO_MCP_URL')?.value).toBe(billing.composioMcpUrl);
    expect(envOf(claude).get('ANTHROPIC_API_KEY')?.value).toBe('sk-ant-owner-1234');
    expect(envOf(claude).has('OPENROUTER_API_KEY')).toBe(false);
  });

  it('reads the machine size from the platform: its range, its rate, and the free plan kept to the smallest (2026-11-04)', async () => {
    const free = (await as('dev-harsh').get('/v1/agents')).body.agents.find((l: AgentListing) => l.agent.displayName === 'Helper').agent as Member;
    await until(async () => (((await as('dev-harsh').get('/v1/agents')).body.agents as AgentListing[]).find((l) => l.agent.id === free.id)?.hosting?.status === 'ready' ? true : undefined), 'Helper to be ready');
    const r = await as('dev-harsh').get(`/v1/agents/${free.id}/hosting/size`);
    expect(r.status).toBe(200);
    // 512 MB to 8 GB, in Maritime's 2 GB blocks, each block at the agent box's list rate for a 730-hour month.
    expect(r.body.size).toMatchObject({ memMb: 2048, diskGb: 5, vcpus: 1, maxDiskGb: 100, resizable: false, upgradeUrl: UPGRADE });
    expect(r.body.size.memOptions).toEqual([
      { memMb: 2048, centsPerMonth: 100 },
      { memMb: 4096, centsPerMonth: 200 },
      { memMb: 6144, centsPerMonth: 300 },
      { memMb: 8192, centsPerMonth: 400 },
    ]);
    const refused = await as('dev-harsh').put(`/v1/agents/${free.id}/hosting/size`, { memMb: 4096, diskGb: 5 });
    expect(refused).toMatchObject({ status: 400, body: { message: expect.stringMatching(/free plan/) } });
    expect(fake.resizes).toHaveLength(0);

    // A new limit and a new rate from Maritime change the options with no change here.
    fake.limits = { ...fake.limits, maxMemMb: 4096 };
    fake.agentBoxCentsPerHour = 0.2;
    const after = await as('dev-harsh').get(`/v1/agents/${free.id}/hosting/size`);
    expect(after.body.size.memOptions).toEqual([{ memMb: 2048, centsPerMonth: 146 }, { memMb: 4096, centsPerMonth: 292 }]);
    fake.limits = { ...fake.limits, maxMemMb: 8192 };
    fake.agentBoxCentsPerHour = 0.136986301369863;
  });

  it('resizes a paid owner’s agent within the platform’s range, and restarts it to apply', async () => {
    billing.plans.set(RAMNIQUE, 'pro_1');
    const powerBefore = fake.power.filter((p) => p.agentId === codex.agentInstance && p.action === 'restart').length;
    const r = await as('dev-ramnique').put(`/v1/agents/${codex.id}/hosting/size`, { memMb: 4096, diskGb: 20 });
    expect(r.status).toBe(200);
    expect(r.body.size).toMatchObject({ memMb: 4096, diskGb: 20, resizable: true });
    expect(fake.resizes.at(-1)).toEqual({ agentId: codex.agentInstance, body: { mem_mb: 4096, disk_gb: 20 } });
    expect(fake.power.filter((p) => p.agentId === codex.agentInstance && p.action === 'restart').length).toBe(powerBefore + 1);
    expect(await as('dev-ramnique').put(`/v1/agents/${codex.id}/hosting/size`, { memMb: 3000, diskGb: 20 })).toMatchObject({ status: 400, body: { message: expect.stringMatching(/memory must be one of/) } });
    expect(await as('dev-ramnique').put(`/v1/agents/${codex.id}/hosting/size`, { memMb: 4096, diskGb: 500 })).toMatchObject({ status: 400, body: { message: expect.stringMatching(/at most 100 GB/) } });
    // Someone who neither owns it nor administers the org may read nothing of it.
    expect((await as('dev-harsh').put(`/v1/agents/${codex.id}/hosting/size`, { memMb: 2048, diskGb: 20 })).status).toBe(403);
  });

  it('on delete, revokes the gateway key, reports the last cost, leaves the platform and the plan', async () => {
    const ref = refOf(hermes);
    expect(billing.keys.get(ref)!.revoked).toBe(false);
    const reads = fake.usageReads.length;
    expect((await as('dev-ramnique').delete(`/v1/agents/${hermes.id}/hosting`)).status).toBe(200);
    await until(async () => ((await listing(hermes.id))?.hosting?.status === 'deleted' ? true : undefined), 'deleted');
    expect(billing.keys.get(ref)!.revoked).toBe(true);
    expect(billing.unregistered).toContain(ref);
    expect(billing.registered.get(RAMNIQUE)?.has(ref)).toBe(false);
    expect(fake.endUsers.has(ref)).toBe(false);
    expect(fake.usageReads.slice(reads).some((r) => r.externalUserId === ref)).toBe(true);
  });
});

describe('upgrading existing managed agents to Composio', () => {
  it.each([
    { kind: 'hermes', own: false },
    { kind: 'hermes', own: true },
    { kind: 'codex', own: true },
    { kind: 'claude-code', own: true },
  ])('upgrades $kind (own model: $own) once and retains the key on a later Harbor restart', async ({ kind, own }) => {
    const store = await freshStore();
    const billing = new FakeBilling();
    const start = () => startHarbor({
      store: store.store, orgName: 'Upgrade', seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }],
      blobs: new MemoryBlobStore(),
      hosting: { provider: maritimeProvisioner({ apiKey: GOOD_KEY, base: fake.url }), tickMs: 25, billing },
    });
    let harbor = await start();
    try {
      await store.store.putIdentity(ISSUER, RAMNIQUE, 'ramnique');
      const created = await restClient(harbor, 'dev-ramnique').post('/v1/agents/managed', {
        displayName: 'Existing', kind, ...(kind === 'claude-code' ? { anthropicApiKey: 'sk-ant-existing-1234' } : {}),
      });
      expect(created.status).toBe(200);
      const agent = created.body.agent as Member;
      await until(async () => (await store.store.getAgentHosting(agent.id))?.status === 'ready', 'initial setup');
      if (kind === 'hermes' && own) {
        expect((await restClient(harbor, 'dev-ramnique').put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openrouter', apiKey: 'sk-or-existing-1234' })).status).toBe(200);
      } else if (kind === 'codex') {
        fake.signIns.add(agent.agentInstance!);
        expect((await restClient(harbor, 'dev-ramnique').post(`/v1/agents/${agent.id}/hosting/sign-in`, {})).body.signedIn).toBe(true);
      }
      await harbor.close();
      const env = fake.env.get(agent.agentInstance!)!;
      const ref = [...fake.endUsers].find(([, user]) => user.agentId === agent.agentInstance)![0];
      const oldKey = billing.keys.get(ref)!.key;
      // Before MCP shipped, only the credit-funded Hermes had an rbg_ key,
      // and it existed solely in OPENROUTER_API_KEY, which Maritime redacts.
      env.delete('ROWBOAT_GATEWAY_KEY');
      env.delete('ROWBOAT_COMPOSIO_MCP_URL');
      if (kind !== 'hermes') billing.keys.delete(ref);
      if (kind === 'hermes' && !own) env.set('ROWBOAT_LLM_MODEL', { value: 'owner-preferred-model', isSecret: false });
      const modelKeyVar = kind === 'claude-code' ? 'ANTHROPIC_API_KEY' : kind === 'codex' ? 'OPENAI_API_KEY' : 'OPENROUTER_API_KEY';
      const modelKey = env.get(modelKeyVar)?.value;
      harbor = await start();
      await until(async () => env.has('ROWBOAT_GATEWAY_KEY'), 'Composio upgrade');
      const key = billing.keys.get(ref)!;
      expect(key).toMatchObject({ customer: RAMNIQUE, revoked: false });
      expect(key.key).not.toBe(oldKey);
      expect(env.get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: key.key, isSecret: true });
      expect(env.get('ROWBOAT_COMPOSIO_MCP_URL')).toEqual({ value: billing.composioMcpUrl, isSecret: false });
      expect(env.get(modelKeyVar)?.value).toBe(kind === 'hermes' && !own ? key.key : modelKey);
      expect((await store.store.getAgentHosting(agent.id))?.funding).toBe(own ? 'own' : 'credits');
      if (kind === 'hermes' && !own) expect(env.get('ROWBOAT_LLM_MODEL')?.value).toBe('owner-preferred-model');
      if (kind === 'codex') expect(fake.signIns.has(agent.agentInstance!)).toBe(true);
      await harbor.close();
      // Repair a stale public endpoint without changing the installed secret.
      env.set('ROWBOAT_COMPOSIO_MCP_URL', { value: 'https://old.example/mcp', isSecret: false });
      harbor = await start();
      await until(async () => env.get('ROWBOAT_COMPOSIO_MCP_URL')?.value === billing.composioMcpUrl, 'endpoint refresh');
      expect(billing.keys.get(ref)!.key).toBe(key.key);
      expect(env.get('ROWBOAT_GATEWAY_KEY')?.value).toBe(key.key);
      expect(env.get(modelKeyVar)?.value).toBe(kind === 'hermes' && !own ? key.key : modelKey);
    } finally {
      await harbor.close();
      await store.db.close();
    }
  });
});

describe('agents created before the deployment enabled billing', () => {
  it.each([
    { kind: 'hermes', own: false },
    { kind: 'hermes', own: true },
    { kind: 'codex', own: true },
    { kind: 'claude-code', own: true },
  ])('adds Composio to legacy $kind (own model: $own) without changing its funding or charging historical hosting', async ({ kind, own }) => {
    const store = await freshStore();
    const billing = new FakeBilling();
    const start = (billed: boolean) => startHarbor({
      store: store.store, orgName: 'Legacy', seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }],
      blobs: new MemoryBlobStore(),
      hosting: { provider: maritimeProvisioner({ apiKey: GOOD_KEY, base: fake.url }), tickMs: 25, ...(billed ? { billing, settleEveryMs: 25 } : {}) },
    });
    let harbor = await start(false);
    try {
      await store.store.putIdentity(ISSUER, RAMNIQUE, 'ramnique');
      const created = await restClient(harbor, 'dev-ramnique').post('/v1/agents/managed', {
        displayName: 'Legacy', kind, ...(kind === 'claude-code' ? { anthropicApiKey: 'sk-ant-legacy-owner' } : {}),
      });
      expect(created.status).toBe(200);
      const agent = created.body.agent as Member;
      await until(async () => (await store.store.getAgentHosting(agent.id))?.status === 'ready', 'legacy setup');
      if (kind === 'hermes' && own) {
        expect((await restClient(harbor, 'dev-ramnique').put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openrouter', apiKey: 'sk-or-legacy-owner' })).status).toBe(200);
      } else if (kind === 'codex') {
        fake.signIns.add(agent.agentInstance!);
        expect((await restClient(harbor, 'dev-ramnique').post(`/v1/agents/${agent.id}/hosting/sign-in`, {})).body.signedIn).toBe(true);
      }
      await harbor.close();
      const row = (await store.store.getAgentHosting(agent.id))!;
      expect(row.billingCustomer).toBeUndefined();
      const env = fake.env.get(agent.agentInstance!)!;
      const originalEnv = new Map(env);
      expect(env.has('ROWBOAT_GATEWAY_KEY')).toBe(false);
      const ref = row.externalUserId;
      // A pre-billing VM may already have accrued a month's platform usage.
      // Installing tool credentials must not enroll or settle that machine.
      fake.usage.set(ref, { hosting: 1200, llm: 300 });
      harbor = await start(true);
      await until(async () => env.has('ROWBOAT_GATEWAY_KEY'), 'pre-billing Composio upgrade');
      expect(billing.keys.get(ref)).toMatchObject({ customer: RAMNIQUE, revoked: false });
      expect(env.get('ROWBOAT_GATEWAY_KEY')).toEqual({ value: billing.keys.get(ref)!.key, isSecret: true });
      expect(env.get('ROWBOAT_COMPOSIO_MCP_URL')).toEqual({ value: billing.composioMcpUrl, isSecret: false });
      for (const [name, value] of originalEnv) expect(env.get(name)).toEqual(value);
      expect(await store.store.getAgentHosting(agent.id)).toEqual(row);
      if (kind === 'codex') expect(fake.signIns.has(agent.agentInstance!)).toBe(true);
      const page = await restClient(harbor, 'dev-ramnique').get(`/v1/agents/${agent.id}/hosting`);
      expect(page.body.hosting.billed).toBeUndefined();
      expect(page.body.env.find((v: { key: string }) => v.key === 'ROWBOAT_GATEWAY_KEY')).toEqual({ key: 'ROWBOAT_GATEWAY_KEY', secret: true });
      expect(billing.registered.size).toBe(0);
      expect(billing.reports).toEqual([]);
      const key = billing.keys.get(ref)!.key;
      await harbor.close();
      const before = fake.received.length;
      harbor = await start(true);
      await until(async () => fake.received.slice(before).some(r => r.path === `/api/agents/${agent.agentInstance}/env`), 'legacy metadata check after restart');
      expect(billing.keys.get(ref)!.key).toBe(key);
      expect((await restClient(harbor, 'dev-ramnique').delete(`/v1/agents/${agent.id}/hosting`)).status).toBe(200);
      expect(billing.keys.get(ref)!.revoked).toBe(true);
      await until(async () => (await store.store.getAgentHosting(agent.id))?.status === 'deleted', 'legacy deletion');
      expect(billing.reports).toEqual([]);
      expect(billing.unregistered).toEqual([]);
    } finally {
      await harbor.close();
      await store.db.close();
    }
  });

  it('waits for the legacy owner’s matching identity instead of using another member’s account', async () => {
    const store = await freshStore();
    const billing = new FakeBilling();
    const start = (billed: boolean) => startHarbor({
      store: store.store, orgName: 'Identity', seedMembers: [{ id: 'owner', displayName: 'Owner' }, { id: 'other', displayName: 'Other' }],
      blobs: new MemoryBlobStore(),
      hosting: { provider: maritimeProvisioner({ apiKey: GOOD_KEY, base: fake.url }), tickMs: 25, ...(billed ? { billing } : {}) },
    });
    let harbor = await start(false);
    try {
      await store.store.putIdentity('https://other-issuer.test', RAMNIQUE, 'owner');
      await store.store.putIdentity(ISSUER, HARSH, 'other');
      const created = await restClient(harbor, 'dev-owner').post('/v1/agents/managed', { displayName: 'Unlinked', kind: 'hermes' });
      expect(created.status).toBe(200);
      const agent = created.body.agent as Member;
      await until(async () => (await store.store.getAgentHosting(agent.id))?.status === 'ready', 'unlinked legacy setup');
      await harbor.close();
      const ref = (await store.store.getAgentHosting(agent.id))!.externalUserId;
      const accountFor = vi.spyOn(billing, 'accountFor');
      harbor = await start(true);
      await until(async () => accountFor.mock.calls.length > 0, 'unlinked owner check');
      expect(billing.keys.size).toBe(0);
      const usageBefore = fake.usageReads.length;
      const env = fake.env.get(agent.agentInstance!)!;
      expect(env.has('ROWBOAT_GATEWAY_KEY')).toBe(false);
      await store.store.putIdentity(ISSUER, RAMNIQUE, 'owner');
      await until(async () => env.has('ROWBOAT_GATEWAY_KEY'), 'newly linked owner upgrade');
      expect(billing.keys.get(ref)).toMatchObject({ customer: RAMNIQUE, revoked: false });
      expect(billing.keys.size).toBe(1);
      expect(billing.registered.size).toBe(0);
      expect(fake.usageReads.slice(usageBefore).some(r => r.externalUserId === ref)).toBe(false);
    } finally {
      await harbor.close();
      await store.db.close();
    }
  });
});

describe('the HTTP billing client', () => {
  let server: Server;
  let base = '';
  const seen: Array<{ method: string; url: string; auth: string | undefined; body: unknown }> = [];
  let answer: (url: string) => { status: number; body: unknown } = () => ({ status: 200, body: {} });

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        seen.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: text ? JSON.parse(text) : undefined });
        const a = answer(req.url ?? '');
        res.writeHead(a.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(a.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('speaks the backend’s internal routes on the operator’s key', async () => {
    const client = httpBilling({ url: `${base}/`, key: 'internal-key', issuer: ISSUER });
    expect(client.gatewayUrl).toBe(`${base}/v1/llm`);
    expect(client.composioMcpUrl).toBe(`${base}/v1/composio/mcp`);

    answer = () => ({ status: 200, body: { registered: true, count: 1, limit: 1 } });
    expect(await client.registerAgent(RAMNIQUE, { ref: 'rowboat-x', kind: 'hermes', name: 'Scout' })).toEqual({ ok: true });
    expect(seen.at(-1)).toEqual({ method: 'POST', url: `/internal/billing/customers/${RAMNIQUE}/managed-agents`, auth: 'Bearer internal-key', body: { ref: 'rowboat-x', kind: 'hermes', name: 'Scout' } });

    answer = () => ({ status: 403, body: { error: 'Managed agent limit reached', limit: 1 } });
    expect(await client.registerAgent(RAMNIQUE, { ref: 'rowboat-y', kind: 'hermes', name: 'Two' })).toEqual({ ok: false, limit: 1 });

    answer = () => ({ status: 200, body: { id: 'k1', key: 'rbg_secret', hint: 'cret' } });
    expect(await client.mintGatewayKey(RAMNIQUE, { ref: 'rowboat-x', name: 'Scout' })).toEqual({ key: 'rbg_secret', hint: 'cret' });
    expect(seen.at(-1)!.url).toBe(`/internal/billing/customers/${RAMNIQUE}/gateway-keys`);

    answer = () => ({ status: 200, body: { success: false, error: 'Not enough credits' } });
    expect(await client.authorize(RAMNIQUE)).toEqual({ ok: false, error: 'Not enough credits' });
    expect(seen.at(-1)).toMatchObject({ url: `/internal/billing/customers/${RAMNIQUE}/authorize`, body: { type: 'use_credits' } });

    answer = () => ({ status: 200, body: { debitedCredits: 0, settledCredits: 0 } });
    await client.reportHosting(RAMNIQUE, { ref: 'rowboat-x', periodStart: '2026-11-01T00:00:00.000Z', totalCents: 1.5 });
    expect(seen.at(-1)).toMatchObject({ url: `/internal/billing/customers/${RAMNIQUE}/hosting-usage`, body: { ref: 'rowboat-x', periodStart: '2026-11-01T00:00:00.000Z', totalCents: 1.5 } });
    await client.revokeGatewayKey(RAMNIQUE, 'rowboat-x');
    expect(seen.at(-1)!.url).toBe(`/internal/billing/customers/${RAMNIQUE}/gateway-keys/revoke`);
    await client.unregisterAgent(RAMNIQUE, 'rowboat-x');
    expect(seen.at(-1)!.url).toBe(`/internal/billing/customers/${RAMNIQUE}/managed-agents/unregister`);

    answer = () => ({ status: 500, body: { error: 'boom' } });
    await expect(client.revokeGatewayKey(RAMNIQUE, 'rowboat-x')).rejects.toThrow('boom');

    answer = (url) => (url === '/v1/config' ? { status: 200, body: { appUrl: 'https://app.rowboat.test/' } } : { status: 404, body: {} });
    expect(await client.upgradeUrl()).toBe('https://app.rowboat.test?intent=upgrade');
  });

  it('finds the Rowboat account among a member’s identities: a uuid subject at the issuer', () => {
    const client = httpBilling({ url: base, key: 'k', issuer: ISSUER });
    expect(client.accountFor([{ iss: 'https://other', sub: RAMNIQUE }, { iss: ISSUER, sub: 'not-a-uuid' }])).toBeUndefined();
    expect(client.accountFor([{ iss: ISSUER, sub: RAMNIQUE }])).toBe(RAMNIQUE);
    expect(httpBilling({ url: base, key: 'k' }).accountFor([{ iss: 'https://any', sub: HARSH }])).toBe(HARSH);
  });
});
