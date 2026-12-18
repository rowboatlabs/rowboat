import { describe, expect, it } from 'vitest';

import { floatingDayRow } from './floating-day';

describe('floatingDayRow', () => {
  it('floats nothing while the first divider is still on screen', () => {
    expect(floatingDayRow([{ index: 0, top: 100, bottom: 140 }, { index: 9, top: 560, bottom: 600 }], 100, 0)).toBeNull();
  });

  it('floats the last divider that went above the line', () => {
    expect(floatingDayRow([{ index: 0, top: -440, bottom: -400 }, { index: 9, top: 0, bottom: 40 }, { index: 20, top: 660, bottom: 700 }], 100, 5)).toBe(9);
  });

  it('floats the day before a divider still below the line when the one above is unmounted', () => {
    expect(floatingDayRow([{ index: 30, top: 460, bottom: 500 }], 100, 25)).toBe(29);
  });

  it('nothing floats while the next divider reaches the line', () => {
    expect(floatingDayRow([{ index: 0, top: -50, bottom: -10 }, { index: 4, top: 64, bottom: 104 }], 100, 2)).toBeNull();
    expect(floatingDayRow([{ index: 0, top: -50, bottom: -10 }, { index: 4, top: 120, bottom: 160 }], 100, 2)).toBeNull();
    expect(floatingDayRow([{ index: 0, top: -50, bottom: -10 }, { index: 4, top: 130, bottom: 170 }], 100, 2)).toBe(0);
  });

  it('with no divider mounted, the day of a row on screen floats', () => {
    expect(floatingDayRow([], 100, 42)).toBe(42);
    expect(floatingDayRow([], 100, null)).toBeNull();
  });

  it('order of measurement does not matter', () => {
    expect(floatingDayRow([{ index: 9, top: 0, bottom: 40 }, { index: 0, top: -440, bottom: -400 }], 100, 5)).toBe(9);
  });
});
