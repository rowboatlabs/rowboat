import { expandOccurrences, type CalendarEntry } from '@rowboat/spaces-protocol';
import type { Store } from '../../store.js';

// The space agents' wake-ups (spec §8 The space agent, 2026-12-05, "space
// agent schedule" in rowboat; Arjun: "I should be able to ask the space agent
// to wake up everyday"). A calendar entry that `wakesSpaceAgent` starts a turn
// of its space's agent each time it starts. This is the first thing in Harbor
// that runs on a schedule (spec §7 had rejected one), and only this agent
// gets it: Harbor runs its loop, so a turn can start with nothing posted.
//
// One scheduler per org, not a timer in each agent (Arjun: "shouldn't the
// harbor service look for events ... and just invoke agents where the
// schedule matches? why does it need to make a per agent database write?"):
// every space starts with an agent, so a timer each would be a read per space
// per tick, nearly all finding nothing. Here a tick is one read for the org,
// whatever its number of spaces, and an agent does nothing until it is
// started. Occurrences are computed, never stored (calendar.ts), so what is
// due is worked out here from the entries the read returns.

/** How often the org's wake-ups are read: a wake-up a few seconds late is on time. */
const TICK_MS = 5_000;
/**
 * How late a wake-up may still run after Harbor was down over its time: a
 * morning's work is still worth doing at noon, and never twice in a day.
 * An entry due more than once in that time runs once.
 */
const MAX_CATCH_UP_MS = 12 * 60 * 60_000;

export class WakeUps {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  /** How far the calendars have been read; from the store's mark on the first tick. */
  private through: number | undefined;

  constructor(
    private readonly store: Store,
    /** Starts the agent's turn for the entry; the agent's connector decides whether it can (connectors/host.ts). */
    private readonly wake: (agentId: string, entry: CalendarEntry) => void,
    private readonly options: { tickMs?: number } = {},
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? TICK_MS);
    // At once, so the wake-ups a restart ran over are caught up without waiting a tick.
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Starts what came due since the last tick. The mark is written when a
   * wake-up starts, not on every tick: nothing started since it was written,
   * so everything after it is still owed, and an idle org writes nothing.
   * It is written before anything runs: a turn that dies with Harbor is not
   * run again, as a mention's is not, since it may have half-acted.
   */
  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = Date.now();
      if (this.through === undefined) {
        const mark = await this.store.getWakeUpMark();
        // The first look owes nothing: only what starts from here on is a wake-up.
        if (!mark) await this.store.putWakeUpMark(new Date(now).toISOString());
        this.through = mark ? Date.parse(mark) : now;
      }
      const from = Math.max(this.through, now - MAX_CATCH_UP_MS);
      if (!(from < now)) return;
      // An entry with a length overlaps the range for as long as it lasts; a wake-up is owed only for a start inside it.
      const due = (await this.store.listWakeUpEntries()).filter(({ entry }) => !entry.allDay && expandOccurrences(entry, new Date(from), new Date(now)).some((o) => Date.parse(o.start) >= from));
      if (due.length > 0) await this.store.putWakeUpMark(new Date(now).toISOString());
      this.through = now;
      for (const { agentId, entry } of due) this.wake(agentId, entry);
    } catch (err) {
      console.log('[harbor] wake-ups: tick failed', (err as Error).message);
    } finally {
      this.ticking = false;
    }
  }
}
