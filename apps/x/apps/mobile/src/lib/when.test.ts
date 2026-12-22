import { describe, expect, it } from 'vitest';

import { formatWhen } from './when';

describe('formatWhen', () => {
  it('says what toLocale*String says', () => {
    for (const iso of ['2026-12-14T22:02:00Z', '2025-01-01T00:00:00Z', '2026-07-09T12:30:00Z']) {
      const at = new Date(iso);
      expect(formatWhen(at, 'time')).toBe(at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
      expect(formatWhen(at, 'day')).toBe(at.toLocaleDateString([], { month: 'short', day: 'numeric' }));
      expect(formatWhen(at, 'dayYear')).toBe(at.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }));
      expect(formatWhen(at, 'month')).toBe(at.toLocaleDateString([], { month: 'short' }));
    }
  });

  it('follows the phone to another time zone', () => {
    const zone = process.env.TZ;
    const at = new Date('2026-12-14T12:00:00Z');
    process.env.TZ = 'UTC';
    const utc = formatWhen(at, 'time');
    process.env.TZ = 'Asia/Tokyo';
    expect(formatWhen(at, 'time')).not.toBe(utc);
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
});
