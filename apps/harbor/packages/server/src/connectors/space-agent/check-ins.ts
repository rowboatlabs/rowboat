import type { Store } from '../../store.js';

// The space agents' check-ins (spec §8 The space agent, 2026-12-24, "Home"
// in rowboat). Arjun: "maybe the agent should wake up every 15 minutes ...
// when there is any activity in the channel", of screening each one first:
// "let's start with the simpler one", and of where: "add a toggle called
// proactive, use that to enable the 15 minute thing".
//
// A quarter of an hour after something is said in a space whose own agent is
// proactive (Space.agentProactive), the agent looks at what is new and does
// what it finds needs doing. Where people there have a Home (spec §5 Home)
// it also tells them, in their Homes, what happened and what waits on them.
// It is a turn nobody asked for, like a wake-up (wake-ups.ts).
//
// One row per space (migration 096). The message's own transaction makes it
// due (core/space-agent.ts `said`): only where the space's agent is
// proactive and is not the author, and never sooner than a check
// already owed, so a burst of messages is one look, after it has settled. A
// tick reads the rows that are due and takes each in one statement, which
// clears `due_at` and sets the lock. What is said while the agent looks
// makes the row due again, a quarter of an hour on, and the lock keeps that
// one waiting if this one is still going. So a busy space is looked at four
// times an hour at most, and a quiet one never.
//
// How far the agent has read moves on only when a check ends well. One that
// fails is not tried again on its own: it has nobody waiting on it, and a
// model that is failing would be asked every few minutes for nothing. The
// next thing said makes the space due again, and that check reads from
// where the failed one began. A check Harbor went down under is the same:
// its lock is passed over once it is stale.
//
// Every claim is one statement, so nothing here assumes one Harbor instance
// (spec §4 Running more than one instance).

/** How often due rows are read: a check a few seconds late is on time. */
const TICK_MS = 5_000;
/** The longest a check's turn may take; past it the turn is stopped. */
export const CHECK_IN_TIMEOUT_MS = 10 * 60_000;
/** A row locked this long has lost its worker: the timeout, and room for the turn to stop. */
const STALE_AFTER_MS = CHECK_IN_TIMEOUT_MS + 5 * 60_000;
/** Checks carried out at once by one worker. */
const MAX_RUNNING = 4;

/** What a check is handed: the space, the stretch of its log that is new, and the Homes of the people there, if any have one. */
export interface CheckInInput {
  spaceId: string;
  /** The agent has read up to here: what is new has a higher offset. */
  since: number;
  /** The head of the log when the check was taken: what is said after it belongs to the next one. */
  upTo: number;
  homes: Array<{ spaceId: string; ownerId: string }>;
}

/** How a check ended, as the agent's connector tells it. `nothing`: no one else had said anything, so no turn ran. */
export interface CheckInOutcome {
  status: 'completed' | 'nothing' | 'failed' | 'cancelled';
  turnId?: string;
  error?: string;
}

export interface CheckInsOptions {
  tickMs?: number;
}

export class CheckIns {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private stopped = false;
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly store: Store,
    /** The Homes of the people in a space, each with the space's agent in it (core/home.ts `forCheckIn`). */
    private readonly homes: (spaceId: string) => Promise<Array<{ spaceId: string; ownerId: string }>>,
    /** Runs the agent's turn for the check, or undefined when Harbor isn't running that agent now. */
    private readonly check: (agentId: string, input: CheckInInput, signal: AbortSignal) => Promise<CheckInOutcome> | undefined,
    private readonly options: CheckInsOptions = {},
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? TICK_MS);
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
      const room = MAX_RUNNING - this.running.size;
      if (room <= 0) return;
      const now = Date.now();
      const lockedBefore = new Date(now - STALE_AFTER_MS).toISOString();
      for (const due of await this.store.listDueCheckIns(new Date(now).toISOString(), lockedBefore, room)) {
        if (this.stopped) return;
        const lockedAt = new Date().toISOString();
        const taken = await this.store.claimCheckIn({ spaceId: due.spaceId, expected: due.dueAt, lockedBefore, at: lockedAt });
        if (!taken) continue; // another worker's
        const done: Promise<void> = this.carryOut(due.spaceId, lockedAt, taken.sinceOffset)
          .catch((err) => console.log('[harbor] check-ins: a check failed unexpectedly', { spaceId: due.spaceId, error: (err as Error).message }))
          .finally(() => this.running.delete(done));
        this.running.add(done);
      }
    } catch (err) {
      console.log('[harbor] check-ins: tick failed', (err as Error).message);
    } finally {
      this.ticking = false;
    }
  }

  private async carryOut(spaceId: string, lockedAt: string, since: number): Promise<void> {
    const settle = (readTo?: number) => this.store.settleCheckIn({ spaceId, lockedAt, ...(readTo !== undefined ? { readTo } : {}), at: new Date().toISOString() });
    try {
      const space = await this.store.getSpace(spaceId);
      const upTo = await this.store.head(spaceId);
      // No one to look: what was said is not kept for a later one. The same for an agent
      // made to stop looking (Space.agentProactive turned off) while a look was owed.
      if (!space?.agentId || !space.agentProactive || space.archived) return await settle(upTo);
      const homes = await this.homes(spaceId);

      let outcome: CheckInOutcome;
      try {
        outcome = (await this.check(space.agentId, { spaceId, since, upTo, homes }, AbortSignal.timeout(CHECK_IN_TIMEOUT_MS))) ?? { status: 'failed', error: 'the space’s agent is not running on this server' };
      } catch (err) {
        outcome = { status: 'failed', error: (err as Error).message };
      }
      if (outcome.status === 'completed' || outcome.status === 'nothing') return await settle(upTo);
      console.log('[harbor] check-ins: a check did not finish', { spaceId, status: outcome.status, ...(outcome.error ? { error: outcome.error.slice(0, 300) } : {}) });
      await settle();
    } catch (err) {
      // The lock must not outlive the check: left, it would hold the space's next one back until it went stale.
      await settle().catch(() => undefined);
      throw err;
    }
  }
}
