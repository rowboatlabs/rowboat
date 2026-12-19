import { describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS } from '../src/migrations.js';
import { PgStore } from '../src/pg-store.js';
import { pgliteDb } from '../src/sql-pglite.js';

// The migration ladder: fresh databases climb it from the bottom; databases
// from the pre-migration era (bootstrap-style schema, no schema_migrations
// table) adopt it by no-opping through 001. Every other suite exercises the
// runner implicitly via PgStore.init().

describe('schema migrations', () => {
  // The full ladder on PGlite takes seconds; the default 5s got too snug.
  it('applies all migrations to a fresh database and records them', { timeout: 20_000 }, async () => {
    const db = await pgliteDb();
    await migrate(db);
    const applied = await db.query<{ id: string }>('select id from schema_migrations order by id');
    expect(applied.map((r) => r.id)).toEqual(MIGRATIONS.map((m) => m.id).sort());
    // The 002 column exists.
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'members'`,
    );
    expect(cols.map((c) => c.column_name)).toContain('role');
    await db.close();
  });

  it('converts a pending email authorization into an unapproved suggestion and recovers its latest imported roster', async () => {
    const db = await pgliteDb();
    try {
      await migrate(db, { upTo: '081-slack-email-links' });
      const store = new PgStore(db);
      // Written as rows: the store writes today's columns (members.guest, migration 087), which 081 lacks.
      await db.query(`insert into members (org_id, id, display_name, role, kind) values ('org-default', 'admin', 'Admin', 'admin', 'human'), ('org-default', 'person', 'Person', 'member', 'human')`);
      const createdAt = '2026-12-01T00:00:00Z';
      // The space and its membership too, since 088 (spaces.reports_to, memberships.visiting_from).
      await db.query(`insert into spaces (org_id, id, name, created_at, kind, visibility) values ('org-default', 'space', 'Space', $1, 'shared', 'private')`, [createdAt]);
      await db.query(`insert into memberships (space_id, member_id, joined_at) values ('space', 'admin', $1)`, [createdAt]);
      await store.putSlackSource('admin', 'team.slack.com', 'C1', 'space');
      const seedJob = (id: string, status: string, memberIds: string[]) => db.query(
        'insert into slack_import_jobs (id,owner_id,dedupe_key,job) values ($1,$2,$1,$3::jsonb)',
        [id, 'admin', JSON.stringify({ updatedAt: id, channels: [{ spaceId: 'space', status, source: { memberIds } }] })]);
      await seedJob('1', 'imported', ['former']);
      await seedJob('2', 'imported', ['rostered']);
      await seedJob('3', 'skipped', ['former']);
      await db.query("insert into verified_profile_emails values ('org-default','person','p@example.org',1)");
      await db.query(`insert into slack_email_links(org_id,space_id,workspace,user_id,approved_by,email_hash,notify_on_match)
        values ('org-default','space','team.slack.com','former','admin',
          encode(sha256(convert_to('team.slack.com' || chr(10) || 'p@example.org','UTF8')),'hex'),true)`);
      await migrate(db);
      expect(await store.slackSuggestions('admin')).toMatchObject([{
        userId: 'former', memberId: 'person', onRoster: false, deactivated: null, dismissed: false,
      }]);
      expect(await store.onSlackRoster('space', 'team.slack.com', 'rostered')).toBe(true);
      expect(await store.getSlackProfileLink('space', 'team.slack.com', 'former')).toBeUndefined();
      expect(await store.getMembership('space', 'person')).toBeUndefined();
    } finally { await db.close(); }
  });

  it('backfills the latest add offset for existing reactions', async () => {
    const db = await pgliteDb();
    try {
      await migrate(db);
      await db.query(`alter table reactions drop column stream_offset`);
      await db.query(`delete from schema_migrations where id = '021-reaction-read-offsets'`);
      await db.query(`insert into spaces (id, name, created_at) values ('space', 'Space', '2026-09-15T10:00:00Z')`);
      const by = { memberId: 'reader', actingMode: 'direct' };
      await db.query(`insert into reactions (space_id, message_id, emoji, member_id, attribution, at)
        values ('space', 'message', '✅', 'reader', $1::jsonb, '2026-09-15T10:00:00Z')`, [JSON.stringify(by)]);
      for (const [offset, action] of [[11, 'added'], [12, 'removed'], [13, 'added']] as const) {
        await db.query(`insert into events (space_id, stream_offset, at, event) values ('space', $1, '2026-09-15T10:00:00Z', $2::jsonb)`,
          [offset, JSON.stringify({ type: 'reaction', action, reaction: { messageId: 'message', emoji: '✅', by } })]);
      }
      await migrate(db);
      const rows = await db.query<{ stream_offset: string | number }>('select stream_offset from reactions');
      expect(Number(rows[0]!.stream_offset)).toBe(13);
    } finally { await db.close(); }
  });

  it('preserves availability when upgrading an earlier availability test build', async () => {
    const db = await pgliteDb();
    try {
      await migrate(db);
      await db.query(`insert into members (id, display_name, role, availability) values ('test-person', 'Test person', 'member', '{"manualAway":true}'::jsonb)`);
      await db.query(`update schema_migrations set id = '060-member-availability' where id = '061-member-availability'`);
      await migrate(db);
      const members = await db.query<{ availability: unknown }>(`select availability from members where id = 'test-person'`);
      expect(members[0]!.availability).toEqual({ manualAway: true });
      const applied = await db.query(`select id from schema_migrations where id = '061-member-availability'`);
      expect(applied).toHaveLength(1);
    } finally { await db.close(); }
  });

  it('is idempotent — a second run applies nothing and changes nothing', async () => {
    const db = await pgliteDb();
    await migrate(db);
    const before = await db.query('select id, applied_at from schema_migrations order by id');
    await migrate(db);
    const after = await db.query('select id, applied_at from schema_migrations order by id');
    expect(after).toEqual(before);
    await db.close();
  });

  it('004 + 011 reinterpret the container world end to end: legacy conventions → one stream, pointer threads, annotation topics', { timeout: 20_000 }, async () => {
    const db = await pgliteDb();
    // A pre-004 database: schema through 003, data written under the client
    // conventions the ladder later promotes (004) and reinterprets (011).
    for (const m of MIGRATIONS.slice(0, 3)) for (const s of m.statements) await db.query(s);
    const by = '{"memberId":"ramnique","actingMode":"direct"}';
    const topic = (id: string, title: string, createdAt: string) =>
      db.query(
        `insert into topics (id, space_id, title, created_by, created_at, archived, last_activity_at, message_count)
         values ($1, 's1', $2, '${by}'::jsonb, $3, false, $3, 1)`,
        [id, title, createdAt],
      );
    const message = (id: string, topicId: string, body: string, offset: number) =>
      db.query(
        `insert into messages (id, space_id, topic_id, author, body, posted_at, stream_offset)
         values ($1, 's1', $2, '${by}'::jsonb, $3, '2026-08-20T10:0${offset}:00Z', $4)`,
        [id, topicId, body, offset],
      );
    // The legacy stream, a marker-anchored thread (pre-004 style, with the
    // machine COPY of the parent as its seed), a first-line-titled standalone
    // topic (an accident of the reply gesture), and an explicitly-renamed one.
    // Its space: 039 drops rows whose space does not exist (2026-10-13).
    await db.query(`insert into spaces (id, name, created_at) values ('s1', 'Roadboard', '2026-08-20T09:00:00Z')`);
    await topic('t-gen', 'messages', '2026-08-20T09:00:00Z');
    await topic('t-thread-a', 'The parent text', '2026-08-20T10:01:00Z');
    await topic('t-standalone', 'standalone opener', '2026-08-20T10:02:00Z');
    await topic('t-renamed', 'Decide: renamed goal', '2026-08-20T10:03:00Z');
    await message('msg-parent', 't-gen', 'The parent text', 1);
    await message('seed-a', 't-thread-a', 'The parent text\n\n<!-- rowboat:topic parent=msg:msg-parent by=ramnique at=x -->', 2);
    await message('reply-a1', 't-thread-a', 'first real reply', 3);
    await message('msg-s1', 't-standalone', 'standalone opener', 4);
    await message('reply-s1', 't-standalone', 'standalone reply', 5);
    await message('msg-r1', 't-renamed', 'original opener text', 6);
    await message('reply-r1', 't-renamed', 'renamed reply', 7);
    await message('msg-g2', 't-gen', 'hello world', 8);
    // The file those change-sets belong to: 007 backfills change_sets.asset_id
    // by path join, and 020 then binds it NOT NULL — an orphan row would refuse
    // the ladder, so the legacy world must be self-consistent.
    await db.query(`insert into assets (space_id, path, version, updated_at) values ('s1', 'roadmap.md', 1, '2026-08-20T11:00:00Z')`);
    await db.query(`insert into asset_versions (space_id, path, version, content) values ('s1', 'roadmap.md', 1, '# Roadmap')`);
    const changeSet = (id: string, reason: string | null, offset: number) =>
      db.query(
        `insert into change_sets (id, space_id, asset_path, base_version, result_version, attribution, reason, committed_at, stream_offset)
         values ($1, 's1', 'roadmap.md', 0, 1, '${by}'::jsonb, $2, '2026-08-20T11:00:00Z', $3)`,
        [id, reason, offset],
      );
    await changeSet('cs-suffixed', 'moved SSO to P1 · topic:t-thread-a', 9);
    await changeSet('cs-plain', 'just a reason', 10);

    await migrate(db);

    const store = new PgStore(db);
    // The stream = every root, at its original offset; replies never leak in.
    const stream = await store.listStream('s1');
    expect(stream.map((m) => m.id)).toEqual(['msg-parent', 'msg-s1', 'msg-r1', 'msg-g2']);
    // The anchored thread re-pointed at the real parent; the machine copy is gone.
    const thread = await store.listThread('s1', 'msg-parent');
    expect(thread.map((m) => m.id)).toEqual(['reply-a1']);
    expect(stream.find((m) => m.id === 'msg-parent')?.replyCount).toBe(1);
    expect(stream.find((m) => m.id === 'msg-parent')?.lastReplyAt).toBe('2026-08-20T10:03:00Z');
    expect((await store.listThread('s1', 'msg-s1')).map((m) => m.id)).toEqual(['reply-s1']);
    // Only the explicitly-renamed topic survives as an annotation row.
    const topics = await store.listTopics('s1', true);
    expect(topics).toHaveLength(1);
    expect(topics[0]).toMatchObject({ id: 't-renamed', rootMessageId: 'msg-r1', title: 'Decide: renamed goal', archived: false });
    // Provenance: the topic id became the thread's root (via 004's suffix parse).
    expect((await store.getChangeSet('s1', 'cs-suffixed'))?.threadRootId).toBe('msg-parent');
    expect((await store.getChangeSet('s1', 'cs-plain'))?.threadRootId).toBeUndefined();
    // 007 minted the file's id; 020 made it the change-set's wire lineage key
    // and stamped it into the stored `change` events (none here — the legacy
    // world predates the event log; the column binding is the assertion).
    const asset = await store.getLiveAssetByPath('s1', 'roadmap.md');
    expect(asset?.id).toBeTruthy();
    expect((await store.getChangeSet('s1', 'cs-plain'))?.assetId).toBe(asset!.id);
    const tables = await db.query<{ table_name: string }>(`select table_name from information_schema.tables where table_name = 'asset_redirects'`);
    expect(tables).toEqual([]);
    // The container key is gone from messages.
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'messages'`,
    );
    expect(cols.map((c) => c.column_name)).not.toContain('topic_id');
    expect(cols.map((c) => c.column_name)).toContain('thread_root');
    await db.close();
  });

  it('adopts a pre-migration-era database (existing tables, no ledger)', async () => {
    const db = await pgliteDb();
    // Simulate the bootstrap era: 001's objects exist, without the role
    // column, and there is no schema_migrations table.
    for (const statement of MIGRATIONS[0]!.statements) await db.query(statement);
    await db.query(`insert into members (id, display_name) values ('ramnique', 'Ramnique')`);

    await migrate(db);

    const applied = await db.query<{ id: string }>('select id from schema_migrations order by id');
    expect(applied.map((r) => r.id)).toEqual(MIGRATIONS.map((m) => m.id).sort());
    // The legacy row survived and picked up the role default via 002.
    const store = new PgStore(db);
    const member = await store.getMember('ramnique');
    expect(member).toEqual({ id: 'ramnique', displayName: 'Ramnique', role: 'admin', kind: 'human' });
    await db.close();
  });
});

describe('open-space migration', () => {
  it('keeps legacy spaces private and preserves membership/content, then enforces visibility constraints', async () => {
    const db = await pgliteDb();
    try {
      await db.query('create table schema_migrations (id text primary key, applied_at text not null)');
      // Everything before 023, as a database that predates it; later entries
      // (040's default-space CHECK) build on its column.
      for (const migration of MIGRATIONS.slice(0, MIGRATIONS.findIndex((m) => m.id === '023-open-spaces'))) {
        for (const statement of migration.statements) await db.query(statement);
        await db.query('insert into schema_migrations values ($1, $2)', [migration.id, '2026-09-22T00:00:00Z']);
      }
      await db.query(`insert into spaces (id, name, created_at, kind, direct_key) values
        ('legacy-shared', 'Legacy', '2026-09-22T00:00:00Z', 'shared', null),
        ('legacy-direct', 'Direct', '2026-09-22T00:00:00Z', 'direct', '["a","b"]')`);
      await db.query(`insert into memberships (space_id, member_id, joined_at) values ('legacy-shared', 'a', '2026-09-22T00:00:00Z')`);
      await db.query(`insert into events (space_id, stream_offset, at, event) values ('legacy-shared', 1, '2026-09-22T00:00:00Z', '{"legacy":"content"}')`);
      const memberships = await db.query('select * from memberships');
      const events = await db.query('select * from events');
      await migrate(db, { upTo: '061-member-availability' });
      expect(await db.query('select id, visibility from spaces order by id')).toEqual([
        { id: 'legacy-direct', visibility: 'private' }, { id: 'legacy-shared', visibility: 'private' },
      ]);
      expect(await db.query('select * from memberships')).toEqual(memberships);
      expect(await db.query('select * from events')).toEqual(events);
      await expect(db.query("update spaces set visibility = 'open' where id = 'legacy-direct'")).rejects.toThrow();
      await expect(db.query("update spaces set visibility = 'public' where id = 'legacy-shared'")).rejects.toThrow();
      await db.query("update spaces set visibility = 'open' where id = 'legacy-shared'");
      await migrate(db, { upTo: '061-member-availability' });
      expect(await db.query("select visibility from spaces where id = 'legacy-shared'")).toEqual([{ visibility: 'open' }]);
    } finally { await db.close(); }
  });
});

describe('Agent37 effort key migration', () => {
  it('moves an Agent37 agent’s Reasoning default to Effort, and leaves every other agent’s options alone', async () => {
    const db = await pgliteDb();
    try {
      await db.query('create table schema_migrations (id text primary key, applied_at text not null)');
      for (const migration of MIGRATIONS.filter((m) => m.id !== '035-agent37-effort-key')) {
        for (const statement of migration.statements) await db.query(statement);
        await db.query('insert into schema_migrations values ($1, $2)', [migration.id, '2026-10-07T00:00:00Z']);
      }
      await db.query(`insert into members (org_id, id, display_name, role, kind, agent_kind, agent_connection, agent_instance) values
        ('o', 'a37', 'Hermes', 'member', 'agent', 'hermes', 'agent37', 'inst1'),
        ('o', 'rpl', 'Claude', 'member', 'agent', 'claude-code', 'replicas', null)`);
      await db.query(`insert into agent_option_defaults (org_id, agent_id, data, set_by, set_at) values
        ('o', 'a37', '{"reasoning":"high"}', 'ramnique', '2026-10-07T00:00:00Z'),
        ('o', 'rpl', '{"reasoning":"x","environment":"env-api"}', 'ramnique', '2026-10-07T00:00:00Z')`);
      await migrate(db);
      expect(await db.query('select agent_id, data from agent_option_defaults order by agent_id')).toEqual([
        { agent_id: 'a37', data: { effort: 'high' } },
        { agent_id: 'rpl', data: { reasoning: 'x', environment: 'env-api' } },
      ]);
    } finally { await db.close(); }
  });
});

describe('Ro off by default (056)', () => {
  it('switches off every org that had Ro on, and a new row starts off', async () => {
    const db = await pgliteDb();
    try {
      await migrate(db, { upTo: '055-agent-hosting-requested-by' });
      // An org on from 053's default, as databases before 056 have it.
      await db.query(`insert into org_settings (org_id, jev_enabled, set_by, set_at) values ('o1', true, 'a', 'now')`);
      await db.query(`delete from schema_migrations where id = '056-org-settings-jev-off'`);
      await migrate(db, { upTo: '056-org-settings-jev-off' });
      await db.query(`insert into org_settings (org_id, set_by, set_at) values ('o2', 'a', 'now')`);
      const rows = await db.query<{ org_id: string; jev_enabled: boolean }>('select org_id, jev_enabled from org_settings order by org_id');
      expect(rows).toEqual([{ org_id: 'o1', jev_enabled: false }, { org_id: 'o2', jev_enabled: false }]);
    } finally { await db.close(); }
  });
});
