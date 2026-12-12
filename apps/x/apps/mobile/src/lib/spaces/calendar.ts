import { useSyncExternalStore } from 'react';
import { describeCalendarWhen, describeRecurrence, type CalendarEntry } from '@rowboat/spaces-protocol';

// Calendar events on the phone (2026-12-10, desktop #1437's phone follow-up):
// the card on the message Harbor posted for an event. The card shows the
// event as it stands: a `calendar_entry` frame moves or cancels it, so a card
// posted last week shows today's time. Entries are held per org, the newest
// copy of each winning, as the task cards' store does.

const byOrg = new Map<string, Map<string, CalendarEntry>>();
const listeners = new Set<() => void>();

const stamp = (e: CalendarEntry) => e.deletedAt ?? e.updatedAt ?? e.createdAt;

/** Whichever copy is newer; a cancellation stands. */
export function newerEntry(a: CalendarEntry, b: CalendarEntry): CalendarEntry {
  if (a.deletedAt && !b.deletedAt) return a;
  if (b.deletedAt && !a.deletedAt) return b;
  return stamp(b) > stamp(a) ? b : a;
}

/** Fold entries in, from a live `calendar_entry` frame or a message's card. */
export function noteCalendarEntries(org: string, entries: readonly CalendarEntry[]): void {
  const known = byOrg.get(org) ?? new Map<string, CalendarEntry>();
  let touched = false;
  for (const entry of entries) {
    const current = known.get(entry.id);
    const next = current ? newerEntry(current, entry) : entry;
    if (next === current) continue;
    known.set(entry.id, next);
    touched = true;
  }
  if (!touched) return;
  byOrg.set(org, known);
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/**
 * The entry as it stands, given the copy a message carries. The store's copy
 * is the snapshot itself: read beside the hook instead, the React Compiler
 * kept the first read, and a moved event's card never changed (seen in the
 * simulator, 2026-12-10).
 */
export function useCalendarEntry(org: string, posted: CalendarEntry): CalendarEntry {
  const known = useSyncExternalStore(subscribe, () => byOrg.get(org)?.get(posted.id));
  return known ? newerEntry(known, posted) : posted;
}

/** The event's time in words, on the reader's clock; its repeat has a line of its own. */
export function eventWhen(entry: CalendarEntry, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  return describeCalendarWhen({ allDay: entry.allDay, start: entry.start, ...(entry.end ? { end: entry.end } : {}), timeZone: entry.timeZone }, { timeZone });
}

/** "Repeats every week on Monday", or nothing for a one-off. */
export function eventRepeats(entry: CalendarEntry): string | undefined {
  return describeRecurrence(entry);
}

/** The day it first falls on, on the reader's clock: an all-day date is a calendar day, not an instant. */
export function firstDay(entry: CalendarEntry): Date {
  return entry.allDay ? new Date(`${entry.start}T12:00:00`) : new Date(entry.start);
}

/** Tests only. */
export function resetCalendarStore(): void {
  byOrg.clear();
}
