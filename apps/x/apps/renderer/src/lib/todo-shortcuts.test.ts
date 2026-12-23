import { describe, expect, it } from 'vitest'
import { filterEmailShortcuts } from './email-shortcuts'
import { todoCommands, type TodoCommandContext } from './todo-commands'
import { TODO_SHORTCUT_CATEGORIES, todoShortcuts } from './todo-shortcuts'

// The "?" sheet and the ⌘K palette are two lists of one set of keys
// (2026-12-22, sprint T3): this holds them together, as email's test does.
describe('todoShortcuts', () => {
  const contexts: TodoCommandContext[] = [false, true].flatMap((targetChecked) => [false, true].map((on) => ({
    hasTarget: true, targetChecked, canMoveUp: on, canMoveDown: on, canUndo: on, waiting: on ? 2 : 0, hasComposer: on, hasAppSearch: on, canSnooze: on, targetSnoozed: on,
  })))

  it.each([true, false])('lists every ⌘K command’s keys (isMac=%s)', (isMac) => {
    const sheet = todoShortcuts(isMac)
    const listed = new Set(sheet.flatMap((s) => [s.keys, s.alt].filter(Boolean).map((k) => k!.join(' '))))
    for (const ctx of contexts) {
      for (const command of todoCommands(ctx, isMac)) {
        if (command.badge.length === 0) continue
        expect(listed, `${command.id}: ${command.badge.join(' ')}`).toContain(command.badge.join(' '))
      }
    }
  })

  it('puts every shortcut in a known category, once', () => {
    const sheet = todoShortcuts(true)
    expect(new Set(sheet.map((s) => s.id)).size).toBe(sheet.length)
    for (const s of sheet) expect(TODO_SHORTCUT_CATEGORIES).toContain(s.category)
  })

  it('filters by key and by name', () => {
    const sheet = todoShortcuts(true)
    expect(filterEmailShortcuts(sheet, 'x').map((s) => s.id)).toEqual(['complete'])
    expect(filterEmailShortcuts(sheet, '#').map((s) => s.id)).toEqual(['dismiss'])
    expect(filterEmailShortcuts(sheet, 'h').map((s) => s.id)).toContain('snooze')
    expect(filterEmailShortcuts(sheet, 'defer').map((s) => s.id)).toEqual(['snooze'])
    expect(filterEmailShortcuts(sheet, 'shift j').map((s) => s.id)).toEqual(['next-waiting'])
    expect(filterEmailShortcuts(sheet, 'reorder').map((s) => s.id)).toEqual(['move-up', 'move-down'])
  })
})

describe('todoCommands', () => {
  const base: TodoCommandContext = { hasTarget: false, targetChecked: false, canMoveUp: false, canMoveDown: false, canUndo: false, waiting: 0, hasComposer: false }
  const ids = (ctx: Partial<TodoCommandContext>) => todoCommands({ ...base, ...ctx }, true).map((c) => c.id)

  it('offers the triage commands only with a row under the cursor', () => {
    expect(ids({})).not.toContain('complete')
    expect(ids({ hasTarget: true })).toEqual(expect.arrayContaining(['complete', 'edit', 'dismiss']))
  })

  it('flips complete to reopen on a checked row, which has no edit', () => {
    expect(ids({ hasTarget: true, targetChecked: true })).toContain('reopen')
    expect(ids({ hasTarget: true, targetChecked: true })).not.toContain('edit')
  })

  it('offers moves, undo and the waiting queue only when they would do something', () => {
    expect(ids({ hasTarget: true })).not.toContain('move-up')
    expect(ids({ hasTarget: true, canMoveUp: true })).toContain('move-up')
    expect(ids({ canUndo: true })).toContain('undo')
    expect(ids({})).not.toContain('next-waiting')
    expect(ids({ waiting: 1 })).toContain('next-waiting')
  })

  it('offers snooze on a snoozable row, as change once snoozed (sprint T6)', () => {
    expect(ids({ hasTarget: true })).not.toContain('snooze')
    const list = todoCommands({ ...base, hasTarget: true, canSnooze: true }, true)
    expect(list.find((c) => c.id === 'snooze')).toMatchObject({ label: 'Snooze…', badge: ['H'], keys: [{ key: 'h' }] })
    expect(todoCommands({ ...base, hasTarget: true, canSnooze: true, targetSnoozed: true }, true).find((c) => c.id === 'snooze')?.label).toBe('Change snooze…')
  })

  it('replays ⌥↑ as Alt+ArrowUp', () => {
    const up = todoCommands({ ...base, hasTarget: true, canMoveUp: true }, true).find((c) => c.id === 'move-up')!
    expect(up.keys).toEqual([{ key: 'ArrowUp', alt: true }])
  })
})

// The tabs (2026-12-22, sprint T5): every other tab by its number, and Tab.
describe('the view commands', () => {
  const ctx: TodoCommandContext = { hasTarget: false, targetChecked: false, canMoveUp: false, canMoveDown: false, canUndo: false, waiting: 0, hasComposer: false }
  it('offers each other tab by its number, and cycling', () => {
    const views = todoCommands({ ...ctx, view: 'today' }, true).filter((c) => c.group === 'Views')
    expect(views.map((c) => [c.label, c.badge.join(' ')])).toEqual([
      ['Go to All', '1'], ['Go to Upcoming', '3'], ['Go to Someday', '4'], ['Go to Done', '5'], ['Next view', 'Tab'], ['Previous view', 'Shift Tab'],
    ])
    expect(views.find((c) => c.id === 'prev-view')?.keys).toEqual([{ key: 'Tab', shift: true }])
  })
})
