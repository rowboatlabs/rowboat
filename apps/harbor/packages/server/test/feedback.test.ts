import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseMentions, type Member, type Message } from '@rowboat/spaces-protocol';
import { feedbackBody, feedbackLimits } from '../src/core/feedback.js';
import { startHarborDeployment, type RunningDeployment } from '../src/deployment.js';
import { pgliteDb } from '../src/sql-pglite.js';
import type { SqlDb } from '../src/sql.js';
import { startFakeAs, type FakeAs } from './helpers.js';

// /feedback (2026-12-22): written in any org, posted in the one space the
// deployment names, in another org. Its text comes from outside that org, so
// what it must never do there is mention anyone or start an agent.

let db: SqlDb;
let as: FakeAs;
let home: RunningDeployment;
let dep: RunningDeployment;
let supportId: string;

const client = (d: RunningDeployment, host: string, token: string) => async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${d.url}${path}`, {
    method,
    headers: { 'x-forwarded-host': host, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any, retryAfter: res.headers.get('retry-after') };
};

const team = async () => client(dep, 'rowboat.test', await as.mint({ sub: 'sub-arjun' }));
const customer = async () => client(dep, 'acme.test', await as.mint({ sub: 'sub-ann' }));
const support = async (): Promise<Message[]> => (await (await team())('GET', `/v1/spaces/${supportId}/stream`)).body.messages;

beforeAll(async () => {
  db = await pgliteDb();
  as = await startFakeAs();
  // Without a feedback space first: the space has to exist before a deployment can name it.
  home = await startHarborDeployment({ db, apexDomain: 'spaces.test', issuer: as.issuer });
  await home.createOrg({ name: 'Rowboat', domains: ['rowboat.test'], issuer: as.issuer, firstAdmin: { iss: as.issuer, sub: 'sub-arjun', displayName: 'Arjun' } });
  await home.createOrg({ name: 'Acme', domains: ['acme.test'], issuer: as.issuer, firstAdmin: { iss: as.issuer, sub: 'sub-ann', displayName: 'Ann' } });
  supportId = (await client(home, 'rowboat.test', await as.mint({ sub: 'sub-arjun' }))('POST', '/v1/spaces', { name: 'support' })).body.space.id;
  dep = await startHarborDeployment({ db, apexDomain: 'spaces.test', issuer: as.issuer, feedbackSpaceId: supportId });
});

afterAll(async () => {
  await dep.close();
  await home.close();
  await new Promise<void>((resolve) => as.server.close(() => resolve()));
  await db.close();
});

describe('/feedback', () => {
  it('lands in the feedback space of another org, with the name and org it came from', async () => {
    expect(await (await customer())('POST', '/v1/feedback', { body: ' Search is slow\non my phone ' })).toMatchObject({ status: 200, body: {} });
    const [message] = await support();
    expect(message).toMatchObject({ body: '**Ann** from Acme (acme.test)\n\n> Search is slow\n> on my phone', peopleOnly: true });

    // The next note, from the feedback org itself, has the same author.
    expect((await (await team())('POST', '/v1/feedback', { body: 'Ours too' })).status).toBe(200);
    const messages = await support();
    expect(messages).toHaveLength(2);
    expect(new Set(messages.map((m) => m.author.memberId)).size).toBe(1);
    const members: Member[] = (await (await team())('GET', `/v1/spaces/${supportId}/members`)).body.members;
    expect(members.find((m) => m.id === message!.author.memberId)).toMatchObject({ displayName: 'Rowboat feedback', kind: 'agent', agentKind: 'connection', agentConnection: 'feedback' });
    // Nothing of the feedback org is readable by who wrote it.
    expect((await (await customer())('GET', `/v1/spaces/${supportId}/stream`)).status).toBe(404);
  });

  it('mentions no one there', async () => {
    const arjun = (await (await team())('GET', '/v1/me')).body.member.id;
    const before = (await support()).length;
    await (await customer())('POST', '/v1/feedback', { body: `[@here](#here) [@Arjun](#member:${arjun}) [@rowboat](#rowboat) help` });
    const messages = await support();
    expect(messages).toHaveLength(before + 1);
    const posted = messages.find((m) => m.body.includes('help'))!;
    expect(posted.body).toContain('> @here @Arjun @rowboat help');
    expect(posted).toMatchObject({ mentions: [], mentionsHere: false, mentionsRowboat: false });
  });

  it('cannot be made to mention by nesting tokens or opening code in a name', () => {
    const org = { name: 'Acme', address: 'acme.test' };
    for (const note of [
      { from: 'Ann', body: '[[@here](#here)](#here)' },
      { from: 'Ann', body: '[[[@here](#here)](#here)](#here)' },
      { from: '```', body: '``` [@here](#here) ```' },
      { from: '[@here](#here)', body: 'hi' },
    ]) expect(parseMentions(feedbackBody({ ...note, org }))).toEqual({ members: [], here: false, rowboat: false });
  });

  it('is for people: an agent is refused', async () => {
    const { key } = (await (await customer())('POST', '/v1/agents', { displayName: 'Bot' })).body;
    expect(await client(dep, 'acme.test', key.secret)('POST', '/v1/feedback', { body: 'hi' })).toMatchObject({ status: 403, body: { code: 'forbidden' } });
  });

  it('refuses an empty note, and says so where the deployment takes none', async () => {
    expect((await (await customer())('POST', '/v1/feedback', { body: '  ' })).body.code).toBe('invalid_request');
    expect(await client(home, 'acme.test', await as.mint({ sub: 'sub-ann' }))('POST', '/v1/feedback', { body: 'hi' })).toMatchObject({
      body: { code: 'invalid_request', message: 'this server does not take feedback' },
    });
  });

  it('stops one person flooding the space, and tells them only that it failed when it cannot post', async () => {
    const send = client(dep, 'rowboat.test', await as.mint({ sub: 'sub-arjun' }));
    const before = (await support()).length;
    const answers = [];
    for (let i = 0; i <= feedbackLimits.perHour; i++) answers.push(await send('POST', '/v1/feedback', { body: `note ${i}` }));
    const limited = answers.filter((a) => a.body.code === 'rate_limited');
    expect(limited.length).toBeGreaterThan(0);
    expect(Number(limited[0]!.retryAfter)).toBeGreaterThan(0);
    expect((await support()).length - before).toBe(answers.length - limited.length);

    expect((await send('POST', `/v1/spaces/${supportId}/archive`, { actingMode: 'direct' })).status).toBe(200);
    expect((await (await customer())('POST', '/v1/feedback', { body: 'anyone there?' })).body).toMatchObject({ code: 'internal', message: 'your feedback could not be delivered, try again later' });
  });
});
