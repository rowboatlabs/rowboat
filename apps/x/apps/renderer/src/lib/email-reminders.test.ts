import { describe, expect, it } from 'vitest'
import { choiceFromPick, reminderChipLabel, reminderOptions, reminderTime, remindIn } from './email-reminders'

// Monday 22 Dec 2026, 4:07 PM local time.
const NOW = new Date(2026, 11, 22, 16, 7, 30)

describe('remindIn', () => {
  it('keeps the time of day, on the next quarter hour', () => {
    expect(remindIn(NOW, 2)).toEqual(new Date(2026, 11, 24, 16, 15))
    expect(remindIn(new Date(2026, 11, 22, 9, 0, 0), 1)).toEqual(new Date(2026, 11, 23, 9, 0))
  })
})

describe('reminderOptions', () => {
  it('offers 2 days (first, the default), 3 days and a week', () => {
    expect(reminderOptions(NOW).map((o) => [o.label, o.until])).toEqual([
      ['In 2 days', new Date(2026, 11, 24, 16, 15)],
      ['In 3 days', new Date(2026, 11, 25, 16, 15)],
      ['In 1 week', new Date(2026, 11, 29, 16, 15)],
    ])
  })
})

describe('composer choices', () => {
  it('keeps a quick pick relative, so a scheduled send counts from when it goes', () => {
    const picked = reminderOptions(NOW)[0].until
    // The picker opened a minute before the pick landed.
    const choice = choiceFromPick(picked, new Date(NOW.getTime() + 60_000))
    expect(choice).toEqual({ days: 2 })
    const sendAt = new Date(2026, 11, 23, 8, 0)
    expect(reminderTime(choice, sendAt)).toEqual(new Date(2026, 11, 25, 8, 0))
  })
  it('keeps a custom time fixed', () => {
    const at = new Date(2026, 11, 30, 10, 0)
    expect(choiceFromPick(at, NOW)).toEqual({ at })
    expect(reminderTime({ at }, NOW)).toBe(at)
  })
  it('labels the button', () => {
    expect(reminderChipLabel(null, NOW)).toBe('Remind me')
    expect(reminderChipLabel({ days: 3 }, NOW)).toBe('Remind in 3 days')
    expect(reminderChipLabel({ days: 7 }, NOW)).toBe('Remind in 1 week')
    expect(reminderChipLabel({ at: new Date(2026, 11, 23, 9, 0) }, NOW)).toMatch(/^Remind Tomorrow, 9:00/)
  })
})
