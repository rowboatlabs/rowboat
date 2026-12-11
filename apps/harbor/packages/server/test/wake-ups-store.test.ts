import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PgStore } from '../src/pg-store.js';
import type { SqlDb } from '../src/sql.js';
import { freshStore } from './helpers.js';

// The claims a wake-up's reliability rests on (migration 078, 2026-12-07;
// the old web app's job rules, apps/rowboat PR #199): a rule is taken once
// however many workers see it due, a start is one run, a run is locked by one
// worker, and one entry never runs twice at once. Asked of the store itself,
// since the suite's in-process Postgres has one connection and two workers
// here are two callers in turn.

let db: SqlDb;
let store: PgStore;
const T0 = '2027-01-04T09:00:00.000Z';
const T1 = '2027-01-05T09:00:00.000Z';
const NOW = '2027-01-04T09:00:03.000Z';
const runs = () => db.query<{ id: string; status: string; attempts: number; worker_id: string | null; error: string | null }>('select id, status, attempts, worker_id, error from space_agent_wake_runs order by id');

beforeAll(async () => {
  ({ db, store } = await freshStore());
  await db.query(`insert into spaces (org_id, id, name, created_at, agent_id) values ('org-default', 's1', 'One', $1, 'agent-1'), ('org-default', 's2', 'No agent', $1, null)`, [T0]);
  await store.putWakeUp('s1', 'e1', T0, T0);
  await store.putWakeUp('s1', 'later', T1, T0);
  await store.putWakeUp('s2', 'e2', T0, T0);
});

afterAll(async () => {
  await db.close();
});

describe('wake-up rules', () => {
  it('only what is due is read, and only where there is an agent to wake', async () => {
    expect(await store.listDueWakeUps(NOW, 10)).toEqual([{ spaceId: 's1', entryId: 'e1', nextRunAt: T0 }]);
  });

  it('a rule is taken once: the second worker to see it due takes nothing and leaves no second run', async () => {
    const take = (runId: string) => store.advanceWakeUp({ spaceId: 's1', entryId: 'e1', expected: T0, next: T1, runId, at: NOW });
    expect(await take('run-a')).toBe(true);
    expect(await take('run-b')).toBe(false);
    expect((await runs()).map((r) => r.id)).toEqual(['run-a']);
    expect(await store.listDueWakeUps(NOW, 10)).toEqual([]);
    expect((await store.listWakeUpStates('s1', ['e1'])).get('e1')).toMatchObject({ nextRunAt: T1, lastRun: { scheduledFor: T0, status: 'pending' } });
  });

  it('a start is one run, even if its rule were put back', async () => {
    await store.putWakeUp('s1', 'e1', T0, NOW);
    expect(await store.advanceWakeUp({ spaceId: 's1', entryId: 'e1', expected: T0, next: T1, runId: 'run-c', at: NOW })).toBe(true);
    expect((await runs()).map((r) => r.id)).toEqual(['run-a']);
  });

  it('a rule taken too late moves on and leaves no run', async () => {
    expect(await store.advanceWakeUp({ spaceId: 's1', entryId: 'later', expected: T1, next: null, runId: null, at: NOW })).toBe(true);
    expect((await runs()).map((r) => r.id)).toEqual(['run-a']);
    expect((await store.listWakeUpStates('s1', ['later'])).get('later')).toEqual({});
  });
});

describe('wake-up runs', () => {
  it('a run is locked by one worker, and its entry runs nothing else meanwhile', async () => {
    expect(await store.claimWakeUpRun('w1', NOW)).toMatchObject({ id: 'run-a', spaceId: 's1', entryId: 'e1', scheduledFor: T0, attempts: 1 });
    expect(await store.claimWakeUpRun('w2', NOW)).toBeUndefined();
    // The entry's next start comes due while the first still runs: recorded, and left waiting.
    await store.advanceWakeUp({ spaceId: 's1', entryId: 'e1', expected: T1, next: null, runId: 'run-d', at: NOW });
    expect(await store.claimWakeUpRun('w2', NOW)).toBeUndefined();
  });

  it('a failed run goes back to pending from a later time, and is not taken before it', async () => {
    await store.settleWakeUpRun('run-a', { status: 'pending', error: 'model down', notBefore: '2027-01-04T09:05:03.000Z' }, NOW);
    expect((await runs()).find((r) => r.id === 'run-a')).toMatchObject({ status: 'pending', worker_id: null, error: 'model down' });
    // The other start is free to run now; the retry waits out its backoff.
    expect(await store.claimWakeUpRun('w2', NOW)).toMatchObject({ id: 'run-d' });
    await store.settleWakeUpRun('run-d', { status: 'completed', turnId: 't1' }, NOW);
    expect(await store.claimWakeUpRun('w2', NOW)).toBeUndefined();
    expect(await store.claimWakeUpRun('w2', '2027-01-04T09:05:04.000Z')).toMatchObject({ id: 'run-a', attempts: 2 });
  });

  it('a run whose worker went away is ended, not run again', async () => {
    expect(await store.failStaleWakeUpRuns('2027-01-04T09:00:00.000Z', 'lost', NOW)).toBe(0);
    expect(await store.failStaleWakeUpRuns('2027-01-04T10:00:00.000Z', 'lost', NOW)).toBe(1);
    expect((await runs()).find((r) => r.id === 'run-a')).toMatchObject({ status: 'failed', error: 'lost', worker_id: null });
    expect(await store.claimWakeUpRun('w3', '2027-01-04T11:00:00.000Z')).toBeUndefined();
  });

  it('deleting the rule takes its waiting runs with it and keeps the ones that ran', async () => {
    const T2 = '2027-01-06T09:00:00.000Z';
    await store.putWakeUp('s1', 'e1', T2, NOW);
    await store.advanceWakeUp({ spaceId: 's1', entryId: 'e1', expected: T2, next: null, runId: 'run-e', at: T2 });
    expect((await runs()).map((r) => r.id)).toContain('run-e');
    await store.deleteWakeUp('s1', 'e1');
    expect((await runs()).map((r) => r.id).sort()).toEqual(['run-a', 'run-d']);
  });
});
