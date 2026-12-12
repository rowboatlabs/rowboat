import { describe, expect, it } from 'vitest';

import { floatingDayRow } from './floating-day';

describe('floatingDayRow', () => {
  it('floats nothing while the first divider is still on screen', () => {
    expect(floatingDayRow([{ index: 0, bottom: 140 }, { index: 9, bottom: 600 }], 100, 0)).toBeNull();
  });

  it('floats the last divider that went above the line', () => {
    expect(floatingDayRow([{ index: 0, bottom: -400 }, { index: 9, bottom: 40 }, { index: 20, bottom: 700 }], 100, 5)).toBe(9);
  });

  it('floats the day before a divider still below the line when the one above is unmounted', () => {
    expect(floatingDayRow([{ index: 30, bottom: 500 }], 100, 25)).toBe(29);
  });

  it('a divider crossing the line has not been scrolled past', () => {
    expect(floatingDayRow([{ index: 0, bottom: -10 }, { index: 4, bottom: 104 }], 100, 2)).toBe(0);
  });

  it('with no divider mounted, the day of a row on screen floats', () => {
    expect(floatingDayRow([], 100, 42)).toBe(42);
    expect(floatingDayRow([], 100, null)).toBeNull();
  });

  it('order of measurement does not matter', () => {
    expect(floatingDayRow([{ index: 9, bottom: 40 }, { index: 0, bottom: -400 }], 100, 5)).toBe(9);
  });
});
