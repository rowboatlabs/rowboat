import { describe, expect, it } from 'vitest'
import { scheduleOptions } from './email-schedule'

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)

describe('scheduleOptions', () => {
  it('offers later today, tomorrow morning and Monday morning on a weekday', () => {
    const opts = scheduleOptions(at(2026, 12, 16, 9, 20))
    expect(opts.map((o) => o.label)).toEqual(['Later today', 'Tomorrow morning', 'Monday morning'])
    expect(opts.map((o) => o.until.getTime())).toEqual([
      at(2026, 12, 16, 13).getTime(), at(2026, 12, 17, 8).getTime(), at(2026, 12, 21, 8).getTime(),
    ])
  })
  it('on Sunday, tomorrow morning is Monday morning, offered once', () => {
    expect(scheduleOptions(at(2026, 12, 20, 22)).map((o) => o.label)).toEqual(['Tomorrow morning'])
  })
})
