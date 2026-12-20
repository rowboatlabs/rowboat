import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarborDeployment, type RunningDeployment } from '../src/deployment.js';
import { pgliteDb } from '../src/sql-pglite.js';
import type { SqlDb } from '../src/sql.js';
import { startFakeAs, type FakeAs } from './helpers.js';

// Signing a Muse in with OAuth (2026-12-20): on the consent page, served on
// the apex, its owner picks "Connect as Muse"; the page links the OAuth client
// to the agent, and that client's tokens for the owner then act as the agent.
// The same person's other tokens, and the same client for someone else, stay
// people.

const MUSE_CLIENT = 'client-muse';
let db: SqlDb;
let as: FakeAs;
let dep: RunningDeployment;
let orgId = '';
let museId = '';

const call = (host: string, token: string, path: string, init: RequestInit = {}) =>
  fetch(`${dep.url}${path}`, { ...init, headers: { 'x-forwarded-host': host, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });
const org = (token: string, path: string, init?: RequestInit) => call('acme.spaces.test', token, path, init);
const apex = (token: string, path: string, init?: RequestInit) => call('spaces.test', token, path, init);
const me = async (token: string) => ((await (await org(token, '/v1/me')).json()) as { member: { id: string; kind: string } }).member;

beforeAll(async () => {
  db = await pgliteDb();
  as = await startFakeAs();
  dep = await startHarborDeployment({ db, apexDomain: 'spaces.test', issuer: as.issuer });
  orgId = (await dep.createOrg({ name: 'Acme', domains: ['acme.spaces.test'], issuer: as.issuer, firstAdmin: { iss: as.issuer, sub: 'sub-ram', displayName: 'Ramnique' } })).id;
  const created = await org(await as.mint({ sub: 'sub-ram' }), '/v1/agents', { method: 'POST', body: JSON.stringify({ displayName: 'Muse', kind: 'muse', connection: 'watch' }) });
  expect(created.status).toBe(200);
  museId = ((await created.json()) as { agent: { id: string } }).agent.id;
});

afterAll(async () => {
  await dep.close();
  await new Promise<void>((resolve) => as.server.close(() => resolve()));
  await db.close();
});

describe('Muse, signed in with OAuth', () => {
  it('is offered on the consent page to its owner', async () => {
    const r = await apex(await as.mint({ sub: 'sub-ram' }), '/v1/sign-in-agents');
    expect(r.status).toBe(200);
    expect(((await r.json()) as { agents: unknown[] }).agents).toEqual([{ orgId, orgName: 'Acme', agentId: museId, displayName: 'Muse', agentKind: 'muse' }]);
  });

  it('acts as its owner from that client until linked, and as Muse after', async () => {
    const museToken = await as.mint({ sub: 'sub-ram', clientId: MUSE_CLIENT });
    expect((await me(museToken)).kind).toBe('human');
    const linked = await apex(await as.mint({ sub: 'sub-ram' }), `/v1/orgs/${orgId}/agents/${museId}/oauth`, { method: 'PUT', body: JSON.stringify({ clientId: MUSE_CLIENT }) });
    expect(linked.status).toBe(200);
    expect(await me(museToken)).toMatchObject({ id: museId, kind: 'agent' });
    // The person's own sign-in, and another app, are still them.
    expect((await me(await as.mint({ sub: 'sub-ram' }))).kind).toBe('human');
    expect((await me(await as.mint({ sub: 'sub-ram', clientId: 'client-other' }))).kind).toBe('human');
    // Its page says when it signed in, and when it was last used.
    const signal = ((await (await org(await as.mint({ sub: 'sub-ram' }), `/v1/agents/${museId}/signal`)).json()) as { signal: { oauth?: { linkedAt: string; lastUsedAt?: string } } }).signal;
    expect(signal.oauth?.linkedAt).toBeDefined();
    expect(signal.oauth?.lastUsedAt).toBeDefined();
  });

  it('is linked only by its owner, and only for an agent that signs in where it runs', async () => {
    const other = await apex(await as.mint({ sub: 'sub-stranger' }), `/v1/orgs/${orgId}/agents/${museId}/oauth`, { method: 'PUT', body: JSON.stringify({ clientId: MUSE_CLIENT }) });
    expect(other.status).toBe(404);
    // Signed in as the agent, it can't link anything itself.
    const asAgent = await org(await as.mint({ sub: 'sub-ram', clientId: MUSE_CLIENT }), `/v1/agents/${museId}/oauth`, { method: 'PUT', body: JSON.stringify({ clientId: 'client-x' }) });
    expect(asAgent.status).toBe(403);
  });

  it('signs out: the client is its owner again', async () => {
    const out = await org(await as.mint({ sub: 'sub-ram' }), `/v1/agents/${museId}/oauth`, { method: 'DELETE' });
    expect(out.status).toBe(200);
    expect((await me(await as.mint({ sub: 'sub-ram', clientId: MUSE_CLIENT }))).kind).toBe('human');
  });
});
