import { describe, expect, it } from 'vitest'
import type { TodoBlock, TodoItem } from '@x/shared/dist/todo.js'
import { snoozeInstant, snoozeValue } from './todo-snooze'
import { nextResurface, viewOf } from './todo-views'

// Snooze values and resurfacing (2026-12-22, sprint T6).
const now = new Date(2026, 11, 21, 10, 0)
const item = (key: string, extra: Partial<TodoItem> = {}): TodoItem => ({ key, text: key, checked: false, delegated: false, receipts: [], children: [], ...extra })
const block = (i: TodoItem): TodoBlock => ({ kind: 'item', item: i })

describe('snooze values', () => {
  it('writes a picked time as a local day and time, and reads it back', () => {
    const at = new Date(2026, 11, 23, 8, 0)
    expect(snoozeValue(at)).toBe('2026-12-23T08:00')
    expect(snoozeInstant('2026-12-23T08:00').getTime()).toBe(at.getTime())
    expect(snoozeInstant('2026-12-23').getTime()).toBe(new Date(2026, 11, 23).getTime())
  })

  it('a picked time parks the item in Upcoming until then, and Today after', () => {
    const snoozed = item('x', { due: '2026-12-21', snoozeUntil: snoozeValue(new Date(2026, 11, 21, 13, 0)) })
    expect(viewOf(snoozed, now)).toBe('upcoming')
    expect(viewOf(snoozed, new Date(2026, 11, 21, 13, 0))).toBe('today')
  })
})

describe('nextResurface', () => {
  it('is the soonest snooze still to come, and null without one', () => {
    const blocks = [
      block(item('a', { snoozeUntil: '2026-12-24' })),
      block(item('b', { snoozeUntil: '2026-12-21T15:00' })),
      block(item('c', { snoozeUntil: '2026-12-20' })), // come round already
      block(item('d', { snoozeUntil: '2026-12-21T12:00', checked: true })),
      { kind: 'raw', text: '' } as TodoBlock,
    ]
    expect(nextResurface(blocks, now)).toEqual(new Date(2026, 11, 21, 15, 0))
    expect(nextResurface(blocks.slice(2), now)).toBeNull()
    expect(nextResurface([block(item('a', { snoozeUntil: '2026-12-24' }))], now)).toEqual(new Date(2026, 11, 24))
  })
})
