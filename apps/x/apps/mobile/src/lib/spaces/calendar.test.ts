import { describe, expect, it } from 'vitest';
import type { CalendarEntry } from '@rowboat/spaces-protocol';

import { eventWhen, newerEntry } from './calendar';

const entry = (extra: Partial<CalendarEntry> = {}): CalendarEntry =>
  ({ id: 'e', spaceId: 'S', title: 'Standup', allDay: false, start: '2026-12-11T09:00:00.000Z', timeZone: 'UTC', attendees: [], createdBy: { memberId: 'a' }, createdAt: '2026-12-10T00:00:00.000Z', ...extra }) as CalendarEntry;

describe('calendar card', () => {
  it('keeps the newer copy, and a cancellation over a later edit', () => {
    const moved = entry({ start: '2026-12-12T09:00:00.000Z', updatedAt: '2026-12-10T01:00:00.000Z' });
    expect(newerEntry(entry(), moved)).toBe(moved);
    expect(newerEntry(moved, entry())).toBe(moved);
    const cancelled = entry({ deletedAt: '2026-12-10T00:30:00.000Z' });
    expect(newerEntry(cancelled, moved)).toBe(cancelled);
  });

  it('says the time on the reader’s clock', () => {
    expect(eventWhen(entry(), 'UTC')).toMatch(/9(:00)?\s?(AM|am)/);
  });
});
