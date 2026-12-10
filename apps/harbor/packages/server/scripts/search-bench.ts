// The org's search under load (2026-12-10, the "search" thread in rowboat).
// The suite runs on in-process Postgres with a handful of rows, where a bad
// plan cannot show. This seeds two orgs on real Postgres (SPACES spaces of
// MESSAGES messages each, the searcher a member of four in five of org A's
// spaces and of every space in org B), then times the queries a search box
// sends: a rare word, a common one, a one- and two-letter prefix (live typing),
// and filters alone. It prints the median of five runs per query, one space
// against the whole org, and the plan of the slowest org query.
//
//   docker run -d --name harbor-bench -e POSTGRES_PASSWORD=bench -e POSTGRES_DB=harbor -p 5499:5432 postgres:17
//   DATABASE_URL=postgres://postgres:bench@localhost:5499/harbor pnpm exec tsx scripts/search-bench.ts
//
// Seeding is skipped when org A already has its spaces; drop the database to reseed.
import { performance } from 'node:perf_hooks';
import { migrate } from '../src/migrations.js';
import { PgStore } from '../src/pg-store.js';
import { parseSearchQuery } from '../src/search.js';
import { postgresDb, type SqlDb } from '../src/sql.js';
import type { SearchScope } from '../src/store.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const SPACES = Number(process.env.SPACES ?? 500);
const MESSAGES = Number(process.env.MESSAGES ?? 2000);
const ORGS = ['org-bench-a', 'org-bench-b'];

const db = postgresDb(url);
let explaining = false;
const plans: string[] = [];
// The store's own SQL, explained when asked: the plan is of the query it really sends.
const traced: SqlDb = {
  ...db,
  query: async (text: string, params?: unknown[]) => {
    if (explaining) {
      const rows = await db.query<{ 'QUERY PLAN': string }>(`explain (analyze, buffers) ${text}`, params);
      plans.push(rows.map((r) => r['QUERY PLAN']).join('\n'));
    }
    return db.query(text, params);
  },
} as SqlDb;

await migrate(db);
const seeded = await db.query<{ n: string }>('select count(*) as n from spaces where org_id = $1', [ORGS[0]]);
if (Number(seeded[0]!.n) === 0) {
  const started = performance.now();
  for (const org of ORGS) {
    const tag = org.slice(-1);
    await db.query(
      `insert into spaces (id, name, created_at, org_id)
       select 'S${tag}' || lpad(i::text, 5, '0'), 'space ' || i, '2026-01-01T00:00:00.000Z', $1
       from generate_series(1, $2::int) i`,
      [org, SPACES],
    );
    await db.query(
      `insert into memberships (space_id, member_id, joined_at)
       select s.id, 'me', '2026-01-01T00:00:00.000Z' from spaces s
       where s.org_id = $1 and ($2 = 'b' or substr(s.id, 3)::int % 5 <> 0)`,
      [org, tag],
    );
    await db.query(
      `insert into memberships (space_id, member_id, joined_at)
       select s.id, 'u' || u, '2026-01-01T00:00:00.000Z' from spaces s, generate_series(1, 50) u
       where s.org_id = $1 and (substr(s.id, 3)::int + u) % 4 = 0`,
      [org],
    );
    // Words w1…w5000; every body has "the", one in ten "deploy", one in twenty a link,
    // and one in fifty thousand "zanzibar".
    await db.query(
      `insert into messages (id, space_id, author, body, posted_at, stream_offset, search_text)
       select id, space_id, author, body, posted_at, n, body from (
         select 'M' || s.id || '-' || n as id, s.id as space_id, n,
           jsonb_build_object('memberId', case when n % 7 = 0 then 'me' else 'u' || (n % 50) end, 'actingMode', 'direct') as author,
           concat_ws(' ', 'the', 'w' || (1 + floor(random() * 5000))::int, 'w' || (1 + floor(random() * 5000))::int,
             'w' || (1 + floor(random() * 5000))::int, 'w' || (1 + floor(random() * 5000))::int,
             case when random() < 0.1 then 'deploy' end,
             case when random() < 0.05 then 'https://example.com/x' end,
             case when random() < 0.00002 then 'zanzibar' end) as body,
           to_char(timestamp '2026-01-01' + n * interval '1 minute' + random() * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as posted_at
         from spaces s, generate_series(1, $2::int) n where s.org_id = $1) rows`,
      [org, MESSAGES],
    );
  }
  await db.exec('analyze');
  console.log(`seeded ${ORGS.length} orgs × ${SPACES} spaces × ${MESSAGES} messages in ${((performance.now() - started) / 1000).toFixed(0)}s`);
}

const store = new PgStore(traced, ORGS[0]);
const members = Array.from({ length: 50 }, (_, i) => ({ id: `u${i + 1}`, displayName: `User ${i + 1}`, role: 'member' as const, kind: 'human' as const }));
const queries = ['zanzibar', 'deploy', 'the', 'w', 'w1', 'deploy w12', 'from:me', 'has:link', 'from:me has:link'];
const scopes: Array<[string, SearchScope]> = [['one space', { spaceId: 'Sa00001' }], ['org', { memberId: 'me' }]];

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
let slowest = { ms: 0, raw: '' };
console.log(`query`.padEnd(20), ...scopes.map(([name]) => name.padStart(12)), 'hits (org)'.padStart(12));
for (const raw of queries) {
  const query = parseSearchQuery(raw, members, 'me');
  const cells: string[] = [];
  let hits = 0;
  for (const [name, scope] of scopes) {
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t = performance.now();
      const rows = await store.searchMessages(scope, query, 11);
      times.push(performance.now() - t);
      hits = rows.length;
    }
    const ms = median(times);
    if (name === 'org' && ms > slowest.ms) slowest = { ms, raw };
    cells.push(`${ms.toFixed(1)} ms`.padStart(12));
  }
  console.log(raw.padEnd(20), ...cells, String(hits).padStart(12));
}

explaining = true;
await store.searchMessages({ memberId: 'me' }, parseSearchQuery(slowest.raw, members, 'me'), 11);
explaining = false;
console.log(`\nplan for "${slowest.raw}" over the org:\n${plans[0]}`);
await db.close();
