import { describe, expect, it } from 'vitest';
import type { CalendarEntry } from '@rowboat/spaces-protocol';

import { draftChanged, draftFromEntry, draftTimes, newDraft, nextHour, repeatOptions, tellLine, withAllDay, withEnd, withStart } from './calendar-draft';

process.env.TZ = 'UTC';

const at = (iso: string) => new Date(iso);
const entry = (extra: Partial<CalendarEntry> = {}): CalendarEntry =>
  ({ id: 'e', spaceId: 'S', title: 'Standup', allDay: false, start: '2026-12-14T09:00:00.000Z', timeZone: 'UTC', attendees: ['a'], createdBy: { memberId: 'a' }, createdAt: '2026-12-10T00:00:00.000Z', ...extra }) as CalendarEntry;

describe('the event form', () => {
  it('starts a new event on the next hour with no end, for the one adding it', () => {
    const start = nextHour(at('2026-12-12T10:20:00Z'));
    expect(start.toISOString()).toBe('2026-12-12T11:00:00.000Z');
    expect(nextHour(at('2026-12-12T10:20:00Z'), '2026-12-20').toISOString()).toBe('2026-12-20T09:00:00.000Z');
    const draft = newDraft(start, 'me');
    expect(draft.attendees).toEqual(['me']);
    expect(draftTimes(draft)).toEqual({ ok: true, allDay: false, start: '2026-12-12T11:00:00.000Z', end: null, recurrence: null });
  });

  it('keeps the length when the start moves, and adds an end an hour on', () => {
    const draft = withEnd(newDraft(at('2026-12-12T11:00:00Z'), undefined));
    expect(draft.end.toISOString()).toBe('2026-12-12T12:00:00.000Z');
    const moved = withStart({ ...draft, end: at('2026-12-12T11:30:00Z') }, at('2026-12-13T15:00:00Z'));
    expect(moved.end.toISOString()).toBe('2026-12-13T15:30:00.000Z');
  });

  it('asks Harbor for dates when all day, its last day included', () => {
    const draft = withAllDay({ ...newDraft(at('2026-12-12T11:00:00Z'), undefined), end: at('2026-12-14T12:00:00Z') }, true);
    expect(draftTimes(draft)).toMatchObject({ ok: true, allDay: true, start: '2026-12-12', end: '2026-12-14' });
  });

  it('says what is wrong instead of saving', () => {
    const draft = { ...newDraft(at('2026-12-12T11:00:00Z'), undefined), hasEnd: true, end: at('2026-12-12T10:00:00Z') };
    expect(draftTimes(draft)).toEqual({ ok: false, problem: 'The event ends before it starts.' });
    const until = { ...newDraft(at('2026-12-12T11:00:00Z'), undefined), repeat: 'daily' as const, until: at('2026-12-01T00:00:00Z') };
    expect(draftTimes(until)).toEqual({ ok: false, problem: 'The repeat ends before the event starts.' });
  });

  it('builds the repeat, and keeps an agent’s interval and weekdays through an edit', () => {
    const weekdays = { ...newDraft(at('2026-12-14T09:00:00Z'), undefined), repeat: 'weekdays' as const, until: at('2027-01-31T00:00:00Z') };
    expect(draftTimes(weekdays)).toMatchObject({ recurrence: { freq: 'weekly', interval: 1, weekdays: [1, 2, 3, 4, 5], until: '2027-01-31' } });
    const agents = entry({ recurrence: { freq: 'weekly', interval: 2, weekdays: [1, 4] } });
    const draft = draftFromEntry(agents);
    expect(draft.repeat).toBe('weekly');
    expect(draftTimes({ ...draft, title: 'Renamed' }, agents)).toMatchObject({ recurrence: { freq: 'weekly', interval: 2, weekdays: [1, 4] } });
    expect(repeatOptions(draft.start).find((o) => o.value === 'weekly')?.label).toBe('Every Monday');
  });

  it('reads an entry back as it stands', () => {
    const allDay = draftFromEntry(entry({ allDay: true, start: '2026-12-24', end: '2026-12-26', recurrence: { freq: 'monthly', interval: 1, until: '2027-06-30' } }));
    expect(allDay).toMatchObject({ allDay: true, hasEnd: true, repeat: 'monthly' });
    expect(draftTimes(allDay)).toMatchObject({ ok: true, start: '2026-12-24', end: '2026-12-26', recurrence: { freq: 'monthly', until: '2027-06-30' } });
    const noEnd = draftFromEntry(entry());
    expect(noEnd.hasEnd).toBe(false);
    expect(draftChanged(noEnd, draftFromEntry(entry()))).toBe(false);
    expect(draftChanged({ ...noEnd, title: 'x' }, noEnd)).toBe(true);
  });

  it('names who will be told', () => {
    expect(tellLine([], '#launch', false)).toBeUndefined();
    expect(tellLine(['Arjun', 'Harsh', 'Echo'], '#launch', false)).toMatch(/^Arjun, Harsh and 1 more will get a message in #launch about this event\./);
    expect(tellLine(['Arjun'], '#launch', true)).toMatch(/if the time changes or they are newly added/);
  });
});
