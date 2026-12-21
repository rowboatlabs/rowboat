import { describe, expect, it } from 'vitest'
import { dayLabel, localDay, withoutTokens } from './todo-meta'

describe('todo meta helpers', () => {
  const now = new Date(2026, 11, 21, 15, 30)

  it('labels nearby days in words and others as dates', () => {
    expect(dayLabel('2026-12-21', now)).toBe('Today')
    expect(dayLabel('2026-12-22', now)).toBe('Tomorrow')
    expect(dayLabel('2026-12-20', now)).toBe('Yesterday')
    expect(dayLabel('2026-12-28', now)).toMatch(/Dec/)
    expect(dayLabel('2027-01-05', now)).toMatch(/2027/)
  })

  it('formats a local day', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })

  it('clears only the token fields', () => {
    const item = { key: 'tabc12345', text: 'x', checked: false, delegated: false, receipts: [], children: [], due: '2026-12-22', priority: 1 as const, snoozeUntil: '2026-12-21' }
    expect(withoutTokens(item)).toEqual({ key: 'tabc12345', text: 'x', checked: false, delegated: false, receipts: [], children: [] })
    expect(item.due).toBe('2026-12-22')
  })
})
