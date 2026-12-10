import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Invocation, type Member } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { replicasPlatform } from '../src/connectors/replicas/index.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { FAKE_REPLICAS_ORG, FakeReplicas } from './fake-replicas.js';
import { freshStore, restClient } from './helpers.js';

// Replicas workspace identity (2026-12-10): two Rowboat agents on one Replicas
// environment, whose MCP server carries no key, each post as themselves,
// because each request's token names its workspace and Harbor knows which
// agent's connector made it. A stand-in Replicas issuer signs the tokens with
// keys of its own; the stand-in Replicas API runs the workspaces.

/** A stand-in for Replicas's token issuer: its public keys at the documented path, and minting. */
class FakeIssuer {
  url = '';
  private server!: Server;
  private key!: CryptoKey;
  private jwk!: JWK;

  async start(): Promise<this> {
    const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
    this.key = privateKey as CryptoKey;
    this.jwk = { ...(await exportJWK(publicKey)), kid: 'replicas-1', alg: 'RS256', use: 'sig' };
    this.server = createServer((req, res) => {
      if (req.url === '/.well-known/jwks.json') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ keys: [this.jwk] }));
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => this.server.listen(0, resolve));
    this.url = `http://localhost:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  /** A token as Replicas mints it for a workspace; `over` replaces any claim, `key` signs with another key. */
  async mint(
    workspaceId: string,
    audience: string,
    over: { organizationId?: string; iss?: string; exp?: number; nbf?: number; key?: CryptoKey } = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const organizationId = over.organizationId ?? FAKE_REPLICAS_ORG;
    return new SignJWT({
      organization_id: organizationId,
      environment_id: 'env-web',
      workspace_id: workspaceId,
      creator_id: null,
      creator_email: null,
      automation_id: null,
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'replicas-1' })
      .setIssuer(over.iss ?? this.url)
      .setSubject(`org:${organizationId}:env:env-web:workspace:${workspaceId}`)
      .setAudience(audience)
      .setIssuedAt(now)
      .setNotBefore(over.nbf ?? now)
      .setExpirationTime(over.exp ?? now + 15 * 60)
      .setJti(`jti-${Math.random()}`)
      .sign(over.key ?? this.key);
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

const original = PLATFORMS.replicas;
let replicas: FakeReplicas;
let issuer: FakeIssuer;
let harbor: RunningHarbor;
let audience: string;
let spaceId: string;
let claude: Member;
let codex: Member;
let claudeWorkspace: string;
let codexWorkspace: string;
let codexDm: string;

const as = (token: string) => restClient(harbor, token);
const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Ask an agent in a space, wait for its turn to end, and return the workspace Replicas started for the thread. */
async function workspaceFor(agent: Member, space: string, token: string): Promise<string> {
  const r = await as(token).post(`/v1/spaces/${space}/messages`, { body: `${mention(agent)} look at the build`, actingMode: 'direct' });
  expect(r.status).toBe(200);
  const { message, invocations } = routes.postMessage.response.parse(r.body);
  const id = invocations![0]!.id;
  await until(async () => {
    const list = (await as(token).get(`/v1/spaces/${space}/invocations`)).body.invocations as Invocation[];
    return list.find((i) => i.id === id && ['done', 'failed', 'cancelled'].includes(i.state));
  }, `${agent.displayName}'s turn`);
  return [...replicas.workspaces.values()].find((w) => w.name === `spaces-${message.id}`)!.id;
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'b'.repeat(64);
  replicas = await new FakeReplicas().start();
  issuer = await new FakeIssuer().start();
  PLATFORMS.replicas = replicasPlatform(replicas.url, { quietMs: 300, tickMs: 100 }, { issuer: issuer.url });
  harbor = await startHarbor({
    store: (await freshStore()).store,
    orgName: 'Rowboat Labs',
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    blobs: new MemoryBlobStore(),
  });
  audience = harbor.url;
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  // Two agents, two owners, one Replicas key and environment: the setup that used to post as whichever key was there.
  const add = async (owner: string, displayName: string, kind: string) => {
    const created = await as(`dev-${owner}`).post('/v1/agents', { displayName, kind, connection: 'replicas', credential: 'rpl_good' });
    expect(created.status).toBe(200);
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [created.body.agent.id], actingMode: 'direct' });
    return created.body.agent as Member;
  };
  claude = await add('ramnique', 'Claude Code', 'claude-code');
  codex = await add('gagan', 'sparta-cloud', 'codex');
  claudeWorkspace = await workspaceFor(claude, spaceId, 'dev-ramnique');
  codexDm = (await as('dev-gagan').post('/v1/direct', { memberId: codex.id })).body.space.id;
  codexWorkspace = await workspaceFor(codex, codexDm, 'dev-gagan');
});

afterAll(async () => {
  await harbor?.close();
  await replicas?.close();
  await issuer?.close();
  PLATFORMS.replicas = original!;
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('Replicas workspace identity', () => {
  it('a workspace token acts as the agent whose connector started the workspace', async () => {
    expect(claudeWorkspace).not.toBe(codexWorkspace);
    const me = await as(await issuer.mint(codexWorkspace, audience)).get('/v1/me');
    expect(me).toMatchObject({ status: 200, body: { member: { id: codex.id } } });
  });

  it('two agents on one environment each post as themselves, in a shared space and in their owner’s DM', async () => {
    const say = async (workspace: string, space: string, body: string) =>
      as(await issuer.mint(workspace, audience)).post(`/v1/spaces/${space}/messages`, { body, actingMode: 'direct' });
    const fromClaude = await say(claudeWorkspace, spaceId, 'from Claude Code');
    const fromCodex = await say(codexWorkspace, spaceId, 'from sparta-cloud');
    expect(fromClaude.body.message.author.memberId).toBe(claude.id);
    expect(fromCodex.body.message.author.memberId).toBe(codex.id);
    // The DM that refused the other agent's key (2026-12-10) takes the agent's own reply.
    const inDm = await say(codexWorkspace, codexDm, 'here in your DM');
    expect(inDm).toMatchObject({ status: 200, body: { message: { author: { memberId: codex.id } } } });
    expect((await say(claudeWorkspace, codexDm, 'not mine')).status).toBe(403);
  });

  it('the same token works on the agent face, and downloads files', async () => {
    const token = await issuer.mint(codexWorkspace, audience);
    const mcp = await fetch(harbor.mcpUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
    });
    expect(mcp.status).toBe(200);
    expect(await mcp.text()).toContain(codex.id);

    const bytes = Buffer.from('a,b\n1,2\n');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const put = await fetch(`${harbor.url}/v1/spaces/${spaceId}/blobs`, {
      method: 'PUT',
      headers: { authorization: 'Bearer dev-gagan', 'x-blob-sha256': hash, 'content-type': 'text/csv' },
      body: bytes,
    });
    expect(put.status).toBe(200);
    const got = await fetch(`${harbor.url}/v1/spaces/${spaceId}/blobs/${hash}`, { headers: { authorization: `Bearer ${token}` } });
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('refuses a token for another audience, an expired one, another Replicas org, or a workspace Rowboat did not start', async () => {
    const now = Math.floor(Date.now() / 1000);
    const refused = async (token: string) => (await as(token).get('/v1/me')).status;
    expect(await refused(await issuer.mint(codexWorkspace, 'https://other.spaces.example'))).toBe(401);
    expect(await refused(await issuer.mint(codexWorkspace, audience, { exp: now - 60, nbf: now - 16 * 60 }))).toBe(401);
    expect(await refused(await issuer.mint(codexWorkspace, audience, { nbf: now + 120 }))).toBe(401);
    expect(await refused(await issuer.mint(codexWorkspace, audience, { organizationId: 'org-someone-else' }))).toBe(401);
    expect(await refused(await issuer.mint('ws-started-by-hand', audience))).toBe(401);
    const { privateKey } = await generateKeyPair('RS256');
    expect(await refused(await issuer.mint(codexWorkspace, audience, { key: privateKey as CryptoKey }))).toBe(401);
    // Within the 30 seconds of skew Replicas allows.
    expect(await refused(await issuer.mint(codexWorkspace, audience, { exp: now - 10, nbf: now - 15 * 60 }))).toBe(200);
  });
});
