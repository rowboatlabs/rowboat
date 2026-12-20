import { describe, expect, it } from 'vitest'
import { batchTurnsOn, conversations, extendPick, neighbourAfterBatch, pickRange, pickedInOrder, prunePicked, togglePicked } from './email-selection'

const order = ['a', 'b', 'c', 'd', 'e']

describe('email selection', () => {
  it('x toggles a row in and out', () => {
    const once = togglePicked(new Set(), 'b')
    expect([...once]).toEqual(['b'])
    expect([...togglePicked(once, 'b')]).toEqual([])
  })

  it('Shift+click adds the range from the anchor, either direction', () => {
    expect(pickedInOrder(pickRange(new Set(['a']), order, 'b', 'd'), order)).toEqual(['a', 'b', 'c', 'd'])
    expect(pickedInOrder(pickRange(new Set(), order, 'd', 'b'), order)).toEqual(['b', 'c', 'd'])
    // No anchor on screen: just the clicked row.
    expect([...pickRange(new Set(), order, 'gone', 'c')]).toEqual(['c'])
    expect([...pickRange(new Set(), order, null, 'c')]).toEqual(['c'])
  })

  it('Shift+J/K picks the cursor row and the row it moves to', () => {
    const down = extendPick(new Set(), order, 'b', 1)
    expect(pickedInOrder(down.picked, order)).toEqual(['b', 'c'])
    expect(down.cursor).toBe('c')
    const up = extendPick(down.picked, order, 'a', -1)
    expect(up.cursor).toBe('a')
    expect(pickedInOrder(up.picked, order)).toEqual(['a', 'b', 'c'])
    const none = extendPick(new Set(), order, null, -1)
    expect(none.cursor).toBe('e')
    expect([...none.picked]).toEqual(['e'])
    expect(extendPick(new Set(), [], null, 1)).toEqual({ picked: new Set(), cursor: null })
  })

  it('prunes rows that left the list, and keeps the same set otherwise', () => {
    const picked = new Set(['a', 'c'])
    expect(prunePicked(picked, order)).toBe(picked)
    expect([...prunePicked(picked, ['a', 'b'])]).toEqual(['a'])
  })

  it('finds the next row not leaving with the batch', () => {
    const list = order.map((threadId) => ({ threadId }))
    expect(neighbourAfterBatch(list, 'b', new Set(['b', 'c']))?.threadId).toBe('d')
    expect(neighbourAfterBatch(list, 'd', new Set(['c', 'd', 'e']))?.threadId).toBe('b')
    expect(neighbourAfterBatch(list, 'a', new Set(order))).toBeNull()
    expect(neighbourAfterBatch(list, 'zz', new Set())).toBeNull()
  })

  it('a toggle on a mixed pick turns the state on for all', () => {
    expect(batchTurnsOn([true, false])).toBe(true)
    expect(batchTurnsOn([true, true])).toBe(false)
    expect(conversations(1)).toBe('1 conversation')
    expect(conversations(3)).toBe('3 conversations')
  })
})
