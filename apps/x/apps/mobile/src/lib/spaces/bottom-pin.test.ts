import { describe, expect, it } from 'vitest';

import { BURST, BURST_MS, bottomPin } from './bottom-pin';

describe('bottomPin', () => {
  it('follows the content as images and previews grow it', () => {
    const pin = bottomPin();
    expect([10070, 10242, 12799, 12919, 13091, 13383].map((h, i) => pin.shouldPin(h, 40, i * 300))).toEqual([true, true, true, true, true, true]);
  });

  it('never follows a height it has had: a loop between positions stops at once', () => {
    const pin = bottomPin();
    const loop = [12000, 12400, 11800, 12000, 12400, 11800, 12000, 12400];
    expect(loop.map((h, i) => pin.shouldPin(h, 40, i * 100))).toEqual([true, true, false, false, false, false, false, false]);
  });

  it('starts again when rows arrive', () => {
    const pin = bottomPin();
    pin.shouldPin(12000, 40, 0);
    expect(pin.shouldPin(11900, 40, 100)).toBe(false);
    expect(pin.shouldPin(11900, 41, 200)).toBe(true);
  });

  it('stops following after too many scrolls in a row, until reset', () => {
    const pin = bottomPin();
    const results = Array.from({ length: BURST + 1 }, (_, i) => pin.shouldPin(1000 + i, 40, i * 10));
    expect(results.slice(0, BURST).every(Boolean)).toBe(true);
    expect(results[BURST]).toBe(false);
    expect(pin.tripped()).toBe(true);
    expect(pin.shouldPin(5000, 50, 10_000)).toBe(false);
    pin.reset();
    expect(pin.shouldPin(5000, 50, 10_000)).toBe(true);
  });

  it('lets slow, steady growth through', () => {
    const pin = bottomPin();
    const step = BURST_MS / 4;
    expect(Array.from({ length: BURST * 3 }, (_, i) => pin.shouldPin(1000 + i, 40, i * step)).every(Boolean)).toBe(true);
  });
});
