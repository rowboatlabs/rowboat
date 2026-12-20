import { describe, expect, it } from 'vitest'
import { batchLandingTargets, MAX_WARM_THREADS, prefetchTargets, pruneLru, touchLru } from './email-prefetch'

const list = ['a', 'b', 'c', 'd', 'e'].map((threadId) => ({ threadId }))

describe('prefetchTargets', () => {
  it('warms the focused row and both neighbours when nothing is open', () => {
    expect(prefetchTargets(list, 'c', null)).toEqual(['c', 'd', 'b'])
  })

  it("warms the open thread's auto-advance target first, never the open thread", () => {
    // e / h / # on c open d (neighbourAfterRemoval); k then Enter opens b.
    expect(prefetchTargets(list, 'c', 'c')).toEqual(['d', 'b'])
  })

  it('covers both the open thread and a focus moved away from it', () => {
    expect(prefetchTargets(list, 'e', 'b')).toEqual(['c', 'a', 'e', 'd'])
  })

  it('handles the ends of the list: the last row advances to the previous one', () => {
    expect(prefetchTargets(list, null, 'e')).toEqual(['d'])
    expect(prefetchTargets(list, 'a', null)).toEqual(['a', 'b'])
  })

  it('warms nothing for ids not in the list (a synced-away row) or an empty list', () => {
    expect(prefetchTargets(list, 'zz', null)).toEqual([])
    expect(prefetchTargets([], 'a', 'a')).toEqual([])
  })
})

describe('prefetchTargets with rows picked (multi-select warming)', () => {
  const picked = (...ids: string[]) => new Set(ids)

  it('warms where the cursor lands after the batch, not the picked rows', () => {
    // b and c picked, cursor on c (index 2): without them the list is a, d, e,
    // and index 2 is e. d is c's unpicked neighbour.
    expect(prefetchTargets(list, 'c', null, picked('b', 'c'))).toEqual(['e', 'd'])
  })

  it('warms the thread that opens after the batch when the open thread is picked', () => {
    // b open and picked with c: auto-advance skips c and opens d.
    expect(prefetchTargets(list, 'b', 'b', picked('b', 'c'))).toEqual(['d', 'a'])
  })

  it('falls back to the row before when the batch runs to the end', () => {
    expect(batchLandingTargets(list, 'e', 'e', picked('d', 'e'))).toEqual(['c'])
  })

  it('is the plain targets when the pick is empty, and nothing when every row is picked', () => {
    expect(prefetchTargets(list, 'c', null, picked())).toEqual(prefetchTargets(list, 'c', null))
    expect(prefetchTargets(list, 'c', 'c', picked('a', 'b', 'c', 'd', 'e'))).toEqual([])
  })

  it('leaves the cursor target out when the cursor is not on a picked row (it does not move)', () => {
    expect(batchLandingTargets(list, 'a', null, picked('c', 'd'))).toEqual([])
  })
})

describe('touchLru', () => {
  it('puts the most likely target newest and evicts the oldest past the cap', () => {
    const one = touchLru([], ['d', 'b'], MAX_WARM_THREADS)
    expect(one).toEqual(['b', 'd'])
    const two = touchLru(one, ['e', 'c'], MAX_WARM_THREADS)
    expect(two).toEqual(['b', 'd', 'c', 'e'])
    const three = touchLru(two, ['f'], MAX_WARM_THREADS)
    expect(three).toEqual(['d', 'c', 'e', 'f'])
  })

  it('never grows past the cap, however far j walks', () => {
    let warm: readonly string[] = []
    const ids = Array.from({ length: 200 }, (_, i) => ({ threadId: `t${i}` }))
    for (let i = 0; i < ids.length; i++) {
      warm = touchLru(warm, prefetchTargets(ids, `t${i}`, null), MAX_WARM_THREADS)
      expect(warm.length).toBeLessThanOrEqual(MAX_WARM_THREADS)
    }
    expect(warm).toContain('t199')
  })

  it('drops the least likely targets first when one touch overflows the cap', () => {
    expect(touchLru([], ['a', 'b', 'c'], 2)).toEqual(['b', 'a'])
  })

  it('refreshes an id already warm instead of duplicating it', () => {
    expect(touchLru(['a', 'b', 'c'], ['a'], 4)).toEqual(['b', 'c', 'a'])
    expect(touchLru([], ['a', 'a'], 4)).toEqual(['a'])
  })

  it('returns the same array when nothing changes, so React bails out', () => {
    const warm = ['b', 'a']
    expect(touchLru(warm, ['a', 'b'], 4)).toBe(warm)
    expect(touchLru(warm, [], 4)).toBe(warm)
  })

  it('holds nothing with a cap of 0', () => {
    expect(touchLru(['a'], ['b'], 0)).toEqual([])
  })
})

describe('pruneLru', () => {
  it('drops threads that left the list (archived, trashed, synced away)', () => {
    expect(pruneLru(['a', 'b', 'c'], new Set(['a', 'c']))).toEqual(['a', 'c'])
  })

  it('returns the same array when every thread is still listed', () => {
    const warm = ['a', 'b']
    expect(pruneLru(warm, new Set(['a', 'b', 'c']))).toBe(warm)
  })
})
