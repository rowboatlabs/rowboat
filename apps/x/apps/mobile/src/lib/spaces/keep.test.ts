import { describe, expect, it } from 'vitest';
import type { Member } from '@rowboat/spaces-protocol';

import { keep, keepList, keepMembers, patchList, same, sameEntries } from './keep';

describe('same', () => {
  it('compares by value, deeply', () => {
    expect(same({ a: [1, { b: 'x' }] }, { a: [1, { b: 'x' }] })).toBe(true);
    expect(same({ a: [1, { b: 'x' }] }, { a: [1, { b: 'y' }] })).toBe(false);
    expect(same([1, 2], [2, 1])).toBe(false);
    expect(same([], {})).toBe(false);
    expect(same(null, {})).toBe(false);
  });

  it('reads an undefined key as an absent one, either way round', () => {
    expect(same({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(same({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(same({ a: 1 }, { a: 1, b: 0 })).toBe(false);
    expect(same({ a: 1, b: 0 }, { a: 1 })).toBe(false);
  });
});

describe('keep', () => {
  it('hands back the old value only when nothing changed', () => {
    const old = { n: 1 };
    expect(keep(old, { n: 1 })).toBe(old);
    expect(keep(old, { n: 2 })).toEqual({ n: 2 });
  });
});

describe('keepList', () => {
  const prev = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }];

  it('is the old list when nothing changed', () => {
    expect(keepList(prev, [{ id: 'a', n: 1 }, { id: 'b', n: 1 }])).toBe(prev);
  });

  it('replaces only the item that changed, and keeps the rest', () => {
    const next = keepList(prev, [{ id: 'a', n: 1 }, { id: 'b', n: 2 }, { id: 'c', n: 1 }]);
    expect(next.map((x) => x.n)).toEqual([1, 2, 1]);
    expect(next[0]).toBe(prev[0]);
    expect(next[1]).not.toBe(prev[1]);
  });

  it('follows a removal and a new order', () => {
    expect(keepList(prev, [{ id: 'b', n: 1 }])).toEqual([prev[1]]);
    const turned = keepList(prev, [{ id: 'b', n: 1 }, { id: 'a', n: 1 }]);
    expect(turned).not.toBe(prev);
    expect(turned[0]).toBe(prev[1]);
  });

  it('takes the new list when there was none', () => {
    const next = [{ id: 'a', n: 1 }];
    expect(keepList(null, next)).toBe(next);
  });
});

describe('keepMembers', () => {
  const member = (id: string, displayName: string) => ({ id, displayName, role: 'member', kind: 'human' }) as Member;

  it('is the old map when the roster is the same, and a new one when someone is renamed, joins or leaves', () => {
    const prev = new Map([['a', member('a', 'Ann')], ['b', member('b', 'Bo')]]);
    expect(keepMembers(prev, [member('a', 'Ann'), member('b', 'Bo')])).toBe(prev);
    const renamed = keepMembers(prev, [member('a', 'Anna'), member('b', 'Bo')]);
    expect(renamed.get('a')!.displayName).toBe('Anna');
    expect(renamed.get('b')).toBe(prev.get('b'));
    expect(keepMembers(prev, [member('a', 'Ann')]).size).toBe(1);
    expect(keepMembers(prev, [member('a', 'Ann'), member('b', 'Bo'), member('c', 'Cy')]).size).toBe(3);
  });
});

describe('sameEntries', () => {
  it('compares keys, values and order', () => {
    expect(sameEntries(new Map([['a', 1]]), new Map([['a', 1]]))).toBe(true);
    expect(sameEntries(new Map([['a', 1]]), new Map([['a', 2]]))).toBe(false);
    expect(sameEntries(new Map([['a', 1], ['b', 1]]), new Map([['b', 1], ['a', 1]]))).toBe(false);
  });
});

describe('patchList', () => {
  it('is the same list when the patch changes nothing, and a new one with only the patched item new when it does', () => {
    const list = [{ id: 'a', n: 1 }, { id: 'b', n: 1 }];
    expect(patchList(list, (m) => (m.id === 'z' ? { ...m, n: 2 } : m))).toBe(list);
    const next = patchList(list, (m) => (m.id === 'b' ? { ...m, n: 2 } : m));
    expect(next).not.toBe(list);
    expect(next[0]).toBe(list[0]);
    expect(next[1]).toEqual({ id: 'b', n: 2 });
    expect(list[1]!.n).toBe(1);
    expect(patchList(null, (m: { id: string }) => m)).toBeNull();
  });
});
