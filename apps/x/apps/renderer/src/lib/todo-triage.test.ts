import { describe, expect, it } from 'vitest'
import type { TodoBlock, TodoItem } from '@x/shared/dist/todo.js'
import { applyMove, cursorAfterRemoval, cursorRows, moveOneStep, placementOf, stepCursor, withChecked, withoutItem, withSnooze } from './todo-triage'

const it_ = (key: string, children: TodoItem[] = [], checked = false): TodoItem => ({ key, text: key, checked, delegated: false, receipts: [], children } as unknown as TodoItem)
const item = (i: TodoItem): TodoBlock => ({ kind: 'item', item: i })
const raw = (text: string): TodoBlock => ({ kind: 'raw', text })
const keys = (blocks: TodoBlock[]) => blocks.map((b) => (b.kind === 'item' ? [b.item.key, ...b.item.children.map((c) => `${b.item.key}>${c.key}`)].join(',') : `#${b.text}`))

// a [a1, a2] · ## Later · b · c
const list = (): TodoBlock[] => [item(it_('a', [it_('a1'), it_('a2')])), raw('## Later'), item(it_('b')), item(it_('c'))]

describe('the cursor', () => {
  it('walks items and their steps in screen order, skipping a folded row’s steps', () => {
    expect(cursorRows(list())).toEqual(['a', 'a1', 'a2', 'b', 'c'])
    expect(cursorRows(list(), (i) => i.key === 'a')).toEqual(['a', 'b', 'c'])
  })

  it('steps and clamps at the ends; with no cursor it starts at an end', () => {
    const rows = ['a', 'b', 'c']
    expect(stepCursor(rows, null, 1)).toBe('a')
    expect(stepCursor(rows, null, -1)).toBe('c')
    expect(stepCursor(rows, 'a', 1)).toBe('b')
    expect(stepCursor(rows, 'c', 1)).toBe('c')
    expect(stepCursor(rows, 'a', -1)).toBe('a')
    expect(stepCursor(rows, 'gone', 1)).toBe('a')
    expect(stepCursor([], 'a', 1)).toBeNull()
  })

  it('lands on the next row after a removal, or the previous at the end', () => {
    expect(cursorAfterRemoval(['a', 'b', 'c'], 'b')).toBe('c')
    expect(cursorAfterRemoval(['a', 'b', 'c'], 'c')).toBe('b')
    // Its steps leave with it (sprint T6).
    expect(cursorAfterRemoval(['a', 'a1', 'a2', 'b'], 'a', ['a1', 'a2'])).toBe('b')
    expect(cursorAfterRemoval(['b', 'a', 'a1'], 'a', ['a1'])).toBe('b')
    expect(cursorAfterRemoval(['a'], 'a')).toBeNull()
  })
})

describe('moving', () => {
  it('moves a top-level item past its neighbour, across headings, which stay put', () => {
    const op = moveOneStep(list(), 'b', -1)!
    expect(op).toEqual({ key: 'b', targetKey: 'a', position: 'before' })
    expect(keys(applyMove(list(), op))).toEqual(['b', 'a,a>a1,a>a2', '### Later', 'c'])
    expect(keys(applyMove(list(), moveOneStep(list(), 'b', 1)!))).toEqual(['a,a>a1,a>a2', '### Later', 'c', 'b'])
  })

  it('moves a step within its parent', () => {
    const op = moveOneStep(list(), 'a2', -1)!
    expect(op).toEqual({ key: 'a2', targetKey: 'a1', position: 'before' })
    expect(keys(applyMove(list(), op))[0]).toBe('a,a>a2,a>a1')
  })

  it('has no move past either end', () => {
    expect(moveOneStep(list(), 'a', -1)).toBeNull()
    expect(moveOneStep(list(), 'c', 1)).toBeNull()
    expect(moveOneStep(list(), 'a1', -1)).toBeNull()
    expect(moveOneStep(list(), 'a2', 1)).toBeNull()
  })

  it('remembers a placement that undoes the move', () => {
    const start = list()
    const back = placementOf(start, 'b')!
    const moved = applyMove(start, moveOneStep(start, 'b', 1)!)
    expect(keys(applyMove(moved, back))).toEqual(keys(start))
    // The last sibling goes back after the one before it.
    expect(placementOf(start, 'c')).toEqual({ key: 'c', targetKey: 'b', position: 'after' })
  })

  it('refuses what core refuses: a parent into steps', () => {
    expect(keys(applyMove(list(), { key: 'b', targetKey: 'a1', position: 'before' }))).toEqual(keys(list()))
  })

  it('never mutates the blocks it is given', () => {
    const start = list()
    const before = JSON.stringify(start)
    applyMove(start, moveOneStep(start, 'a2', -1)!)
    applyMove(start, moveOneStep(start, 'b', -1)!)
    withoutItem(start, 'a1')
    withChecked(start, 'a', true)
    expect(JSON.stringify(start)).toBe(before)
  })
})

describe('the screen edits', () => {
  it('drops an item or a step', () => {
    expect(keys(withoutItem(list(), 'b'))).toEqual(['a,a>a1,a>a2', '### Later', 'c'])
    expect(keys(withoutItem(list(), 'a1'))[0]).toBe('a,a>a2')
  })

  it('checks a parent with its steps, as core does, and a step alone', () => {
    const parent = withChecked(list(), 'a', true)[0]
    expect(parent.kind === 'item' && [parent.item.checked, ...parent.item.children.map((c) => c.checked)]).toEqual([true, true, true])
    const step = withChecked(list(), 'a2', true)[0]
    expect(step.kind === 'item' && [step.item.checked, ...step.item.children.map((c) => c.checked)]).toEqual([false, false, true])
  })
})

describe('withSnooze (sprint T6)', () => {
  const list: TodoBlock[] = [
    { kind: 'item', item: { key: 'a', text: 'a', checked: false, delegated: false, receipts: [], children: [] } },
    { kind: 'raw', text: '' },
  ]
  it('sets and clears one top-level item\'s snooze', () => {
    const snoozed = withSnooze(list, 'a', '2026-12-23T08:00')
    expect(snoozed[0]).toMatchObject({ item: { snoozeUntil: '2026-12-23T08:00' } })
    expect(snoozed[1]).toBe(list[1])
    expect(withSnooze(snoozed, 'a', null)[0]).not.toHaveProperty('item.snoozeUntil')
    expect(list[0]).not.toHaveProperty('item.snoozeUntil')
  })
})
