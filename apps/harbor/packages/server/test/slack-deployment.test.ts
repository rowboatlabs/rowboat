import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Message } from '@rowboat/spaces-protocol';
import { startHarborDeployment, type RunningDeployment } from '../src/deployment.js';
import { pgliteDb } from '../src/sql-pglite.js';
import type { SqlDb } from '../src/sql.js';
import { FakeSlack, sendSlackEvent } from './fake-slack.js';
import { startFakeAs, type FakeAs } from './helpers.js';

// Slack on a deployment of many orgs (spec §8 Slack channels, 2026-12-10):
// the Slack app has one redirect and one events address for every org, so
// the deployment sends Slack's browser to the org its signed state names,
// and each event to the org whose space mirrors its channel.

async function until<T>(check: () => Promise<T | undefined>, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('Slack across a deployment', () => {
  let db: SqlDb;
  let as: FakeAs;
  let dep: RunningDeployment;
  let slack: FakeSlack;
  let token: string;
  let spaceId: string;
  const beta = (path: string, init: RequestInit = {}) =>
    fetch(`${dep.url}${path}`, { ...init, headers: { 'x-forwarded-host': 'beta.test', authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } });

  beforeAll(async () => {
    process.env.HARBOR_INTEGRATION_KEY = 'e'.repeat(64);
    slack = new FakeSlack();
    slack.addWorkspace('TACME', 'Acme', 'acme.slack.com');
    slack.addChannel('TACME', { id: 'CEXT', name: 'ext-beta', private: false, shared: true, member: true, archived: false });
    slack.addPerson('TACME', 'UCUST', { name: 'Dana', bot: false });
    slack.addPerson('TACME', 'UADMIN', { name: 'Beta admin', email: 'admin@beta.test', bot: false });
    db = await pgliteDb();
    as = await startFakeAs();
    dep = await startHarborDeployment({ db, apexDomain: 'spaces.test', issuer: as.issuer, slack: { api: slack, redirectUri: 'https://spaces.test/v1/slack/oauth/callback', tickMs: 20 } });
    for (const [name, domain, sub] of [['Alpha', 'alpha.test', 'sub-a'], ['Beta', 'beta.test', 'sub-b']] as const) {
      await dep.createOrg({ name, domains: [domain], issuer: as.issuer, firstAdmin: { iss: as.issuer, sub, displayName: `${name} admin` } });
    }
    token = await as.mint({ sub: 'sub-b', email: 'admin@beta.test' });
    spaceId = ((await (await beta('/v1/spaces', { method: 'POST', body: JSON.stringify({ name: 'Beta x Acme' }) })).json()) as { space: { id: string } }).space.id;
  });

  afterAll(async () => {
    await dep.close();
    await new Promise<void>((resolve) => as.server.close(() => resolve()));
    delete process.env.HARBOR_INTEGRATION_KEY;
  });

  it('sends Slack\'s browser to the org its state names, from the one redirect on the apex', async () => {
    const started = (await (await beta('/v1/slack/install', { method: 'POST', body: '{}' })).json()) as { authorizeUrl: string };
    const url = new URL(started.authorizeUrl);
    expect(url.searchParams.get('redirect_uri')).toBe('https://spaces.test/v1/slack/oauth/callback');
    const code = slack.code('TACME', 'UADMIN', { bot: true });
    const res = await fetch(`${dep.url}/v1/slack/oauth/callback?code=${code}&state=${encodeURIComponent(url.searchParams.get('state')!)}`, { headers: { 'x-forwarded-host': 'spaces.test' } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Rowboat was added to Acme, and your Slack account is connected.');
    expect(((await (await beta('/v1/slack')).json()) as { installs: unknown[] }).installs).toHaveLength(1);
  });

  it('answers Slack\'s address check and refuses what Slack did not sign', async () => {
    expect(await sendSlackEvent(dep.url, { type: 'url_verification', challenge: 'xyz' })).toEqual({ status: 200, body: { challenge: 'xyz' } });
    expect((await sendSlackEvent(dep.url, { type: 'event_callback' }, { secret: 'nope' })).status).toBe(401);
  });

  it('routes a channel\'s message to the org whose space mirrors it', async () => {
    const mirrored = await beta(`/v1/spaces/${spaceId}/slack`, { method: 'PUT', body: JSON.stringify({ workspaceId: 'TACME', channelId: 'CEXT', actingMode: 'direct' }) });
    expect(mirrored.status).toBe(200);
    const ts = slack.nextTs();
    const res = await sendSlackEvent(dep.url, { type: 'event_callback', team_id: 'TACME', api_app_id: 'AROWBOAT', event: { type: 'message', channel: 'CEXT', user: 'UCUST', ts, text: 'hello Beta' } });
    expect(res).toEqual({ status: 200, body: { ok: true } });
    const posted = await until(async () => ((await (await beta(`/v1/spaces/${spaceId}/stream`)).json()) as { messages: Message[] }).messages.find((m) => m.body === 'hello Beta'));
    expect(posted).toMatchObject({ author: { slack: { name: 'Dana' } }, slackSource: { direction: 'in', ts } });
    // A channel no space mirrors is answered and dropped.
    expect((await sendSlackEvent(dep.url, { type: 'event_callback', team_id: 'TACME', event: { type: 'message', channel: 'COTHER', user: 'UCUST', ts: slack.nextTs(), text: 'nobody' } })).status).toBe(200);
  });
});
