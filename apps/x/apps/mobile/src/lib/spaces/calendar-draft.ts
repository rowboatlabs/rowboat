import { normalizeCalendarTimes, type CalendarEntry, type CalendarRecurrence } from '@rowboat/spaces-protocol';

import { localDate, startOfDate } from './calendar';

// The event form on the phone (2026-12-12, #1446; the desktop's
// calendar-event-dialog.tsx from #1437): what is being typed, held as the
// Dates the native pickers give, and what it asks Harbor for. A timed event
// may only start at a time (2026-11-30, "channel calendar"): the end waits,
// filled in, until "Add end time". An all-day event always has its last day.
// Harbor's own check (`normalizeCalendarTimes`) has the last word before a
// save; the words here are for the common slips, said as a person would.

export type RepeatChoice = 'none' | 'daily' | 'weekly' | 'weekdays' | 'monthly';

export interface EventDraft {
  title: string;
  description: string;
  allDay: boolean;
  /** When it starts; for an all-day event only the date counts. */
  start: Date;
  /** When it ends, or for an all-day event its last day. Kept while hidden, so Add end time brings it back. */
  end: Date;
  /** A timed event with an end; an all-day one always has its last day. */
  hasEnd: boolean;
  repeat: RepeatChoice;
  /** The last day a repeat may fall on; null repeats for ever. */
  until: Date | null;
  attendees: string[];
}

const HOUR = 3_600_000;
const WORKWEEK = [1, 2, 3, 4, 5];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** This phone's IANA zone, which a new event's times are meant in. */
export function phoneTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The next full hour after `now`, on `day` when given (a day picked in the list). */
export function nextHour(now = new Date(), day?: string): Date {
  const at = new Date(now);
  at.setHours(at.getHours() + 1, 0, 0, 0);
  if (day && day !== localDate(now)) {
    const on = startOfDate(day);
    on.setHours(9);
    return on;
  }
  return at;
}

/** A new event starting at `start`, with no end yet, for the one adding it. */
export function newDraft(start: Date, self: string | undefined): EventDraft {
  return { title: '', description: '', allDay: false, start, end: new Date(start.getTime() + HOUR), hasEnd: false, repeat: 'none', until: null, attendees: self ? [self] : [] };
}

function repeatOf(recurrence: CalendarRecurrence | undefined): RepeatChoice {
  if (!recurrence) return 'none';
  if (recurrence.freq === 'weekly') {
    const days = recurrence.weekdays ?? [];
    return days.length === 5 && WORKWEEK.every((d) => days.includes(d)) ? 'weekdays' : 'weekly';
  }
  return recurrence.freq;
}

/** A draft holding an entry as it stands, its times on this phone's clock. */
export function draftFromEntry(entry: CalendarEntry): EventDraft {
  const start = entry.allDay ? startOfDate(entry.start) : new Date(entry.start);
  const end = entry.allDay ? startOfDate(entry.end ?? entry.start) : entry.end ? new Date(entry.end) : new Date(start.getTime() + HOUR);
  if (entry.allDay) {
    start.setHours(9);
    end.setHours(10);
  }
  return {
    title: entry.title,
    description: entry.description ?? '',
    allDay: entry.allDay,
    start,
    end,
    hasEnd: entry.allDay || entry.end !== undefined,
    repeat: repeatOf(entry.recurrence),
    until: entry.recurrence?.until ? startOfDate(entry.recurrence.until) : null,
    attendees: [...entry.attendees],
  };
}

/** A new start keeps the event's length, as every calendar does. */
export function withStart(draft: EventDraft, start: Date): EventDraft {
  const end = new Date(draft.end.getTime() + (start.getTime() - draft.start.getTime()));
  return { ...draft, start, end };
}

/** Add end time: an hour after the start as it now stands, not as it was when the form opened. */
export function withEnd(draft: EventDraft): EventDraft {
  return { ...draft, hasEnd: true, end: draft.end > draft.start ? draft.end : new Date(draft.start.getTime() + HOUR) };
}

/** All day on: one day unless the end already names a later one. All day off: the start's day at the time it had. */
export function withAllDay(draft: EventDraft, allDay: boolean): EventDraft {
  if (!allDay) return { ...draft, allDay, ...(draft.end > draft.start ? {} : { end: new Date(draft.start.getTime() + HOUR) }) };
  return { ...draft, allDay, end: localDate(draft.end) < localDate(draft.start) ? draft.start : draft.end };
}

/** What the Repeat menu offers, named for the day the event starts on. */
export function repeatOptions(start: Date): { value: RepeatChoice; label: string }[] {
  return [
    { value: 'none', label: 'Never' },
    { value: 'daily', label: 'Every Day' },
    { value: 'weekly', label: `Every ${WEEKDAYS[start.getDay()]}` },
    { value: 'weekdays', label: 'Every Weekday' },
    { value: 'monthly', label: `Monthly on Day ${start.getDate()}` },
  ];
}

export type DraftTimes =
  | { ok: true; allDay: boolean; start: string; end: string | null; recurrence: CalendarRecurrence | null }
  | { ok: false; problem: string };

/**
 * What a draft asks Harbor for, or why it cannot be saved: `end` null for an
 * event that only starts at a time. `previous` keeps a repeat's own interval
 * and weekdays when its kind is unchanged, so an agent's "every 2 weeks on Mon
 * and Thu" survives a retitle on the phone.
 */
export function draftTimes(draft: EventDraft, previous?: CalendarEntry): DraftTimes {
  const startDate = localDate(draft.start);
  let start: string;
  let end: string | null;
  if (draft.allDay) {
    const last = localDate(draft.end);
    if (last < startDate) return { ok: false, problem: 'The event ends before it starts.' };
    start = startDate;
    end = last;
  } else {
    start = draft.start.toISOString();
    end = null;
    if (draft.hasEnd) {
      if (draft.end <= draft.start) return { ok: false, problem: 'The event ends before it starts.' };
      end = draft.end.toISOString();
    }
  }
  const until = draft.repeat !== 'none' && draft.until ? localDate(draft.until) : undefined;
  if (until && until < startDate) return { ok: false, problem: 'The repeat ends before the event starts.' };
  let recurrence: CalendarRecurrence | null = null;
  if (draft.repeat === 'weekdays') recurrence = { freq: 'weekly', interval: 1, weekdays: WORKWEEK, ...(until ? { until } : {}) };
  else if (draft.repeat !== 'none') {
    const kept = previous?.recurrence && repeatOf(previous.recurrence) === draft.repeat ? previous.recurrence : undefined;
    // Its weekdays too, unless the event now starts on a day they leave out: the menu says "Every Wednesday".
    const weekdays = kept?.weekdays?.includes(draft.start.getDay()) ? kept.weekdays : undefined;
    recurrence = { freq: draft.repeat, interval: kept?.interval ?? 1, ...(weekdays ? { weekdays } : {}), ...(until ? { until } : {}) };
  }
  const checked = normalizeCalendarTimes({ allDay: draft.allDay, start, ...(end ? { end } : {}), timeZone: previous?.timeZone ?? phoneTimeZone(), ...(recurrence ? { recurrence } : {}) });
  if (!checked.ok) return { ok: false, problem: `${checked.problem[0]!.toUpperCase()}${checked.problem.slice(1)}.` };
  return { ok: true, allDay: draft.allDay, start, end, recurrence };
}

/** Who saving will tell, in words, or nothing when it tells no one. */
export function tellLine(names: string[], spaceLabel: string, editing: boolean): string | undefined {
  if (names.length === 0) return undefined;
  const who = names.length <= 2 ? names.join(' and ') : `${names[0]}, ${names[1]} and ${names.length - 2} more`;
  return editing
    ? `${who} will get a message in ${spaceLabel} if the time changes or they are newly added. Nothing is sent when the event starts.`
    : `${who} will get a message in ${spaceLabel} about this event. Nothing is sent when the event starts.`;
}

/** Whether the form holds anything the person would lose by closing it. */
export function draftChanged(draft: EventDraft, initial: EventDraft): boolean {
  const times = (d: EventDraft) => JSON.stringify([d.allDay, d.start.getTime(), d.hasEnd && d.end.getTime(), d.repeat, d.until?.getTime() ?? null]);
  return draft.title !== initial.title || draft.description !== initial.description || times(draft) !== times(initial) || draft.attendees.join() !== initial.attendees.join();
}
