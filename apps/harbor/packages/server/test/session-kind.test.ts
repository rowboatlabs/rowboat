import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Message } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { migrate } from '../src/migrations.js';
import { pgliteDb } from '../src/sql-pglite.js';
import { restClient, startTestHarbor } from './helpers.js';

// A session's kind (2026-12-24, "my sessions" in rowboat): a huddle's thread is a session of kind
// `huddle`, said on its mark rather than read from its title. Migration 095 marks the ones already there.

let harbor: RunningHarbor;
let spaceId: string;
const ram = () => restClient(harbor, 'dev-ramnique');
const root = async (id: string) => (await ram().get(`/v1/spaces/${spaceId}/messages/${id}`)).body.message as Message;
const setSession = (id: string, session: { title: string; kind?: string } | null) =>
  ram().post(`/v1/spaces/${spaceId}/threads/${id}/session`, { session, actingMode: 'direct' });

beforeAll(async () => {
  harbor = await startTestHarbor({ orgName: 'Rowboat Labs', seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }], seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }] });
  spaceId = (await ram().post('/v1/spaces', { name: 'Launch', visibility: 'private' })).body.space.id;
});
afterAll(async () => harbor?.close());

describe('session kinds', () => {
  it('a root posted as a huddle keeps its kind on every read', async () => {
    const res = await ram().post(`/v1/spaces/${spaceId}/messages`, { body: 'Recap', actingMode: 'direct', session: { title: 'Huddle with Atlas', kind: 'huddle' } });
    expect(res.status).toBe(200);
    expect(res.body.message.session).toEqual({ title: 'Huddle with Atlas', kind: 'huddle' });
    expect((await root(res.body.message.id)).session).toEqual({ title: 'Huddle with Atlas', kind: 'huddle' });
    const listed = (await ram().get('/v1/threads')).body.threads.find((t: { root: Message }) => t.root.id === res.body.message.id);
    expect(listed.root.session.kind).toBe('huddle');
  });

  it('a plain session has no kind', async () => {
    const res = await ram().post(`/v1/spaces/${spaceId}/messages`, { body: 'Fix nav', actingMode: 'direct', session: { title: 'Fix nav' } });
    expect(res.body.message.session).toEqual({ title: 'Fix nav' });
  });

  it('a retitle that names no kind keeps it; unmarking clears it; a same-state call is a no-op', async () => {
    const id = (await ram().post(`/v1/spaces/${spaceId}/messages`, { body: 'Recap', actingMode: 'direct', session: { title: 'Huddle with Nova', kind: 'huddle' } })).body.message.id as string;
    expect((await setSession(id, { title: 'Pricing huddle' })).body.root.session).toEqual({ title: 'Pricing huddle', kind: 'huddle' });
    const before = (await harbor.store.listEventsAfter(spaceId, 0)).length;
    expect((await setSession(id, { title: 'Pricing huddle', kind: 'huddle' })).status).toBe(200);
    expect((await harbor.store.listEventsAfter(spaceId, 0)).length).toBe(before);
    expect((await setSession(id, null)).body.root.session).toBeUndefined();
    expect((await setSession(id, { title: 'Back again' })).body.root.session).toEqual({ title: 'Back again' });
  });

  it('refuses a kind it does not know', async () => {
    const res = await ram().post(`/v1/spaces/${spaceId}/messages`, { body: 'x', actingMode: 'direct', session: { title: 'x', kind: 'meeting' } });
    expect(res.status).toBe(400);
  });
});

describe('migration 095', () => {
  it('marks the sessions titled "Huddle with …" as huddles, and nothing else', async () => {
    const db = await pgliteDb();
    try {
      await migrate(db, { upTo: '083-slack-channels' });
      await db.query(`insert into spaces (org_id, id, name, created_at, kind, visibility) values ('org-default', 's', 'S', '2026-12-01T00:00:00Z', 'shared', 'private')`);
      const row = (id: string, title: string | null) => db.query(
        `insert into messages (id, space_id, author, body, search_text, posted_at, stream_offset, session_title) values ($1, 's', '{"memberId":"a","actingMode":"direct"}'::jsonb, 'b', 'b', '2026-12-01T00:00:00Z', $2, $3)`,
        [id, id.charCodeAt(0), title]);
      await row('h', 'Huddle with Atlas 3 pm');
      await row('p', 'Fix the huddle button');
      await row('n', null);
      await migrate(db);
      expect(await db.query('select id, session_kind from messages order by id')).toEqual([
        { id: 'h', session_kind: 'huddle' }, { id: 'n', session_kind: null }, { id: 'p', session_kind: null },
      ]);
    } finally { await db.close(); }
  });
});
