import { expect, it, vi } from 'vitest';

import { remember } from './remember';

it('asks once per key, undefined answers included, and forgets the oldest past its limit', () => {
  const fn = vi.fn((k: string) => (k === 'none' ? undefined : k.toUpperCase()));
  const ask = remember(fn, 2);
  expect([ask('a'), ask('a'), ask('none'), ask('none')]).toEqual(['A', 'A', undefined, undefined]);
  expect(fn).toHaveBeenCalledTimes(2);
  ask('c');
  ask('a');
  expect(fn).toHaveBeenCalledTimes(4);
});
