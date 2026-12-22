import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routes, type AgentHosting, type AgentListing, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { maritimePlatform } from '../src/connectors/maritime/index.js';
import { HERMES_IMAGE, hermesImageSignsIn, maritimeProvisioner } from '../src/connectors/maritime/provisioning.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { AGENT_ID, codexTurn, FakeMaritime, GOOD_KEY, hermesTurn } from './fake-maritime.js';
import { freshStore, restClient } from './helpers.js';

// Managed Maritime agents (spec §8 Maritime, 2026-10-26), end to end: a real
// Harbor with the deployment's own Maritime key, creating agents on the
// stand-in Maritime through its end-user routes, following them to ready
// with the hosting worker, running a turn on one, and deleting it.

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

class Org {
  harbor!: RunningHarbor;
  spaceId = '';
  constructor(
    private readonly store: Awaited<ReturnType<typeof freshStore>>,
    private readonly hosting: boolean = true,
    /** How long a trial lasts on this Harbor; the default is thirty days. */
    private readonly trialMs?: number,
  ) {}

  async start(): Promise<this> {
    this.harbor = await startHarbor({
      store: this.store.store,
      orgName: 'Rowboat Labs',
      seedMembers: [
        { id: 'ramnique', displayName: 'Ramnique' },
        { id: 'harsh', displayName: 'Harsh' },
      ],
      seedSpaces: [{ name: 'Team', creator: 'ramnique' }],
      blobs: new MemoryBlobStore(),
      ...(this.hosting ? { hosting: { provider: maritimeProvisioner({ apiKey: GOOD_KEY, base: fake.url, llmCapCents: 500 }), tickMs: 50, ...(this.trialMs !== undefined ? { trialMs: this.trialMs } : {}) } } : {}),
    });
    return this;
  }
  as(token: string) {
    return restClient(this.harbor, token);
  }
  async space(): Promise<string> {
    this.spaceId = (await this.as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
    await this.as('dev-ramnique').post(`/v1/spaces/${this.spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
    return this.spaceId;
  }
  async listing(agentId: string, token = 'dev-ramnique'): Promise<AgentListing | undefined> {
    return ((await this.as(token).get('/v1/agents')).body.agents as AgentListing[]).find((l) => l.agent.id === agentId);
  }
  async hostingStatus(agentId: string, status: string): Promise<AgentListing> {
    return until(async () => {
      const l = await this.listing(agentId);
      return l?.hosting?.status === status ? l : undefined;
    }, `hosting of ${agentId} to be ${status}`);
  }
  async post(body: string, extra: Record<string, unknown> = {}, token = 'dev-harsh') {
    const r = await this.as(token).post(`/v1/spaces/${this.spaceId}/messages`, { body, actingMode: 'direct', ...extra });
    expect(r.status).toBe(200);
    return routes.postMessage.response.parse(r.body);
  }
  async ended(id: string): Promise<Invocation> {
    return until(async () => {
      const i = ((await this.as('dev-ramnique').get(`/v1/spaces/${this.spaceId}/invocations`)).body.invocations as Invocation[]).find((x) => x.id === id);
      return i && ['done', 'failed', 'cancelled'].includes(i.state) ? i : undefined;
    }, `invocation ${id} to end`);
  }
  async thread(rootId: string): Promise<Message[]> {
    return (await this.as('dev-harsh').get(`/v1/spaces/${this.spaceId}/threads/${rootId}`)).body.messages;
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

describe('managed Maritime agents', () => {
  let org: Org;

  beforeAll(async () => {
    org = await new Org(await freshStore()).start();
    await org.space();
  });
  afterAll(async () => {
    await org.harbor.close();
  });

  it('offers the three kinds Rowboat creates', async () => {
    expect((await org.as('dev-harsh').get('/v1/agents/managed')).body).toEqual({ kinds: ['hermes', 'claude-code', 'codex'] });
  });

  it('refuses a kind Rowboat does not create, and Claude Code without an Anthropic key', async () => {
    const kind = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Nope', kind: 'openclaw' });
    expect(kind).toMatchObject({ status: 400, body: { message: expect.stringMatching(/not a kind of agent Rowboat can create/) } });
    const claude = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Claude', kind: 'claude-code' });
    expect(claude).toMatchObject({ status: 400, body: { message: expect.stringMatching(/Anthropic API key/) } });
  });

  it('creates a Hermes agent on Rowboat’s account: an end user with a cap, Rowboat’s own image as a custom container, the member with the platform id, and the first key', async () => {
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Scout', kind: 'hermes' });
    expect(r.status).toBe(200);
    const { agent, key, hosting } = r.body as { agent: Member; key: { secret: string }; hosting: { status: string; externalId: string } };
    expect(agent).toMatchObject({ kind: 'agent', ownerId: 'ramnique', agentKind: 'hermes', agentConnection: 'plugin' });
    expect(agent.agentInstance).toMatch(/^agt-m\d+$/);
    expect(key.secret).toMatch(/^rbk_/);
    expect(hosting).toMatchObject({ status: 'deploying', externalId: agent.agentInstance });

    const creation = fake.lastCreation()!;
    expect(creation).toMatchObject({ framework: 'custom', imageName: HERMES_IMAGE, useMaritimeLlm: true, hasWebUi: false });
    expect(HERMES_IMAGE).toMatch(/^ghcr\.io\/rowboatlabs\/hermes-maritime:\d/);
    expect(creation.name).toMatch(/^scout-[a-z0-9]{8}$/);
    const vars = (creation.initialEnvVars ?? []) as Array<{ key: string; value: string; isSecret: boolean }>;
    expect(vars.find((v) => v.key === 'PATH')).toBeUndefined();
    const created = fake.created.get(agent.agentInstance!)!;
    const endUser = fake.endUsers.get(created.endUser)!;
    expect(created.endUser).toMatch(/^rowboat-[0-9a-z]{26}$/);
    expect(endUser.body).toMatchObject({ displayName: 'Scout', tags: ['rowboat'] });
    expect(endUser.policy).toEqual({ llm_spend_cap_cents_per_month: 500 });

    const listed = await org.listing(agent.id);
    expect(listed?.hosting).toMatchObject({ status: 'deploying', createdBy: 'ramnique' });
    expect(listed?.credential?.hint).toBeDefined(); // the deployment's key, sealed for this agent
  });

  it('creates a personal agent when asked, as Add does; a channel one otherwise', async () => {
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Ramnique’s Hermes', kind: 'hermes', personal: true });
    expect(r.status).toBe(200);
    expect(r.body.agent).toMatchObject({ ownerId: 'ramnique', personal: true });
    expect(await org.harbor.store.getMember(r.body.agent.id)).toMatchObject({ personal: true });
  });

  it('follows the deploy to ready and then runs a turn on it', async () => {
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Scout Two', kind: 'hermes' });
    const agent = r.body.agent as Member;
    const ready = await org.hostingStatus(agent.id, 'ready');
    expect(ready.hosting?.error).toBeUndefined();
    expect(fake.received.some((x) => x.method === 'POST' && x.path === `/api/agents/${agent.agentInstance}/exec` && /rowboat-ready/.test(String((x.body?.command as string[])?.[2])))).toBe(false);

    await org.as('dev-ramnique').post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    fake.nextTurn = hermesTurn('Hello from a managed VM.');
    using configure = vi.spyOn(org.harbor.service, 'ensureHermesConnection');
    const { message, invocations } = await org.post(`${mention(agent)} say hello`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(configure).not.toHaveBeenCalledWith(agent.id);
    expect((await org.thread(message.id)).filter((m) => m.author.memberId === agent.id)).toEqual([]);
    expect(fake.submits().some(x => x.script.includes('hermes chat --query-file'))).toBe(false);
  });

  it('waits for the authenticated adapter, then wakes it to deliver a queued mention after disconnect', async () => {
    fake.simulateAdapters = false;
    try {
      const me = org.as('dev-ramnique');
      const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Gateway', kind: 'hermes' })).body as { agent: Member };
      const vm = agent.agentInstance!;
      await until(async () => fake.env.get(vm)?.has('ROWBOAT_AGENT_KEY'), 'managed credentials');
      expect((await org.listing(agent.id))?.hosting?.status).toBe('checking');
      fake.simulateAdapters = true;
      await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'reload' });
      await org.hostingStatus(agent.id, 'ready');
      await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
      await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'sleep' });
      await until(async () => !org.harbor.service.agentConnected(agent.id), 'adapter disconnect');
      const { invocations } = await org.post(`${mention(agent)} check in`);
      expect((await org.ended(invocations[0]!.id)).state).toBe('done');
      expect(fake.submits().some(run => run.script.includes('hermes chat --query-file'))).toBe(false);
    } finally {
      fake.simulateAdapters = true;
    }
  });

  it('creates Codex from Maritime’s template, and Claude Code with the person’s Anthropic key in its environment', async () => {
    const codex = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Coder', kind: 'codex', env: [{ key: 'GH_TOKEN', value: 'ghp_x' }] });
    expect(codex.status).toBe(200);
    expect(fake.lastCreation()).toMatchObject({ templateId: 'codex', initialEnvVars: [{ key: 'GH_TOKEN', value: 'ghp_x', isSecret: true }] });

    const claude = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Claude', kind: 'claude-code', anthropicApiKey: 'sk-ant-test' });
    expect(claude.status).toBe(200);
    const creation = fake.lastCreation()!;
    expect(creation).toMatchObject({ templateId: 'claude_code' });
    expect(creation.initialEnvVars).toEqual([
      { key: 'ANTHROPIC_API_KEY', value: 'sk-ant-test', isSecret: true },
      { key: 'IS_SANDBOX', value: '1', isSecret: false },
    ]);
  });

  it('answers with Maritime’s own sentence when it refuses, creating no member', async () => {
    fake.refuse = { status: 402, body: { detail: 'You are on the free plan, which includes 3 agents (you have 3). Upgrade to a paid plan to create more.' }, paths: /\/agents$/ };
    const before = ((await org.as('dev-ramnique').get('/v1/agents')).body.agents as AgentListing[]).length;
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Over', kind: 'hermes' });
    fake.refuse = undefined;
    expect(r).toMatchObject({ status: 400, body: { message: expect.stringMatching(/^Maritime: You are on the free plan/) } });
    expect(((await org.as('dev-ramnique').get('/v1/agents')).body.agents as AgentListing[]).length).toBe(before);
  });

  // The management area (2026-10-27): the owner or an admin manages the VM through Harbor, on the deployment's key.
  it('manages the VM: the page’s read, the environment with secrets withheld, power, and only the owner or an admin', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Ops', kind: 'hermes', env: [{ key: 'REPO', value: 'rowboat', secret: false }] })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');

    const page = await me.get(`/v1/agents/${agent.id}/hosting`);
    expect(page.status).toBe(200);
    expect(page.body.hosting.status).toBe('ready');
    // The readiness check ran a command, which woke the VM: the page shows the platform's word as it is.
    expect(page.body.machine).toEqual({ status: 'active' });
    expect(page.body.env).toEqual(expect.arrayContaining([
      { key: 'REPO', secret: false, value: 'rowboat' },
      { key: 'ROWBOAT_AGENT_KEY', secret: true },
    ]));

    // A secret is kept by the platform and never read back; a plain value is; a second put replaces.
    expect((await me.put(`/v1/agents/${agent.id}/hosting/env/GH_TOKEN`, { value: 'ghp_x', secret: true })).body.env).toContainEqual({ key: 'GH_TOKEN', secret: true });
    expect((await me.put(`/v1/agents/${agent.id}/hosting/env/REPO`, { value: 'spaces' })).body.env).toContainEqual({ key: 'REPO', secret: false, value: 'spaces' });
    expect((await me.put(`/v1/agents/${agent.id}/hosting/env/bad-key`, { value: 'x' })).status).toBe(400);
    const afterDelete = await me.delete(`/v1/agents/${agent.id}/hosting/env/REPO`);
    expect(afterDelete.body.env.map((v: { key: string }) => v.key)).toEqual([...page.body.env.filter((v: { key: string }) => v.key !== 'REPO').map((v: { key: string }) => v.key), 'GH_TOKEN']);

    // Power: the platform's word for the machine comes back each time.
    expect((await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'sleep' })).body.machine.status).toBe('sleeping');
    expect((await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'wake' })).body.machine.status).toBe('active');
    expect((await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'restart' })).body.machine.status).toBe('active');
    expect((await me.post(`/v1/agents/${agent.id}/hosting/power`, { action: 'reload' })).status).toBe(200);
    expect(fake.power.filter((p) => p.agentId === agent.agentInstance).map((p) => p.action).slice(-4)).toEqual(['sleep', 'start', 'restart', 'reload-env']);

    // Harsh is a member, not the owner: nothing of this is his.
    expect((await org.as('dev-harsh').get(`/v1/agents/${agent.id}/hosting`)).status).toBe(403);
    expect((await org.as('dev-harsh').post(`/v1/agents/${agent.id}/hosting/power`, { action: 'sleep' })).status).toBe(403);
    // An agent on the person's own Maritime account is not one Rowboat hosts.
    const own = (await me.post('/v1/agents', { displayName: 'Own', kind: 'hermes', connection: 'maritime', credential: GOOD_KEY, instance: AGENT_ID })).body.agent as Member;
    expect((await me.get(`/v1/agents/${own.id}/hosting`)).status).toBe(404);
  });

  it('runs a command on the VM, reads it until it ends, and cancels one', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Shell', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    const run = await me.post(`/v1/agents/${agent.id}/hosting/commands`, { command: 'echo hello' });
    expect(run.status).toBe(200);
    expect(run.body.execution.status).toBe('running');
    const done = await me.get(`/v1/agents/${agent.id}/hosting/commands/${run.body.execution.id}`);
    expect(done.body.execution).toMatchObject({ id: run.body.execution.id, status: 'completed', exitCode: 0, stdout: 'hello\n' });
    expect(fake.submits().at(-1)!.script).toBe('echo hello');
    const cancelled = await me.delete(`/v1/agents/${agent.id}/hosting/commands/${run.body.execution.id}`);
    expect(cancelled.body.execution.status).toBe('cancelled');
    expect((await me.get(`/v1/agents/${agent.id}/hosting/commands/nope`)).status).toBe(404);
  });

  it('opens a console into the VM: the platform’s terminal socket and a console-scoped end-user token, for the owner only', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Console', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    const opened = await me.post(`/v1/agents/${agent.id}/hosting/console`);
    expect(opened.status).toBe(200);
    // Minted for this agent's own end user, with the console scope and the fifteen-minute life.
    const externalUserId = fake.received.filter((r) => r.method === 'POST' && r.path.endsWith('/agents')).at(-1)!.path.split('/')[4]!;
    const minted = fake.received.filter((r) => r.method === 'POST' && r.path.endsWith('/tokens'));
    expect(minted).toHaveLength(1);
    expect(minted[0]!.path).toBe(`/api/v1/end-users/${externalUserId}/tokens`);
    const agentId = (minted[0]!.body as { agentId: string }).agentId;
    expect(agentId).toMatch(/^agt-m\d+$/);
    expect(minted[0]!.body).toEqual({ agentId, scopes: ['console'], ttlSeconds: 900 });
    expect(opened.body.console).toEqual({ url: `${fake.url.replace(/^http/, 'ws')}/api/agents/${agentId}/terminal`, token: expect.stringMatching(/^eu_/), expiresAt: expect.any(String) });
    // Each opening is a new token.
    const again = await me.post(`/v1/agents/${agent.id}/hosting/console`);
    expect(again.body.console.token).not.toBe(opened.body.console.token);
    // Harsh is a member, not the owner: no console for him.
    expect((await org.as('dev-harsh').post(`/v1/agents/${agent.id}/hosting/console`)).status).toBe(403);
  });

  it('reads the VM’s logs, newest first, paged by the platform’s cursor', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Logger', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    const first = await me.get(`/v1/agents/${agent.id}/hosting/logs?limit=2`);
    expect(first.body.logs.map((l: { id: string }) => l.id)).toEqual(['log-5', 'log-4']);
    expect(first.body.logs[0]).toMatchObject({ level: 'warning', message: 'line 5', source: 'agent' });
    expect(first.body.nextBefore).toBe('log-4');
    const next = await me.get(`/v1/agents/${agent.id}/hosting/logs?limit=2&before=log-4`);
    expect(next.body.logs.map((l: { id: string }) => l.id)).toEqual(['log-3', 'log-2']);
  });

  it('browses the VM’s files: write, list, read, a new directory, move, delete', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Files', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    expect((await me.put(`/v1/agents/${agent.id}/hosting/files/content`, { path: '/data/notes/a.txt', content: 'hi' })).body).toEqual({ ok: true });
    expect((await me.get(`/v1/agents/${agent.id}/hosting/files?path=/data/notes`)).body).toEqual({ path: '/data/notes', entries: [{ name: 'a.txt', path: '/data/notes/a.txt', kind: 'file', size: 2 }] });
    expect((await me.get(`/v1/agents/${agent.id}/hosting/files/content?path=/data/notes/a.txt`)).body).toEqual({ path: '/data/notes/a.txt', content: 'hi', truncated: false });
    await me.post(`/v1/agents/${agent.id}/hosting/files/mkdir`, { path: '/data/notes/sub' });
    await me.post(`/v1/agents/${agent.id}/hosting/files/move`, { from: '/data/notes/a.txt', to: '/data/notes/b.txt' });
    const listed = (await me.get(`/v1/agents/${agent.id}/hosting/files?path=/data/notes`)).body.entries as Array<{ name: string; kind: string }>;
    expect(listed.map((e) => `${e.kind}:${e.name}`).sort()).toEqual(['dir:sub', 'file:b.txt']);
    expect((await me.delete(`/v1/agents/${agent.id}/hosting/files?path=/data/notes/b.txt`)).body).toEqual({ ok: true });
    expect((await me.get(`/v1/agents/${agent.id}/hosting/files/content?path=/data/notes/b.txt`)).status).toBe(404);
  });

  it('skills on a Hermes agent: the VM’s, the catalog’s matches, install and remove; a coding agent has none', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Skilled', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    expect((await me.get(`/v1/agents/${agent.id}/hosting/skills`)).body.skills).toEqual([{ name: 'rowboat-spaces', installed: true, version: '1.0.0', description: 'The rowboat-spaces skill' }]);
    expect((await me.get(`/v1/agents/${agent.id}/hosting/skills?q=git`)).body.skills).toEqual([{ name: 'github', installed: false, description: 'github from the catalog' }]);
    expect((await me.post(`/v1/agents/${agent.id}/hosting/skills`, { name: 'github' })).body.skills.map((s: { name: string }) => s.name)).toEqual(['rowboat-spaces', 'github']);
    expect((await me.delete(`/v1/agents/${agent.id}/hosting/skills/github`)).body.skills.map((s: { name: string }) => s.name)).toEqual(['rowboat-spaces']);
    const coder = (await me.post('/v1/agents/managed', { displayName: 'Coder Two', kind: 'codex' })).body.agent as Member;
    await org.hostingStatus(coder.id, 'ready');
    expect(await me.get(`/v1/agents/${coder.id}/hosting/skills`)).toMatchObject({ status: 400, body: { message: expect.stringMatching(/codex agents have none/) } });
  });

  it('triggers on a Hermes agent: a schedule with its prompt, switched off, deleted', async () => {
    const { agent } = (await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Timer', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const me = org.as('dev-ramnique');
    const config = { schedule: '0 9 * * 1-5', prompt: 'Summarize #main and post it there.' };
    const made = await me.post(`/v1/agents/${agent.id}/hosting/triggers`, { type: 'cron', config });
    expect(made.body.triggers).toEqual([{ id: expect.stringMatching(/^trg-/), type: 'cron', enabled: true, config }]);
    const id = made.body.triggers[0].id;
    expect((await me.put(`/v1/agents/${agent.id}/hosting/triggers/${id}`, { enabled: false })).body.triggers[0].enabled).toBe(false);
    expect((await me.delete(`/v1/agents/${agent.id}/hosting/triggers/${id}`)).body.triggers).toEqual([]);
  });

  // Trial credit, then the owner's key (2026-10-27).
  it('starts Hermes on Rowboat’s trial credit and Claude Code on its owner’s key, and shows the trial’s spend', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Trial', kind: 'hermes' })).body as { agent: Member };
    const ready = await org.hostingStatus(agent.id, 'ready');
    expect(ready.hosting?.funding).toBe('trial');
    const endsIn = Date.parse(ready.hosting!.trial!.endsAt) - Date.parse(ready.hosting!.createdAt);
    expect(endsIn).toBeGreaterThan(29 * 24 * 3600_000);
    expect(endsIn).toBeLessThan(31 * 24 * 3600_000);
    expect(ready.hosting?.llm).toBeUndefined();
    const page = await me.get(`/v1/agents/${agent.id}/hosting`);
    expect(page.body.spend).toEqual({ spentCents: 120, limitCents: 500, limitReached: false, periodEnd: '2026-11-01T00:00:00Z' });

    const claude = (await me.post('/v1/agents/managed', { displayName: 'Own', kind: 'claude-code', anthropicApiKey: 'sk-ant-api03-ownkey-abcd' })).body as { hosting: AgentHosting };
    expect(claude.hosting.funding).toBe('own');
    expect(claude.hosting.llm).toMatchObject({ provider: 'anthropic', keyHint: expect.stringMatching(/abcd$/), setBy: 'ramnique' });
    expect(claude.hosting.trial).toBeUndefined();
  });

  it('the owner’s key goes to the VM with what the runtime needs, the trial closes on the platform and in the record; the kind decides the providers', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Keyed', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    expect((await me.put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openai', apiKey: 'short' })).status).toBe(400);
    const set = await me.put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'anthropic', apiKey: 'sk-ant-api03-mine-wxyz', model: 'claude-sonnet-4-5' });
    expect(set.status).toBe(200);
    expect(set.body.hosting).toMatchObject({ funding: 'own', llm: { provider: 'anthropic', keyHint: expect.stringMatching(/wxyz$/), model: 'claude-sonnet-4-5', setBy: 'ramnique' }, trial: { closedReason: 'own_key' } });
    expect(set.body.hosting.trial.closedAt).toBeDefined();
    const vars = fake.env.get(agent.agentInstance!)!;
    expect(vars.get('ANTHROPIC_API_KEY')).toEqual({ value: 'sk-ant-api03-mine-wxyz', isSecret: true });
    expect(vars.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('anthropic');
    expect(vars.get('ROWBOAT_LLM_MODEL')?.value).toBe('claude-sonnet-4-5');
    // The platform's proxy token is gone (a dud the proxy refuses, the key being Anthropic's), and the agent's own cap is
    // lifted: the platform puts a capped agent to sleep and gates its wakes, which must not hold an agent on its owner's key.
    expect(vars.get('OPENAI_API_KEY')).toEqual({ value: 'disabled-by-rowboat-owner-key', isSecret: true });
    expect(fake.spend.get(agent.agentInstance!)?.limit).toBeNull();
    expect(fake.power.filter((p) => p.agentId === agent.agentInstance).map((p) => p.action)).toContain('reload-env');
    // The page: on the owner's key there is no spend to show, and the key's value is never read back.
    const page = await me.get(`/v1/agents/${agent.id}/hosting`);
    expect(page.body.hosting.funding).toBe('own');
    expect(page.body.spend).toBeUndefined();
    expect(page.body.env).toContainEqual({ key: 'ANTHROPIC_API_KEY', secret: true });
    // A turn now carries the owner's provider into Hermes's config.
    await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    fake.nextTurn = hermesTurn('On my own key.');
    const { invocations } = await org.post(`${mention(agent)} hi`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.adapters.has(agent.agentInstance!)).toBe(true);

    // Codex takes OpenAI only, and gets OpenAI's address where the template had the platform's proxy.
    const codex = (await me.post('/v1/agents/managed', { displayName: 'Cx', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(codex.agent.id, 'ready');
    expect((await me.put(`/v1/agents/${codex.agent.id}/hosting/llm`, { provider: 'anthropic', apiKey: 'sk-ant-api03-no-no-no' })).status).toBe(400);
    expect((await me.put(`/v1/agents/${codex.agent.id}/hosting/llm`, { provider: 'openai', apiKey: 'sk-proj-openai-key-1234' })).status).toBe(200);
    expect(fake.env.get(codex.agent.agentInstance!)!.get('OPENAI_BASE_URL')?.value).toBe('https://api.openai.com/v1');
    expect(fake.env.get(codex.agent.agentInstance!)!.get('OPENAI_API_KEY')).toEqual({ value: 'sk-proj-openai-key-1234', isSecret: true });
    // Harsh is a member, not the owner.
    expect((await org.as('dev-harsh').put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openai', apiKey: 'sk-proj-harsh-key-0000' })).status).toBe(403);
  });

  it('a turn on a trial at its cap fails with the agent’s own word and closes the trial for good', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Spent', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    fake.spend.set(agent.agentInstance!, { limit: 500, spent: 512, reached: true });
    const execs = () => fake.received.filter((x) => x.method === 'POST' && x.path === `/api/agents/${agent.agentInstance}/exec`).length;
    const before = execs();
    const { invocations } = await org.post(`${mention(agent)} anything`);
    const ended = await org.ended(invocations[0]!.id);
    expect(ended.state).toBe('failed');
    expect(ended.error).toBe("I've used up my Rowboat trial credit. My owner needs to add an API key on my page for me to keep going.");
    expect(execs()).toBe(before); // nothing submitted
    expect((await org.listing(agent.id))?.hosting?.trial).toMatchObject({ closedReason: 'exhausted' });
    expect(fake.spend.get(agent.agentInstance!)?.limit).toBe(0);
    // Closed in the record: the next mention is answered without asking the platform.
    const asks = () => fake.received.filter((x) => x.method === 'GET' && x.path === `/api/agents/${agent.agentInstance}/llm-spend-limit`).length;
    const asked = asks();
    const again = await org.post(`${mention(agent)} again`);
    expect((await org.ended(again.invocations[0]!.id)).error).toMatch(/used up my Rowboat trial credit/);
    expect(asks()).toBe(asked);
    // The owner's key reopens nothing; the agent simply runs on it, with the cap that held it asleep lifted.
    expect((await me.put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openai', apiKey: 'sk-proj-openai-key-5678' })).body.hosting).toMatchObject({ funding: 'own', trial: { closedReason: 'exhausted' } });
    expect(fake.spend.get(agent.agentInstance!)?.limit).toBeNull();
    fake.nextTurn = hermesTurn('Back.');
    const back = await org.post(`${mention(agent)} back?`);
    expect((await org.ended(back.invocations[0]!.id)).state).toBe('done');
  });

  // The owner's ChatGPT sign-in (2026-10-30): made from the Terminal, found when asked, and the agent runs on it.
  it('finds a ChatGPT sign-in on a Codex when asked, runs the agent on it from then on, and signs it out again', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Cx', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    const vm = agent.agentInstance!;
    const execs = () => fake.received.filter((x) => x.method === 'POST' && x.path === `/api/agents/${vm}/exec`).map((x) => String((x.body as { command: string[] }).command[2]));
    // Nothing there yet: Codex is asked, and the trial goes on.
    const none = await me.post(`/v1/agents/${agent.id}/hosting/sign-in`);
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ signedIn: false, hosting: { funding: 'trial' } });
    expect(execs().at(-1)).toContain('codex login status');
    expect(fake.env.get(vm)?.get('ROWBOAT_LLM_PROVIDER')).toBeUndefined();
    // Signed in from the Terminal: found, and set up as a key of another provider's would be, plus the template's config.
    fake.signIns.add(vm);
    const found = await me.post(`/v1/agents/${agent.id}/hosting/sign-in`);
    expect(found.body).toMatchObject({ signedIn: true, hosting: { funding: 'own', llm: { provider: 'chatgpt', keyHint: '', setBy: 'ramnique' }, trial: { closedReason: 'sign_in' } } });
    expect(fake.env.get(vm)!.get('OPENAI_API_KEY')).toEqual({ value: 'disabled-by-rowboat-owner-key', isSecret: true });
    expect(fake.env.get(vm)!.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('chatgpt');
    expect(fake.spend.get(vm)?.limit).toBeNull();
    expect(execs().at(-1)).toContain("sed -i '/^model_provider = /d; /^model = /d'");
    expect((await org.listing(agent.id))?.hosting?.llm?.provider).toBe('chatgpt');
    // Asked again: already on it in the record, but the VM is set up again, so a later fix to the setup reaches it.
    const before = fake.received.length;
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: true, hosting: { llm: { provider: 'chatgpt' } } });
    expect(execs().slice(-2)[0]).toContain('codex login status');
    expect(execs().at(-1)).toContain("sed -i '/^model_provider = /d; /^model = /d'");
    expect(fake.received.slice(before).filter((x) => x.method === 'PUT' && /llm-spend-limit/.test(x.path))).toHaveLength(1);
    // A turn: the script asks Codex itself and, signed in, forces Codex's own provider; the trial check is behind it.
    fake.nextTurn = codexTurn('On my plan.', { stderr: 'rowboat-sign-in: chatgpt\n' });
    const { invocations } = await org.post(`${mention(agent)} hi`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    const script = fake.submits().at(-1)!.script;
    expect(script).toContain(`elif codex login status 2>&1 | grep -q 'ChatGPT'; then OWN='-c model_provider="openai"'; unset OPENAI_BASE_URL;`);
    expect(script).toContain("2>> '/data/rowboat/");
    // A key takes no `chatgpt`; Claude Code has no sign-in; Harsh is not the owner.
    expect((await me.put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'chatgpt', apiKey: 'not-a-key-at-all' })).status).toBe(400);
    const { agent: claude } = (await me.post('/v1/agents/managed', { displayName: 'Cl', kind: 'claude-code', anthropicApiKey: 'sk-ant-api03-signin-abcd' })).body as { agent: Member };
    await org.hostingStatus(claude.id, 'ready');
    expect((await me.post(`/v1/agents/${claude.id}/hosting/sign-in`)).status).toBe(400);
    expect((await org.as('dev-harsh').post(`/v1/agents/${agent.id}/hosting/sign-in`)).status).toBe(403);
    expect((await org.as('dev-harsh').delete(`/v1/agents/${agent.id}/hosting/sign-in`)).status).toBe(403);
    // A key instead: Codex is signed out first, since it would honour the sign-in over the key.
    const keyed = fake.received.length;
    expect((await me.put(`/v1/agents/${agent.id}/hosting/llm`, { provider: 'openai', apiKey: 'sk-proj-openai-key-9999' })).body.hosting).toMatchObject({ funding: 'own', llm: { provider: 'openai', keyHint: '…9999' } });
    expect(fake.received.slice(keyed).some((x) => x.method === 'POST' && x.path === `/api/agents/${vm}/exec` && /codex logout/.test(JSON.stringify(x.body)))).toBe(true);
    expect(fake.signIns.has(vm)).toBe(false);
    // Signed in again, then signed out from the page: Codex forgets the sign-in, the record says no access, the trial stays closed.
    fake.signIns.add(vm);
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body.hosting).toMatchObject({ llm: { provider: 'chatgpt' } });
    const out = await me.delete(`/v1/agents/${agent.id}/hosting/sign-in`);
    expect(out.status).toBe(200);
    expect(out.body.hosting).toMatchObject({ funding: 'own', trial: { closedReason: 'sign_in' } });
    expect(out.body.hosting.llm).toBeUndefined();
    expect(execs().at(-1)).toContain('codex logout');
    expect(fake.signIns.has(vm)).toBe(false);
    expect(fake.env.get(vm)!.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('');
  });

  it('a Codex turn that finds the sign-in itself moves the record; one that finds it gone says so', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Cy', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    const vm = agent.agentInstance!;
    // On trial, no sign-in: the script's line says none, and nothing moves.
    fake.nextTurn = codexTurn('Trial.', { stderr: 'rowboat-sign-in: none\n' });
    const first = await org.post(`${mention(agent)} hi`);
    expect((await org.ended(first.invocations[0]!.id)).state).toBe('done');
    expect((await org.listing(agent.id))?.hosting).toMatchObject({ funding: 'trial' });
    // The owner signed in meanwhile: the turn ran on the plan, and the record follows.
    fake.nextTurn = codexTurn('Plan.', { stderr: 'rowboat-sign-in: chatgpt\n' });
    const second = await org.post(`${mention(agent)} again`);
    expect((await org.ended(second.invocations[0]!.id)).state).toBe('done');
    expect((await org.listing(agent.id))?.hosting).toMatchObject({ funding: 'own', llm: { provider: 'chatgpt', setBy: 'ramnique' }, trial: { closedReason: 'sign_in' } });
    expect(fake.env.get(vm)!.get('OPENAI_API_KEY')).toEqual({ value: 'disabled-by-rowboat-owner-key', isSecret: true });
    expect(fake.spend.get(vm)?.limit).toBeNull();
    // Signed out from the Terminal: the turn fails, with the agent's own words for it, and the record says no access.
    fake.nextTurn = {
      lines: [JSON.stringify({ type: 'thread.started', thread_id: '01a1-thread' }), JSON.stringify({ type: 'turn.failed', error: { message: 'Not logged in' } })],
      stderr: 'rowboat-sign-in: none\nError: not logged in\n',
      exitCode: 1,
    };
    const third = await org.post(`${mention(agent)} still there?`);
    const ended = await org.ended(third.invocations[0]!.id);
    expect(ended.state).toBe('failed');
    expect(ended.error).toBe("My owner's ChatGPT sign-in is gone. My owner can press Sign in with ChatGPT on my page again, or add an API key there.");
    expect((await org.listing(agent.id))?.hosting?.llm).toBeUndefined();
  });

  it('a Codex whose trial is over is woken for the asking: the cap lifted, and put back when no sign-in is found', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Cz', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const vm = agent.agentInstance!;
    fake.spend.set(vm, { limit: 500, spent: 512, reached: true });
    expect((await me.get(`/v1/agents/${agent.id}/hosting`)).body.hosting.trial).toMatchObject({ closedReason: 'exhausted' });
    expect(fake.spend.get(vm)?.limit).toBe(0);
    const caps = () => fake.received.filter((x) => x.method === 'PUT' && x.path === `/api/agents/${vm}/llm-spend-limit`).map((x) => (x.body as { monthlyLimitCents: number | null }).monthlyLimitCents);
    const asked = caps().length;
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: false, hosting: { funding: 'trial', trial: { closedReason: 'exhausted' } } });
    expect(caps().slice(asked)).toEqual([null, 0]);
    fake.signIns.add(vm);
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: true, hosting: { funding: 'own', llm: { provider: 'chatgpt' }, trial: { closedReason: 'exhausted' } } });
    expect(fake.spend.get(vm)?.limit).toBeNull();
  });

  // One-click sign-in (2026-12-05): the page starts Codex's device login on the VM and shows its page and code.
  it('starts a Codex device login from the page, answers its page and code, and keeps a closed trial awake until it is used', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Cd', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const vm = agent.agentInstance!;
    fake.spend.set(vm, { limit: 500, spent: 512, reached: true });
    expect((await me.get(`/v1/agents/${agent.id}/hosting`)).body.hosting.trial).toMatchObject({ closedReason: 'exhausted' });
    const caps = () => fake.received.filter((x) => x.method === 'PUT' && x.path === `/api/agents/${vm}/llm-spend-limit`).map((x) => (x.body as { monthlyLimitCents: number | null }).monthlyLimitCents);
    const asked = caps().length;
    const logins = fake.deviceLogins;
    const started = await me.post(`/v1/agents/${agent.id}/hosting/sign-in/device`);
    expect(started.status).toBe(200);
    expect(started.body.signIn).toMatchObject({ url: 'https://auth.openai.com/codex/device', code: 'ABCD-12EFG' });
    expect(Date.parse(started.body.signIn.expiresAt)).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(fake.deviceLogins).toBe(logins + 1);
    const login = fake.received.filter((x) => x.method === 'POST' && x.path === `/api/agents/${vm}/exec`).at(-1)!.body as { command: string[]; detached: boolean };
    expect(login).toMatchObject({ detached: true });
    expect(login.command[2]).toContain('CODEX_HOME=/data/.codex codex login --device-auth > /data/rowboat/codex-login.log');
    // Not signed in yet: the check finds nothing, and the cap stays lifted so the waiting login is not put to sleep.
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: false });
    expect(caps().slice(asked)).not.toContain(0);
    expect(caps().slice(asked)[0]).toBeNull();
    fake.signIns.add(vm);
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: true, hosting: { funding: 'own', llm: { provider: 'chatgpt' } } });
    // Claude Code has none, and only its owner or an admin may start one.
    const { agent: claude } = (await me.post('/v1/agents/managed', { displayName: 'Cld', kind: 'claude-code', anthropicApiKey: 'sk-ant-api03-device-abcd' })).body as { agent: Member };
    await org.hostingStatus(claude.id, 'ready');
    expect((await me.post(`/v1/agents/${claude.id}/hosting/sign-in/device`)).status).toBe(400);
    expect((await org.as('dev-harsh').post(`/v1/agents/${agent.id}/hosting/sign-in/device`)).status).toBe(403);
  });

  // Hermes's own ChatGPT sign-in (2026-12-22): the same button, Hermes's device login, and its `openai-codex` provider at boot.
  it('signs a Hermes in to ChatGPT from the page, runs it on the plan, and signs it out again', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Hc', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const vm = agent.agentInstance!;
    const execs = () => fake.received.filter((x) => x.method === 'POST' && x.path === `/api/agents/${vm}/exec`).map((x) => x.body as { command: string[]; detached?: boolean });
    const started = await me.post(`/v1/agents/${agent.id}/hosting/sign-in/device`);
    expect(started.status).toBe(200);
    expect(started.body.signIn).toMatchObject({ url: 'https://auth.openai.com/codex/device', code: 'HRMS-34XYZ' });
    const login = execs().at(-1)!;
    expect(login.detached).toBe(true);
    expect(login.command[2]).toContain("pkill -f 'rowboat-hermes-chatgpt-login$'");
    expect(login.command[2]).toContain('/command/s6-setuidgid hermes env HOME=/data HERMES_HOME=/data');
    expect(login.command[2]).toMatch(/run python -u -c '.*_save_codex_tokens.*# rowboat-hermes-chatgpt-login' > \/data\/rowboat\/hermes-chatgpt-login\.log 2>&1$/);
    // Not finished in the browser yet: Hermes says it is logged out, and the trial goes on.
    expect((await me.post(`/v1/agents/${agent.id}/hosting/sign-in`)).body).toMatchObject({ signedIn: false, hosting: { funding: 'trial' } });
    expect(execs().at(-1)!.command[2]).toContain('hermes auth status openai-codex');
    fake.signIns.add(vm);
    const found = await me.post(`/v1/agents/${agent.id}/hosting/sign-in`);
    expect(found.body).toMatchObject({ signedIn: true, hosting: { funding: 'own', llm: { provider: 'chatgpt' }, trial: { closedReason: 'sign_in' } } });
    const env = fake.env.get(vm)!;
    expect(env.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('chatgpt');
    expect(env.get('OPENAI_API_KEY')).toEqual({ value: 'disabled-by-rowboat-owner-key', isSecret: true });
    expect(fake.spend.get(vm)?.limit).toBeNull();
    // No Codex config edit on a Hermes: its image's boot configuration takes the provider from the environment.
    expect(execs().at(-1)!.command[2]).not.toContain('model_provider');
    const out = await me.delete(`/v1/agents/${agent.id}/hosting/sign-in`);
    expect(out.status).toBe(200);
    expect(out.body.hosting.llm).toBeUndefined();
    expect(execs().at(-1)!.command[2]).toContain('hermes auth logout openai-codex');
    expect(fake.env.get(vm)!.get('ROWBOAT_LLM_PROVIDER')?.value).toBe('');
  });

  it('tells a Hermes on an image older than ChatGPT sign-in to be made again, without starting a login', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Ho', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    fake.created.get(agent.agentInstance!)!.imageName = 'ghcr.io/rowboatlabs/hermes-maritime:0.22.5-8';
    const logins = fake.deviceLogins;
    const refused = await me.post(`/v1/agents/${agent.id}/hosting/sign-in/device`);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('created before ChatGPT sign-in');
    expect(fake.deviceLogins).toBe(logins);
  });

  it('reads which Hermes images know a ChatGPT sign-in', () => {
    expect(hermesImageSignsIn(HERMES_IMAGE)).toBe(true);
    expect(hermesImageSignsIn('ghcr.io/rowboatlabs/hermes-maritime:0.22.5-9')).toBe(true);
    expect(hermesImageSignsIn('ghcr.io/rowboatlabs/hermes-maritime:0.22.6-1')).toBe(true);
    expect(hermesImageSignsIn('ghcr.io/rowboatlabs/hermes-maritime:0.22.5-8')).toBe(false);
    expect(hermesImageSignsIn('ghcr.io/rowboatlabs/hermes-maritime:0.21.9-12')).toBe(false);
    expect(hermesImageSignsIn('ghcr.io/rowboatlabs/hermes-maritime:latest')).toBe(false);
    expect(hermesImageSignsIn(undefined)).toBe(false);
  });

  it('says why when Codex gives no code', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Ce', kind: 'codex' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const output = fake.deviceLoginOutput;
    fake.deviceLoginOutput = 'Error: device code login is not enabled for this workspace\n';
    try {
      // The fake's login keeps running, so Harbor waits out its window; end it early by finishing the execution.
      const pending = me.post(`/v1/agents/${agent.id}/hosting/sign-in/device`);
      await new Promise((r) => setTimeout(r, 200));
      for (const e of fake.executions.values()) if (e.script.includes('--device-auth') && e.status === 'running') Object.assign(e, { status: 'failed', exitCode: 1 });
      const refused = await pending;
      expect(refused.status).toBe(400);
      expect(refused.body.message).toContain('Codex did not give a sign-in code: Error: device code login is not enabled');
    } finally {
      fake.deviceLoginOutput = output;
    }
  });

  it('deletes the member and hosting: removes all shared seats, keeps read-only DM history, and revokes keys', async () => {
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Gone Soon', kind: 'hermes' });
    const { agent, key } = r.body as { agent: Member; key: { secret: string } };
    await org.hostingStatus(agent.id, 'ready');
    expect((await org.as(key.secret).get('/v1/me')).status).toBe(200);

    const me = org.as('dev-ramnique');
    const archived = (await me.post('/v1/spaces', { name: 'Archived' })).body.space.id;
    for (const id of [org.spaceId, archived]) {
      expect((await me.post(`/v1/spaces/${id}/members`, { memberIds: [agent.id], actingMode: 'direct' })).status).toBe(200);
    }
    expect((await me.post(`/v1/spaces/${archived}/archive`, { actingMode: 'direct' })).status).toBe(200);
    const dm = (await me.post('/v1/direct', { memberId: agent.id })).body.space.id;
    const message = (await me.post(`/v1/spaces/${dm}/messages`, { body: 'Before deletion', actingMode: 'direct' })).body.message;

    expect((await org.as('dev-harsh').delete(`/v1/agents/${agent.id}/hosting`)).status).toBe(403);
    const deleted = await org.as('dev-ramnique').delete(`/v1/agents/${agent.id}/hosting`);
    expect(deleted).toMatchObject({ status: 200, body: { hosting: { status: 'deleting' } } });
    expect((await org.as(key.secret).get('/v1/me')).status).toBe(401);
    const listing = await org.listing(agent.id);
    expect(listing?.agent.deactivatedAt).toEqual(expect.any(String));
    expect((await me.get('/v1/members')).body.members.find((m: Member) => m.id === agent.id)?.deactivatedAt).toBeDefined();
    for (const id of [org.spaceId, archived]) {
      expect((await me.get(`/v1/spaces/${id}/members`)).body.members.map((m: Member) => m.id)).not.toContain(agent.id);
    }
    expect((await me.post(`/v1/spaces/${org.spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' })).status).toBe(400);
    expect((await me.post(`/v1/agents/${agent.id}/keys`, {})).status).toBe(400);
    expect((await me.post(`/v1/spaces/${dm}/messages`, { body: 'After deletion', actingMode: 'direct' })).status).toBe(403);
    expect((await me.post(`/v1/spaces/${dm}/messages`, { body: 'Reply after deletion', threadRoot: message.id, actingMode: 'direct' })).status).toBe(403);
    expect((await me.get(`/v1/spaces/${dm}/messages/${message.id}`)).body.message.id).toBe(message.id);
    await org.hostingStatus(agent.id, 'deleted');
    const endUser = fake.created.get(agent.agentInstance!)?.endUser;
    expect(endUser).toBeUndefined(); // gone from the platform
    expect(fake.received.some((x) => x.method === 'DELETE' && /^\/api\/v1\/end-users\/rowboat-/.test(x.path))).toBe(true);
    // Deleting again is a no-op.
    expect((await org.as('dev-ramnique').delete(`/v1/agents/${agent.id}/hosting`)).body.hosting.status).toBe('deleted');
  });

  it('retires the member immediately while a failed Maritime deletion retries in the background', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Retry deletion', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const before = fake.received.length;
    fake.refuse = { status: 503, body: { detail: 'Try again later' }, paths: /^\/api\/v1\/end-users\/[^/]+$/ };
    try {
      expect((await me.delete(`/v1/agents/${agent.id}/hosting`)).status).toBe(200);
      expect((await org.listing(agent.id))?.agent.deactivatedAt).toEqual(expect.any(String));
      await until(async () => fake.received.slice(before).some((r) => r.method === 'DELETE'), 'platform deletion attempt');
      expect((await org.listing(agent.id))?.hosting?.status).toBe('deleting');
      expect(fake.created.has(agent.agentInstance!)).toBe(true);
    } finally {
      fake.refuse = undefined;
    }
    await org.hostingStatus(agent.id, 'deleted');
    expect(fake.created.has(agent.agentInstance!)).toBe(false);
  });

  it('is refused on a Harbor that runs no managed hosting', async () => {
    const bare = await new Org(await freshStore(), false).start();
    try {
      expect((await bare.as('dev-ramnique').get('/v1/agents/managed')).body).toEqual({ kinds: [] });
      const r = await bare.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Scout', kind: 'hermes' });
      expect(r).toMatchObject({ status: 400, body: { message: expect.stringMatching(/runs no managed hosting/) } });
    } finally {
      await bare.harbor.close();
    }
  });
});

describe('the hosting worker after a restart', () => {
  it('repairs active members left behind by the old hosting-only deletion', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    try {
      const me = org.as('dev-ramnique');
      const space = await org.space();
      const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Legacy deleted', kind: 'hermes' })).body as { agent: Member };
      await org.hostingStatus(agent.id, 'ready');
      await me.post(`/v1/spaces/${space}/members`, { memberIds: [agent.id], actingMode: 'direct' });
      await org.harbor.close();
      const row = (await store.store.getAgentHosting(agent.id))!;
      await store.store.putHosting({ ...row, status: 'deleted' });
      org = await new Org(store).start();
      await until(async () => {
        const member = await store.store.getMember(agent.id);
        return member?.deactivatedAt && !(await store.store.getMembership(space, agent.id));
      }, 'legacy member cleanup');
    } finally {
      await org.harbor.close();
      await store.db.close();
    }
  });

  it('carries a deploying agent to ready', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const r = await org.as('dev-ramnique').post('/v1/agents/managed', { displayName: 'Scout', kind: 'hermes' });
    const agent = r.body.agent as Member;
    await org.harbor.close();

    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    await org.hostingStatus(agent.id, 'ready');
    await org.harbor.close();
    await store.db.close();
  });
});

describe('a trial that runs out of time', () => {
  let org: Org;
  beforeAll(async () => {
    org = await new Org(await freshStore(), true, 150).start();
  });
  afterAll(async () => {
    await org.harbor.close();
  });

  it('is closed by the worker, with the platform’s cap for the agent set to nothing', async () => {
    const me = org.as('dev-ramnique');
    const { agent } = (await me.post('/v1/agents/managed', { displayName: 'Old', kind: 'hermes' })).body as { agent: Member };
    await org.hostingStatus(agent.id, 'ready');
    const closed = await until(async () => {
      const l = await org.listing(agent.id);
      return l?.hosting?.trial?.closedReason === 'expired' ? l : undefined;
    }, 'the trial to expire');
    expect(closed.hosting?.funding).toBe('trial');
    expect(fake.spend.get(agent.agentInstance!)?.limit).toBe(0);
  });
});
