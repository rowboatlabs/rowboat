import { describe, expect, it } from 'vitest';

import { PAGE_ROWS, olderWindow, windowStart, withLatest, withOlder } from './stream-window';

const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ message: { offset: from + i } }));

describe('windowStart', () => {
  it('holds the newest page, or everything when there is less', () => {
    expect(windowStart(rows(1, 100), null)).toBe(100 - PAGE_ROWS);
    expect(windowStart(rows(1, 5), null)).toBe(0);
    expect(windowStart([], null)).toBe(0);
  });

  it('stays at its message as new ones arrive', () => {
    const shown = { from: 71, count: PAGE_ROWS };
    expect(windowStart(rows(1, 100), shown)).toBe(70);
    expect(windowStart(rows(1, 110), shown)).toBe(70);
  });

  it('goes to the next message when its own is gone', () => {
    expect(windowStart(rows(1, 100).filter((r) => r.message.offset !== 71), { from: 71, count: PAGE_ROWS })).toBe(70);
  });

  it('is cut when a much newer stream replaces a saved one', () => {
    expect(windowStart(rows(500, 699), { from: 71, count: PAGE_ROWS })).toBe(200 - 2 * PAGE_ROWS);
  });
});

describe('olderWindow', () => {
  it('reaches the first message a page at a time', () => {
    const all = rows(1, 100);
    let start = windowStart(all, null);
    const starts = [start];
    while (start > 0) starts.push((start = windowStart(all, olderWindow(all, start))));
    expect(starts).toEqual([70, 40, 10, 0]);
  });
});

const msgs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `m${from + i}`, offset: from + i }));
const offsets = (list: { offset: number }[]) => list.map((m) => m.offset);

describe('withLatest', () => {
  it('keeps the older messages you scrolled to, and newer live ones', () => {
    expect(offsets(withLatest(msgs(1, 9), msgs(5, 8)))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('drops a message the server no longer has inside its page', () => {
    expect(offsets(withLatest(msgs(1, 6), msgs(3, 6).filter((m) => m.offset !== 4)))).toEqual([1, 2, 3, 5, 6]);
  });

  it('never leaves a gap: what does not meet the page goes', () => {
    expect(offsets(withLatest(msgs(1, 4), msgs(10, 12)))).toEqual([10, 11, 12]);
  });

  it('is the page when there was nothing', () => {
    expect(offsets(withLatest(null, msgs(1, 2)))).toEqual([1, 2]);
  });
});

describe('withOlder', () => {
  it('puts the page first', () => {
    expect(offsets(withOlder(msgs(5, 6), msgs(3, 4), 5))).toEqual([3, 4, 5, 6]);
  });

  it('leaves a stream that was replaced meanwhile', () => {
    const now = msgs(8, 9);
    expect(withOlder(now, msgs(3, 4), 5)).toBe(now);
  });
});
