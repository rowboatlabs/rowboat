import { afterEach, describe, expect, it } from 'vitest';
import type { CalendarEntry } from '@rowboat/spaces-protocol';

import { addDays, agendaDays, atOccurrence, dayLabel, inSpaces, itemTimes, landingOccurrence, noteCalendarEntries, orgCalendar, reconcileCalendarAcross, reconcileCalendarRange, resetCalendarStore, spaceCalendar, startOfDate } from './calendar';

// The list runs on the phone's clock; the tests pin it to UTC (vitest: TZ below).
process.env.TZ = 'UTC';

const entry = (extra: Partial<CalendarEntry> = {}): CalendarEntry =>
  ({ id: 'e', spaceId: 'S', title: 'Standup', allDay: false, start: '2026-12-14T09:00:00.000Z', timeZone: 'UTC', attendees: [], createdBy: { memberId: 'a' }, createdAt: '2026-12-10T00:00:00.000Z', ...extra }) as CalendarEntry;

const from = startOfDate('2026-12-12');
const to = startOfDate('2026-12-26');

afterEach(() => resetCalendarStore());

describe('the calendar list', () => {
  it('lists a repeat on each of its days, all-day first, then by time', () => {
    const daily = entry({ id: 'd', title: 'Standup', recurrence: { freq: 'daily', interval: 1 } });
    const offsite = entry({ id: 'o', title: 'Offsite', allDay: true, start: '2026-12-14', end: '2026-12-15' });
    const early = entry({ id: 'x', title: 'Early', start: '2026-12-14T07:30:00.000Z' });
    const days = agendaDays([daily, offsite, early], from, to);
    expect(days[0]!.day).toBe('2026-12-14');
    expect(days).toHaveLength(12);
    const monday = days.find((d) => d.day === '2026-12-14')!;
    expect(monday.items.map((i) => i.entry.title)).toEqual(['Offsite', 'Early', 'Standup']);
    // The two-day offsite shows on both its days.
    expect(days.find((d) => d.day === '2026-12-15')!.items[0]!.entry.title).toBe('Offsite');
  });

  it('keeps a cancelled event, marked, and orders the past newest first', () => {
    const gone = entry({ id: 'g', deletedAt: '2026-12-11T00:00:00.000Z' });
    const other = entry({ id: 'h', start: '2026-12-20T09:00:00.000Z' });
    const days = agendaDays([gone, other], from, to, true);
    expect(days.map((d) => d.day)).toEqual(['2026-12-20', '2026-12-14']);
    expect(days[1]!.items[0]!.cancelled).toBe(true);
  });

  it('says the times beside an occurrence', () => {
    const [day] = agendaDays([entry({ end: '2026-12-14T09:30:00.000Z' })], from, to);
    expect(itemTimes(day!.items[0]!)).toEqual({ top: '9 AM', bottom: '9:30 AM' });
    const [noEnd] = agendaDays([entry({ start: '2026-12-14T09:15:00.000Z' })], from, to);
    expect(itemTimes(noEnd!.items[0]!)).toEqual({ top: '9:15 AM' });
  });

  it('names days near today', () => {
    expect(dayLabel('2026-12-12', '2026-12-12')).toBe('Today');
    expect(dayLabel('2026-12-13', '2026-12-12')).toBe('Tomorrow');
    expect(dayLabel('2026-12-11', '2026-12-12')).toBe('Yesterday');
    expect(dayLabel('2026-12-16', '2026-12-12')).toBe('Wednesday, December 16');
    expect(dayLabel('2027-01-04', '2026-12-12')).toBe('Monday, January 4, 2027');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('opens a card on the next turn of its event, or the last one past', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    const weekly = entry({ recurrence: { freq: 'weekly', interval: 1 } });
    expect(landingOccurrence(weekly, now)?.start).toBe('2026-12-21T09:00:00.000Z');
    expect(landingOccurrence(entry(), now)?.start).toBe('2026-12-14T09:00:00.000Z');
    // One turn of a repeat, said as a one-off.
    const turn = atOccurrence(weekly, { start: '2026-12-21T09:00:00.000Z' });
    expect(turn.recurrence).toBeUndefined();
    expect(turn.start).toBe('2026-12-21T09:00:00.000Z');
  });

  it('drops what a range read left out, but not what came in after it was asked', () => {
    const gone = entry({ id: 'gone' });
    const live = entry({ id: 'live', createdAt: '2026-12-12T10:00:00.000Z' });
    const cancelled = entry({ id: 'cancelled', deletedAt: '2026-12-11T00:00:00.000Z' });
    noteCalendarEntries('org', [gone, live, cancelled]);
    reconcileCalendarRange('org', 'S', from, to, '2026-12-12T09:00:00.000Z', []);
    expect(spaceCalendar('org', 'S').map((e) => e.id).sort()).toEqual(['cancelled', 'live']);
    // Another space's entries are not this read's to judge.
    noteCalendarEntries('org', [entry({ id: 'elsewhere', spaceId: 'T' })]);
    reconcileCalendarRange('org', 'S', from, to, '2026-12-12T09:00:00.000Z', []);
    expect(spaceCalendar('org', 'T')).toHaveLength(1);
  });
});

// Activity's calendar across spaces (2026-12-22, #1777).
describe('the calendar across spaces', () => {
  it('drops what a read across spaces left out, only in the spaces it covered', () => {
    const gone = entry({ id: 'gone' });
    const goneToo = entry({ id: 'gone-too', spaceId: 'T' });
    const archived = entry({ id: 'archived', spaceId: 'A' });
    const answered = entry({ id: 'answered', spaceId: 'T' });
    noteCalendarEntries('org', [gone, goneToo, archived]);
    reconcileCalendarAcross('org', ['S', 'T'], from, to, '2026-12-12T09:00:00.000Z', [answered]);
    // An archived space's entry was not this read's to judge: Harbor leaves archived spaces out.
    expect(orgCalendar('org').map((e) => e.id).sort()).toEqual(['answered', 'archived']);
    expect(orgCalendar('another.org')).toEqual([]);
  });

  it('narrows to the spaces picked, and none picked is every space', () => {
    const list = [entry({ id: 'a', spaceId: 'S' }), entry({ id: 'b', spaceId: 'T' }), entry({ id: 'c', spaceId: 'U' })];
    expect(inSpaces(list, []).map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(inSpaces(list, ['T', 'U']).map((e) => e.id)).toEqual(['b', 'c']);
    expect(inSpaces(list, ['gone'])).toEqual([]);
  });
});
