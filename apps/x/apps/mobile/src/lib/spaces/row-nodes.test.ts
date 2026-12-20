import { describe, expect, it } from 'vitest';

import { rowNodes } from './row-nodes';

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
