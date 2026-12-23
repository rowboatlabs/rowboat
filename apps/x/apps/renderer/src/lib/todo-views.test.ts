import { describe, expect, it } from 'vitest'
import type { TodoBlock, TodoItem } from '@x/shared/dist/todo.js'
import { cycleView, isOverdue, viewCounts, viewOf, viewRows } from './todo-views'

// Monday 2026-12-21, 10:00 local.
const now = new Date(2026, 11, 21, 10, 0)
const item = (key: string, extra: Partial<TodoItem> = {}): TodoItem => ({ key, text: key, checked: false, delegated: false, receipts: [], children: [], ...extra })
const block = (i: TodoItem): TodoBlock => ({ kind: 'item', item: i })
const rows = (bs: TodoBlock[], view: Parameters<typeof viewRows>[1]) =>
  viewRows(bs, view, now).map((r) => (r.kind === 'group' ? `# ${r.label}` : r.block.kind === 'item' ? r.block.item.key : `raw:${r.block.text}`))

describe('which tab an item is on', () => {
  it.each([
    ['nothing', {}, 'someday'],
    ['checked', { checked: true, due: '2026-12-21' }, 'done'],
    ['due today', { due: '2026-12-21' }, 'today'],
    ['due earlier', { due: '2026-12-19' }, 'today'],
    ['due today at a time', { due: '2026-12-21T17:00' }, 'today'],
    ['due later', { due: '2026-12-24' }, 'upcoming'],
    ['snoozed to a later day', { snoozeUntil: '2026-12-23' }, 'upcoming'],
    ['snoozed later today', { snoozeUntil: '2026-12-21T15:00' }, 'upcoming'],
    ['snooze come round, no due', { snoozeUntil: '2026-12-20' }, 'today'],
    ['snooze come round earlier today', { snoozeUntil: '2026-12-21T09:00' }, 'today'],
    ['overdue but snoozed', { due: '2026-12-18', snoozeUntil: '2026-12-22' }, 'upcoming'],
    ['snooze come round, due later: back in Today', { due: '2026-12-30', snoozeUntil: '2026-12-20' }, 'today'],
  ] as const)('%s → %s', (_name, extra, view) => {
    expect(viewOf(item('x', extra as Partial<TodoItem>), now)).toBe(view)
  })

  it('is overdue on an earlier day, or today past its time', () => {
    expect(isOverdue(item('a', { due: '2026-12-20' }), now)).toBe(true)
    expect(isOverdue(item('a', { due: '2026-12-21' }), now)).toBe(false)
    expect(isOverdue(item('a', { due: '2026-12-21T09:30' }), now)).toBe(true)
    expect(isOverdue(item('a', { due: '2026-12-21T10:30' }), now)).toBe(false)
    expect(isOverdue(item('a', { due: '2026-12-20', checked: true }), now)).toBe(false)
  })
})

describe('what a tab shows', () => {
  const blocks: TodoBlock[] = [
    block(item('plain')),
    { kind: 'raw', text: '## Work' },
    block(item('late-b', { due: '2026-12-20' })),
    block(item('today-untimed', { due: '2026-12-21' })),
    block(item('late-a', { due: '2026-12-18' })),
    block(item('today-3pm', { due: '2026-12-21T15:00' })),
    block(item('fri', { due: '2026-12-25' })),
    block(item('tue-snoozed', { snoozeUntil: '2026-12-22' })),
    block(item('tue-9am', { due: '2026-12-22T09:00' })),
    block(item('done', { checked: true })),
  ]

  it('All is the file, headings and all', () => {
    expect(rows(blocks, 'all')).toEqual(['plain', 'raw:## Work', 'late-b', 'today-untimed', 'late-a', 'today-3pm', 'fri', 'tue-snoozed', 'tue-9am', 'done'])
  })

  it('Today puts overdue first, oldest first, then timed before untimed', () => {
    expect(rows(blocks, 'today')).toEqual(['# Overdue', 'late-a', 'late-b', '# Today', 'today-3pm', 'today-untimed'])
  })

  it('Today without overdue items has no headings', () => {
    expect(rows([block(item('t', { due: '2026-12-21' }))], 'today')).toEqual(['t'])
  })

  it('Upcoming groups by day, timed first within a day', () => {
    const shown = rows(blocks, 'upcoming')
    expect(shown[0]).toBe('# Tomorrow')
    expect(shown.slice(1, 3)).toEqual(['tue-9am', 'tue-snoozed'])
    expect(shown[3]).toMatch(/^# Fri, /)
    expect(shown[4]).toBe('fri')
  })

  it('Someday and Done keep the file order', () => {
    expect(rows(blocks, 'someday')).toEqual(['plain'])
    expect(rows(blocks, 'done')).toEqual(['done'])
  })

  it('keeps each block\'s index in the file', () => {
    const today = viewRows(blocks, 'today', now).filter((r) => r.kind === 'block')
    expect(today.map((r) => r.kind === 'block' && r.index)).toEqual([4, 2, 5, 3])
  })

  it('counts each tab', () => {
    expect(viewCounts(blocks, now)).toEqual({ all: 8, today: 4, upcoming: 3, someday: 1, done: 1, overdue: 2 })
  })
})

it('cycles the tabs, wrapping', () => {
  expect(cycleView('all', 1)).toBe('today')
  expect(cycleView('done', 1)).toBe('all')
  expect(cycleView('all', -1)).toBe('done')
})
