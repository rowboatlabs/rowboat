// What the space agents' stored turns say about context (2026-12-17, "rowboat
// harness" in rowboat): prints the report in src/connectors/space-agent/context-report.ts
// for every turn in a database, or those created since a day. Read-only.
//
//   DATABASE_URL=postgres://… pnpm exec tsx scripts/space-agent-context.ts
//   DATABASE_URL=postgres://… SINCE=2026-12-01 pnpm exec tsx scripts/space-agent-context.ts
//
// A turn that no longer reads as one (a row of another shape) is counted and skipped.
import { reduceTurn, TurnEvent, type TurnState } from '@rowboat/agent-runtime/dist/turns.js';
import { contextReport } from '../src/connectors/space-agent/context-report.js';
import { postgresDb } from '../src/sql.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const since = process.env.SINCE ? new Date(process.env.SINCE).toISOString() : undefined;
if (since === undefined && process.env.SINCE) throw new Error('SINCE is not a date');

const db = postgresDb(url, { max: 2 });
try {
  // A turn's first event is its creation, which carries when.
  const ids = await db.query<{ org_id: string; turn_id: string }>(
    `select org_id, turn_id from space_agent_turns where seq = (select min(seq) from space_agent_turns s where s.org_id = space_agent_turns.org_id and s.turn_id = space_agent_turns.turn_id)
       and ($1::text is null or event->>'ts' >= $1) order by event->>'ts'`,
    [since ?? null],
  );
  const turns: TurnState[] = [];
  let unreadable = 0;
  for (const { org_id, turn_id } of ids) {
    const rows = await db.query<{ event: unknown }>('select event from space_agent_turns where org_id = $1 and turn_id = $2 order by seq', [org_id, turn_id]);
    try {
      turns.push(reduceTurn(rows.map((r) => TurnEvent.parse(r.event))));
    } catch {
      unreadable += 1;
    }
  }
  console.log(`Space agent turns${since ? ` since ${since.slice(0, 10)}` : ''}${unreadable ? ` (${unreadable} unreadable, skipped)` : ''}\n`);
  console.log(contextReport(turns));
} finally {
  await db.close();
}
