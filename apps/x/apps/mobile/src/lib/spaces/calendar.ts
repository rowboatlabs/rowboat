import { useSyncExternalStore } from 'react';
import { describeCalendarWhen, describeRecurrence, expandOccurrences, type CalendarEntry, type CalendarOccurrence } from '@rowboat/spaces-protocol';

// Calendar events on the phone (2026-12-10, desktop #1437's phone follow-up):
// the card on the message Harbor posted for an event. The card shows the
// event as it stands: a `calendar_entry` frame moves or cancels it, so a card
// posted last week shows today's time. Entries are held per org, the newest
// copy of each winning, as the task cards' store does.
//
// The space's Calendar screen (2026-12-12, #1446) reads the same store, so a
// card and the list beside it never disagree: range reads, write answers and
// `calendar_entry` frames all fold in here. Occurrences are never stored; the
// list computes them with the protocol's `expandOccurrences`, the function
// Harbor answers a range with.

const byOrg = new Map<string, Map<string, CalendarEntry>>();
const listeners = new Set<() => void>();
/** Moves on with every change, so a screen drawing several orgs' calendars at once knows to look again. */
let storeVersion = 0;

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
  changed();
}

function changed(): void {
  storeVersion += 1;
  spaceSnapshots.clear();
  for (const l of listeners) l();
}

/**
 * What a range read says about the store: the entries it answered fold in,
 * and an entry the store still has in that range which the read left out was
 * deleted while this phone wasn't listening, so it goes. Anything stamped
 * after the read was asked for stays: it arrived live meanwhile. A cancelled
 * entry the store knows of stays too, so the list can say it was cancelled.
 */
export function reconcileCalendarRange(org: string, space: string, from: Date, to: Date, askedAt: string, entries: readonly CalendarEntry[]): void {
  reconcileCalendarAcross(org, [space], from, to, askedAt, entries);
}

/**
 * The same for a read across spaces (harbor allCalendarEntries, #1776): only
 * the spaces it answered for can have lost an entry, so an entry of a space
 * it did not cover (one archived, or left) stays as the store has it.
 */
export function reconcileCalendarAcross(org: string, spaces: Iterable<string>, from: Date, to: Date, askedAt: string, entries: readonly CalendarEntry[]): void {
  noteCalendarEntries(org, entries);
  const known = byOrg.get(org);
  if (!known) return;
  const covered = new Set(spaces);
  const answered = new Set(entries.map((e) => e.id));
  let dropped = false;
  for (const entry of [...known.values()]) {
    if (!covered.has(entry.spaceId) || entry.deletedAt || answered.has(entry.id) || stamp(entry) >= askedAt) continue;
    if (expandOccurrences(entry, from, to, 1).length === 0) continue;
    known.delete(entry.id);
    dropped = true;
  }
  if (dropped) changed();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

const spaceSnapshots = new Map<string, CalendarEntry[]>();
const NONE: CalendarEntry[] = [];

/** Every entry of a space the store knows, outside React. */
export function spaceCalendar(org: string, space: string): CalendarEntry[] {
  const key = `${org}/${space}`;
  let list = spaceSnapshots.get(key);
  if (!list) {
    list = [...(byOrg.get(org)?.values() ?? [])].filter((e) => e.spaceId === space);
    if (list.length === 0) list = NONE;
    spaceSnapshots.set(key, list);
  }
  return list;
}

/** Every entry of a space the store knows, cancelled ones included. */
export function useSpaceCalendar(org: string, space: string): CalendarEntry[] {
  return useSyncExternalStore(subscribe, () => spaceCalendar(org, space));
}

/** Every entry of the org the store knows, in any space, cancelled ones included. */
export function orgCalendar(org: string): CalendarEntry[] {
  return [...(byOrg.get(org)?.values() ?? [])];
}

/** Moves on with every change to the calendar store, in any org: read `orgCalendar` beside it. */
export function useCalendarStoreVersion(): number {
  return useSyncExternalStore(subscribe, () => storeVersion);
}

/** The entries in the spaces chosen; none chosen is every space (the desktop's Spaces menu on the Activity calendar, #1776). */
export function inSpaces<E extends Pick<CalendarEntry, 'spaceId'>>(entries: readonly E[], chosen: readonly string[]): E[] {
  if (chosen.length === 0) return [...entries];
  const wanted = new Set(chosen);
  return entries.filter((e) => wanted.has(e.spaceId));
}

/** One entry by id, as the store has it now. */
export function useCalendarEntryById(org: string, id: string): CalendarEntry | undefined {
  return useSyncExternalStore(subscribe, () => byOrg.get(org)?.get(id));
}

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

// --- the list ------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, '0');
/** A Date's own calendar date on this phone's clock, YYYY-MM-DD. */
export const localDate = (at: Date): string => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
/** Midnight on this phone's clock starting the date (YYYY-MM-DD). */
export const startOfDate = (date: string): Date => new Date(`${date}T00:00:00`);
/** The date `days` after this one, on the calendar. */
export function addDays(date: string, days: number): string {
  const at = startOfDate(date);
  at.setDate(at.getDate() + days);
  return localDate(at);
}

/** One time an entry happens, on one day of the list. */
export interface AgendaItem {
  /** Unique per occurrence and day: a multi-day event shows on each of its days. */
  key: string;
  entry: CalendarEntry;
  occurrence: CalendarOccurrence;
  /** The day it is listed under, on this phone's clock. */
  day: string;
  cancelled: boolean;
}
export interface AgendaDay {
  day: string;
  items: AgendaItem[];
}

/**
 * The occurrences of a space's entries in [from, to), by day on this phone's
 * clock: the list the Calendar screen draws. A cancelled entry keeps its
 * place, marked, so a reader sees it was called off rather than gone. An
 * all-day event shows on each of its days; a timed one on the day it starts,
 * or the first day of the range when it started before. All-day first in a
 * day, then by time. `newestFirst` orders the days for looking back.
 */
export function agendaDays(entries: readonly CalendarEntry[], from: Date, to: Date, newestFirst = false): AgendaDay[] {
  const first = localDate(from);
  const last = localDate(new Date(to.getTime() - 1));
  const byDay = new Map<string, AgendaItem[]>();
  const put = (item: AgendaItem) => {
    const list = byDay.get(item.day);
    if (list) list.push(item);
    else byDay.set(item.day, [item]);
  };
  for (const entry of entries) {
    for (const occurrence of expandOccurrences(entry, from, to)) {
      const cancelled = entry.deletedAt !== undefined;
      if (entry.allDay) {
        const end = occurrence.end ?? occurrence.start;
        for (let day = occurrence.start < first ? first : occurrence.start; day <= end && day <= last; day = addDays(day, 1)) {
          put({ key: `${entry.id}@${occurrence.start}/${day}`, entry, occurrence, day, cancelled });
        }
      } else {
        const day = localDate(new Date(occurrence.start));
        put({ key: `${entry.id}@${occurrence.start}`, entry, occurrence, day: day < first ? first : day, cancelled });
      }
    }
  }
  const order = (a: AgendaItem, b: AgendaItem) =>
    Number(b.entry.allDay) - Number(a.entry.allDay) ||
    (a.entry.allDay ? 0 : Date.parse(a.occurrence.start) - Date.parse(b.occurrence.start)) ||
    a.entry.title.localeCompare(b.entry.title);
  const days = [...byDay.entries()].map(([day, items]) => ({ day, items: items.sort(order) }));
  return days.sort((a, b) => (newestFirst ? b.day.localeCompare(a.day) : a.day.localeCompare(b.day)));
}

/** "Today", "Tomorrow", "Yesterday", or "Monday, December 14" (with the year when it isn't this one). */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  if (day === addDays(today, -1)) return 'Yesterday';
  return startOfDate(day).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}

/** "9:00 AM", or "9 AM" on the hour, as a calendar list has room for. */
export function shortTime(at: Date): string {
  return at.toLocaleTimeString('en-US', { hour: 'numeric', ...(at.getMinutes() ? { minute: '2-digit' } : {}) }).replace(/\u202f/g, ' ');
}

/** An occurrence's times beside its title in the list: its start and, below, its end. */
export function itemTimes(item: AgendaItem): { top: string; bottom?: string } {
  if (item.entry.allDay) return { top: 'all-day' };
  const start = new Date(item.occurrence.start);
  if (!item.occurrence.end) return { top: shortTime(start) };
  const end = new Date(item.occurrence.end);
  // A timed event that runs past midnight says on which day it ends, or where it is listed after its first day.
  const startsHere = localDate(start) === item.day;
  const endsHere = localDate(end) === item.day;
  return {
    top: startsHere ? shortTime(start) : 'until',
    bottom: endsHere ? shortTime(end) : `${end.toLocaleDateString('en-US', { weekday: 'short' })} ${shortTime(end)}`,
  };
}

/** The entry with one occurrence's times, to say when that turn of a repeat is. */
export function atOccurrence(entry: CalendarEntry, occurrence: Pick<CalendarOccurrence, 'start' | 'end'>): CalendarEntry {
  const copy: CalendarEntry = { ...entry, start: occurrence.start };
  delete copy.recurrence;
  if (occurrence.end) copy.end = occurrence.end;
  else delete copy.end;
  return copy;
}

/**
 * The turn of an entry the calendar opens on from its card: the next one from
 * the start of today, or the last before it when it has no more.
 */
export function landingOccurrence(entry: CalendarEntry, now = new Date()): CalendarOccurrence | undefined {
  const today = startOfDate(localDate(now));
  const ahead = expandOccurrences(entry, today, new Date(today.getTime() + 400 * 86_400_000), 1)[0];
  if (ahead) return ahead;
  const first = entry.allDay ? startOfDate(entry.start) : new Date(entry.start);
  const behind = expandOccurrences(entry, new Date(Math.min(first.getTime(), today.getTime() - 86_400_000)), today);
  return behind[behind.length - 1];
}

/** Tests only. */
export function resetCalendarStore(): void {
  storeVersion += 1;
  byOrg.clear();
  spaceSnapshots.clear();
}
