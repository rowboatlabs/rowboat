import type { Store } from '../../store.js';

// The looks people's own agents owe them (spec §8 Your Rowboat on the
// server, 2026-12-24, "Home" in rowboat). Arjun: "Home is your private space
// with it, and where its 15-minute look across your channels reports".
//
// A quarter of an hour after something is said in a space a person is in,
// where that person has a Home (Member.home), their agent reads what is new
// across all their spaces and tells them in Home what waits on them. It is
// the space agents' check-in (../space-agent/check-ins.ts) with a person in
// place of a space: one agent that reads what its person can read, where
// every channel's agent writing to every person does not hold for a channel
// of a hundred people.
//
// One row per person (migration 098). A message's own transaction makes the
// row of every such person in its space due (core/invocations.ts `said`),
// but its author's, and never sooner than a look already owed, so a burst
// across a person's spaces is one look, after it has settled. A tick reads
// the rows that are due and takes each in one statement, which clears
// `due_at` and sets the lock. So a person is looked for four times an hour at
// most, and on a quiet day never.
//
// How far the agent has read moves on only when a look ends well. One that
// fails is not tried again on its own: nobody waits on it, and a model that
// is failing would be asked every few minutes for nothing. The next thing
// said makes the person due again, and that look reads from where the failed
// one began.
//
// Every claim is one statement, so nothing here assumes one Harbor instance
// (spec §4 Running more than one instance).

/** How often due rows are read: a look a few seconds late is on time. */
const TICK_MS = 5_000;
/** The longest a look's turn may take; past it the turn is stopped. */
export const LOOK_TIMEOUT_MS = 10 * 60_000;
/** A row locked this long has lost its worker: the timeout, and room for the turn to stop. */
const STALE_AFTER_MS = LOOK_TIMEOUT_MS + 5 * 60_000;
/** Looks carried out at once by one worker. */
const MAX_RUNNING = 4;

/** What a look is handed: the stretch of time that is new. */
export interface LookInput {
  /** The agent has read up to here: what is new was said after it. */
  since: string;
  /** When the look was taken: what is said after it belongs to the next one. */
  upTo: string;
}

/** How a look ended. `nothing`: nothing new was said by anyone else, or its person has no Home any more, so no turn ran. */
export interface LookOutcome {
  status: 'completed' | 'nothing' | 'failed' | 'cancelled';
  turnId?: string;
  error?: string;
}

export class Looks {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private stopped = false;
  private readonly running = new Set<Promise<void>>();

  constructor(
    private readonly store: Store,
    /** Runs the person's agent's turn for the look. */
    private readonly look: (memberId: string, input: LookInput, signal: AbortSignal) => Promise<LookOutcome>,
    private readonly options: { tickMs?: number } = {},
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
      for (const due of await this.store.listDueLooks(new Date(now).toISOString(), lockedBefore, room)) {
        if (this.stopped) return;
        const lockedAt = new Date().toISOString();
        const taken = await this.store.claimLook({ memberId: due.memberId, expected: due.dueAt, lockedBefore, at: lockedAt });
        if (!taken) continue; // another worker's
        const done: Promise<void> = this.carryOut(due.memberId, lockedAt, taken.sinceAt)
          .catch((err) => console.log('[harbor] looks: a look failed unexpectedly', { memberId: due.memberId, error: (err as Error).message }))
          .finally(() => this.running.delete(done));
        this.running.add(done);
      }
    } catch (err) {
      console.log('[harbor] looks: tick failed', (err as Error).message);
    } finally {
      this.ticking = false;
    }
  }

  private async carryOut(memberId: string, lockedAt: string, since: string): Promise<void> {
    const settle = (readTo?: string) => this.store.settleLook({ memberId, lockedAt, ...(readTo !== undefined ? { readTo } : {}), at: new Date().toISOString() });
    try {
      // The lock's own time: what is said from here on makes the next look due, and is that one's to read.
      const upTo = lockedAt;
      let outcome: LookOutcome;
      try {
        outcome = await this.look(memberId, { since, upTo }, AbortSignal.timeout(LOOK_TIMEOUT_MS));
      } catch (err) {
        outcome = { status: 'failed', error: (err as Error).message };
      }
      if (outcome.status === 'completed' || outcome.status === 'nothing') return await settle(upTo);
      console.log('[harbor] looks: a look did not finish', { memberId, status: outcome.status, ...(outcome.error ? { error: outcome.error.slice(0, 300) } : {}) });
      await settle();
    } catch (err) {
      // The lock must not outlive the look: left, it would hold the person's next one back until it went stale.
      await settle().catch(() => undefined);
      throw err;
    }
  }
}
