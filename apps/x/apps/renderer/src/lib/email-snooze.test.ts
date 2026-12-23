import { describe, expect, it } from 'vitest'
import { formatSnoozeTime, parseCustomSnooze, snoozeOptions, toDateTimeLocal } from './email-snooze'

// Local-time dates: 2026-12-16 is a Wednesday.
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)
const pick = (now: Date) => Object.fromEntries(snoozeOptions(now).map((o) => [o.id, o.until.getTime()]))
const labels = (now: Date) => snoozeOptions(now).map((o) => o.label)

describe('snoozeOptions', () => {
  it('offers all four on a weekday morning', () => {
    const now = at(2026, 12, 16, 9, 20)
    expect(labels(now)).toEqual(['Later today', 'Tomorrow', 'This weekend', 'Next week'])
    expect(pick(now)).toEqual({
      'later-today': at(2026, 12, 16, 13).getTime(),
      tomorrow: at(2026, 12, 17, 8).getTime(),
      weekend: at(2026, 12, 19, 8).getTime(),
      'next-week': at(2026, 12, 21, 8).getTime(),
    })
  })

  it('keeps "later today" on the hour when now is on the hour', () => {
    expect(pick(at(2026, 12, 16, 10))['later-today']).toBe(at(2026, 12, 16, 13).getTime())
  })

  it('drops "later today" in the evening', () => {
    expect(labels(at(2026, 12, 16, 19, 30))).not.toContain('Later today')
  })

  it('on Friday, tomorrow is the weekend, so it is offered once', () => {
    const now = at(2026, 12, 18, 9)
    expect(labels(now)).toEqual(['Later today', 'Tomorrow', 'Next week'])
  })

  it('on a weekend, offers next weekend and next Monday', () => {
    const sat = at(2026, 12, 19, 10)
    expect(pick(sat).weekend).toBe(at(2026, 12, 26, 8).getTime())
    expect(pick(sat)['next-week']).toBe(at(2026, 12, 21, 8).getTime())
    expect(labels(sat)).toContain('Next weekend')
    // Sunday: tomorrow is Monday, which is also next week.
    expect(labels(at(2026, 12, 20, 10))).toEqual(['Later today', 'Tomorrow', 'Next weekend'])
  })
})

describe('formatSnoozeTime', () => {
  const now = at(2026, 12, 16, 9)
  it('names today and tomorrow', () => {
    expect(formatSnoozeTime(at(2026, 12, 16, 15), now)).toMatch(/^Today, /)
    expect(formatSnoozeTime(at(2026, 12, 17, 8), now)).toMatch(/^Tomorrow, /)
  })
  it('dates anything later', () => {
    expect(formatSnoozeTime(at(2026, 12, 21, 8), now)).not.toMatch(/^(Today|Tomorrow)/)
  })
})

describe('custom times', () => {
  const now = at(2026, 12, 16, 9)
  it('round-trips a datetime-local value', () => {
    const d = at(2026, 12, 24, 17, 45)
    expect(parseCustomSnooze(toDateTimeLocal(d), now)?.getTime()).toBe(d.getTime())
  })
  it('rejects empty, invalid and past values', () => {
    expect(parseCustomSnooze('', now)).toBeNull()
    expect(parseCustomSnooze('nonsense', now)).toBeNull()
    expect(parseCustomSnooze(toDateTimeLocal(at(2026, 12, 16, 8)), now)).toBeNull()
  })
})
