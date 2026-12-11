import { nextOccurrenceStart, type CalendarEntry } from '@rowboat/spaces-protocol';
import { ulid } from 'ulid';
import type { Store, StoredWakeUpRun, WakeUpRunStatus } from '../../store.js';

// The space agents' wake-ups (spec §8 The space agent, 2026-12-05, "space
// agent schedule" in rowboat; Arjun: "I should be able to ask the space agent
// to wake up everyday"). A calendar entry that `wakesSpaceAgent` starts a turn
// of its space's agent each time it starts, with nothing posted to start it.
//
// The machinery is the old web app's job rules (apps/rowboat PR #199;
// 2026-12-07, Ramnique: "Its fine if it appears on the calendar - but the
// underlying machinery should have the reliability of apps/rowboat"), in two
// stages that share nothing but the database:
//
// 1. Rules. Each wake-up entry has a rule row with the next start it is owed
//    (core/calendar.ts keeps it in the entry's own write). A tick reads the
//    rules that are due, an indexed read that costs nothing when none is, and
//    takes each in one statement: the rule moves on to its following start
//    only if it is still where this worker saw it, and the run for the start
//    it left is recorded with it. A rule can't be taken twice, and there is
//    no lock to leak; the old app locked the rule and released it, which a
//    worker that died in between left locked.
// 2. Runs. A run is one start that came due. A worker locks one, runs the
//    turn, and records how it ended. A run is the record a wake-up otherwise
//    lacks, having no invocation. It is Harbor's own bookkeeping: the
//    calendar tells none of it (2026-12-09, Arjun: "the calendar's job is not
//    to store the outcomes ... The wake-up is just like a notification that
//    calendar sends"). What people hear of is a run given up on, which the
//    agent says in the space, in fixed words: the model may be what failed.
//
// Nothing here assumes one Harbor instance: every claim is a single
// statement, so a second instance's worker shares the load safely (spec §4
// Running more than one instance).
//
// From the desktop's scheduler (apps/x core/schedule/utils.ts) comes the
// retry: a run that fails is tried again after a backoff, which the old web
// app did not do. A run whose worker went away mid-turn is not: it may have
// half-acted, as a mention's turn may (space-agent/index.ts boot).

/** How often rules and runs are read: a wake-up a few seconds late is on time. */
const TICK_MS = 5_000;
/** The most rules taken in one tick; a burst is worked off over the next ones. */
const RULES_PER_TICK = 100;
/**
 * How late a start may still be run, after Harbor was down over its time: a
 * morning's work is still worth doing at noon, and never twice in a day. A
 * rule is owed one start, so however many it missed, it runs once.
 */
const MAX_LATE_MS = 12 * 60 * 60_000;
/** Tries before a run is given up on, and the wait between them. */
const MAX_ATTEMPTS = 3;
const RETRY_AFTER_MS = 5 * 60_000;
/** The longest a turn may take; past it the turn is stopped and the run fails. */
export const WAKE_UP_TIMEOUT_MS = 30 * 60_000;
/** A run locked this long has lost its worker: the timeout, and room for the turn to stop. */
const STALE_AFTER_MS = WAKE_UP_TIMEOUT_MS + 5 * 60_000;
/** Runs carried out at once by one worker. */
const MAX_RUNNING = 4;

/** How one run's turn ended, as the agent's connector tells it. */
export interface WakeUpOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  turnId?: string;
  error?: string;
}

export interface WakeUpsOptions {
  tickMs?: number;
  /** For tests: the wait before a failed run is tried again. */
  retryAfterMs?: number;
}

export class WakeUps {
  private readonly workerId = ulid();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private stopped = false;
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly store: Store,
    /** Runs the agent's turn for the entry, or undefined when Harbor isn't running that agent now. */
    private readonly wake: (agentId: string, entry: CalendarEntry, signal: AbortSignal) => Promise<WakeUpOutcome> | undefined,
    /** Says in the space, as the agent, that a wake-up was given up on. */
    private readonly gaveUp: (agentId: string, entry: CalendarEntry, error: string) => Promise<void>,
    private readonly options: WakeUpsOptions = {},
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? TICK_MS);
    // At once, so what a restart ran over is caught up without waiting a tick.
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.allSettled([...this.running]);
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      await this.takeRules();
      const now = Date.now();
      const stale = await this.store.failStaleWakeUpRuns(new Date(now - STALE_AFTER_MS).toISOString(), 'Harbor restarted while this ran, so it may be half done.', new Date(now).toISOString());
      if (stale > 0) console.log('[harbor] wake-ups: ended runs that lost their worker', { count: stale });
      await this.takeRuns();
    } catch (err) {
      console.log('[harbor] wake-ups: tick failed', (err as Error).message);
    } finally {
      this.ticking = false;
    }
  }

  /** Stage 1: every due rule moves on to its following start, leaving a run for the one it was at. */
  private async takeRules(): Promise<void> {
    const now = new Date();
    const at = now.toISOString();
    for (const rule of await this.store.listDueWakeUps(at, RULES_PER_TICK)) {
      const entry = await this.store.getCalendarEntry(rule.spaceId, rule.entryId);
      if (!entry || entry.deletedAt || !entry.wakesSpaceAgent) {
        await this.store.deleteWakeUp(rule.spaceId, rule.entryId);
        continue;
      }
      // Too late to be worth running: the rule moves on and leaves no run.
      const late = now.getTime() - Date.parse(rule.nextRunAt) > MAX_LATE_MS;
      await this.store.advanceWakeUp({
        spaceId: rule.spaceId,
        entryId: rule.entryId,
        expected: rule.nextRunAt,
        next: nextOccurrenceStart(entry, now) ?? null,
        runId: late ? null : ulid(),
        at,
      });
    }
  }

  /** Stage 2: lock runs that are ready, up to what this worker carries at once. */
  private async takeRuns(): Promise<void> {
    while (!this.stopped && this.running.size < MAX_RUNNING) {
      const run = await this.store.claimWakeUpRun(this.workerId, new Date().toISOString());
      if (!run) return;
      const done: Promise<void> = this.carryOut(run)
        .catch((err) => console.log('[harbor] wake-ups: run failed unexpectedly', { id: run.id, error: (err as Error).message }))
        .finally(() => this.running.delete(done));
      this.running.add(done);
    }
  }

  private async carryOut(run: StoredWakeUpRun): Promise<void> {
    const settle = (status: WakeUpRunStatus, rest: { error?: string; turnId?: string; notBefore?: string } = {}) =>
      this.store.settleWakeUpRun(run.id, { status, ...rest }, new Date().toISOString());
    const [entry, space] = [await this.store.getCalendarEntry(run.spaceId, run.entryId), await this.store.getSpace(run.spaceId)];
    // What it was for is gone, or there is no one to run it: an archived space refuses every write.
    if (!entry || entry.deletedAt || !entry.wakesSpaceAgent) return settle('cancelled', { error: 'the calendar entry no longer wakes the agent' });
    if (!space?.agentId || space.archived) return settle('cancelled', { error: 'the space has no agent to wake' });

    let outcome: WakeUpOutcome;
    try {
      outcome = (await this.wake(space.agentId, entry, AbortSignal.timeout(WAKE_UP_TIMEOUT_MS))) ?? { status: 'failed', error: 'the space’s agent is not running on this server' };
    } catch (err) {
      outcome = { status: 'failed', error: (err as Error).message };
    }
    const turn = outcome.turnId ? { turnId: outcome.turnId } : {};
    if (outcome.status !== 'failed') return settle(outcome.status, turn);
    const error = (outcome.error ?? 'the turn failed').slice(0, 1000);
    console.log('[harbor] wake-ups: run failed', { id: run.id, entry: run.entryId, attempt: run.attempts, error });
    if (run.attempts >= MAX_ATTEMPTS) {
      await settle('failed', { error, ...turn });
      // Once, after the last try: one that recovers on a retry says nothing.
      await this.gaveUp(space.agentId, entry, error).catch((err) => console.log('[harbor] wake-ups: could not say a run failed', { id: run.id, error: (err as Error).message }));
      return;
    }
    // Pending again, tried after the backoff; its error stays to say why it waits.
    return settle('pending', { error, ...turn, notBefore: new Date(Date.now() + (this.options.retryAfterMs ?? RETRY_AFTER_MS)).toISOString() });
  }
}

/** What the agent says in the space when a wake-up was given up on: fixed words, no model. */
export function wakeUpFailedBody(entry: Pick<CalendarEntry, 'title'>, error: string): string {
  const title = entry.title.replace(/\s+/g, ' ').trim();
  return `I couldn’t run my scheduled wake-up “${title}” after ${MAX_ATTEMPTS} tries. ${error.replace(/\s+/g, ' ').trim()}`;
}
