import { describe, expect, it } from 'vitest';

import { keepRows, rowNodes } from './row-nodes';

describe('rowNodes', () => {
  it('builds once per message while its inputs are the same', () => {
    const kept = rowNodes<{ id: string }>();
    const message = { id: 'a' };
    const lines = [{ id: 'i1' }];
    let builds = 0;
    const build = () => `node${++builds}`;
    expect(kept(message, [lines], build)).toBe('node1');
    expect(kept(message, [lines], build)).toBe('node1');
    expect(builds).toBe(1);
  });

  it('builds again for a new message object, or a changed input', () => {
    const kept = rowNodes<{ id: string }>();
    let builds = 0;
    const build = () => `node${++builds}`;
    const first = { id: 'a' };
    kept(first, [], build);
    // An edit or reaction replaces the message object.
    expect(kept({ ...first }, [], build)).toBe('node2');
    const lines = [{ id: 'i1' }];
    kept(first, [lines], build);
    expect(kept(first, [lines], build)).toBe('node3');
    // A new invocation state is a new array.
    expect(kept(first, [[...lines]], build)).toBe('node4');
  });

  it('keeps an absent slot too', () => {
    const kept = rowNodes<{ id: string }>();
    let builds = 0;
    const message = { id: 'a' };
    const build = () => {
      builds++;
      return undefined;
    };
    kept(message, [], build);
    expect(kept(message, [], build)).toBeUndefined();
    expect(builds).toBe(1);
  });
});

describe('keepRows', () => {
  const a = { id: 'a' };
  const b = { id: 'b' };
  const c = { id: 'c' };

  it('hands back the previous list when every row is the same', () => {
    const prev = [{ message: a, newDay: true }, { message: b, newDay: false }];
    const next = [{ message: a, newDay: true }, { message: b, newDay: false }];
    expect(keepRows(prev, next)).toBe(prev);
  });

  it('keeps unchanged rows and takes new ones when a reply lands', () => {
    const prev = [{ message: a, newDay: true }, { message: b, newDay: false }];
    const out = keepRows(prev, [{ message: a, newDay: true }, { message: b, newDay: false }, { message: c, newDay: false }]);
    expect(out).not.toBe(prev);
    expect(out[0]).toBe(prev[0]);
    expect(out[1]).toBe(prev[1]);
    expect(out[2]!.message).toBe(c);
  });

  it('takes the new row for a changed message or a changed day header', () => {
    const prev = [{ message: a, newDay: true }, { message: b, newDay: false }];
    const edited = { id: 'b' };
    const out = keepRows(prev, [{ message: a, newDay: false }, { message: edited, newDay: false }]);
    expect(out[0]).not.toBe(prev[0]);
    expect(out[0]!.newDay).toBe(false);
    expect(out[1]!.message).toBe(edited);
  });

  it('starts from nothing', () => {
    const next = [{ message: a, newDay: true }];
    expect(keepRows([], next)).toEqual(next);
  });
});
