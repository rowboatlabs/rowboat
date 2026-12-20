import { describe, expect, it } from 'vitest';

import { screenfulAt, waitLeft } from './thread-reveal';

const msgs = [1, 2, 3, 4, 5, 6].map((offset) => ({ offset }));

describe('screenfulAt', () => {
  it('is the last rows at the bottom', () => {
    expect(screenfulAt(msgs, 'bottom', 3).map((m) => m.offset)).toEqual([4, 5, 6]);
  });

  it('starts at the landing reply', () => {
    expect(screenfulAt(msgs, 3, 2).map((m) => m.offset)).toEqual([3, 4]);
    // A deleted or hidden reply: the next one on.
    expect(screenfulAt([{ offset: 1 }, { offset: 4 }], 2, 2).map((m) => m.offset)).toEqual([4]);
  });

  it('falls back to the bottom when nothing is at or after the offset', () => {
    expect(screenfulAt(msgs, 9, 2).map((m) => m.offset)).toEqual([5, 6]);
  });

  it('is nothing for a reply known only by id', () => {
    expect(screenfulAt(msgs, { id: 'x' }, 3)).toEqual([]);
  });
});

describe('waitLeft', () => {
  it('counts from when the replies were known', () => {
    expect(waitLeft(1000, 1000, 450)).toBe(450);
    expect(waitLeft(1000, 1300, 450)).toBe(150);
    expect(waitLeft(1000, 2000, 450)).toBe(0);
  });

  it('never waits longer than the cap', () => {
    expect(waitLeft(2000, 1000, 450)).toBe(450);
  });
});
