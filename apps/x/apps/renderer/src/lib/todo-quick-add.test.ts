import { describe, expect, it } from 'vitest'
import { parseQuickAdd } from './todo-quick-add'

// Tuesday 22 Dec 2026, mid-afternoon local time.
const NOW = new Date(2026, 11, 22, 15, 0)
const line = (input: string, now = NOW) => parseQuickAdd(input, now).line

describe('parseQuickAdd: days', () => {
  it.each([
    ['call Sam today', 'call Sam due:2026-12-22'],
    ['call Sam tonight', 'call Sam due:2026-12-22'],
    ['call Sam tomorrow', 'call Sam due:2026-12-23'],
    ['call Sam tmrw', 'call Sam due:2026-12-23'],
    ['call Sam the day after tomorrow', 'call Sam due:2026-12-24'],
    ['call Sam in 3 days', 'call Sam due:2026-12-25'],
    ['call Sam in 2 weeks', 'call Sam due:2027-01-05'],
    ['call Sam in a week', 'call Sam due:2026-12-29'],
    ['renew lease in 2 months', 'renew lease due:2027-02-22'],
    ['plan offsite next week', 'plan offsite due:2026-12-28'],
    ['invoice next month', 'invoice due:2027-01-01'],
    ['ship report by end of week', 'ship report due:2026-12-25'],
    ['close books eom', 'close books due:2026-12-31'],
    ['clean garage this weekend', 'clean garage due:2026-12-26'],
  ])('%s → %s', (input, expected) => expect(line(input)).toBe(expected))
})

describe('parseQuickAdd: weekdays', () => {
  it('reads a day as the next one, today on that day', () => {
    expect(line('call Sam friday')).toBe('call Sam due:2026-12-25')
    expect(line('call Sam on tue')).toBe('call Sam due:2026-12-22')
    expect(line('call Sam tuesday')).toBe('call Sam due:2026-12-22')
  })

  it('reads "next" as after today, never today', () => {
    expect(line('call Sam next tuesday')).toBe('call Sam due:2026-12-29')
    expect(line('call Sam next fri')).toBe('call Sam due:2026-12-25')
  })

  // 2026-12-22, sprint T5: due: takes a time, so a time after the day joins it.
  it('puts a time right after the day into the due', () => {
    expect(line('call Sam fri 3pm')).toBe('call Sam due:2026-12-25T15:00')
    expect(line('call Sam fri at 3:30pm !1')).toBe('call Sam due:2026-12-25T15:30 !1')
    expect(line('standup tomorrow 9:15')).toBe('standup due:2026-12-23T09:15')
    expect(line('dinner today at 12am')).toBe('dinner due:2026-12-22T00:00')
    expect(line('lunch tomorrow 12 pm')).toBe('lunch due:2026-12-23T12:00')
  })

  it('leaves a time that is not right after a day, or impossible, in the text', () => {
    expect(line('call at 3pm')).toBe('call at 3pm')
    expect(line('3pm call fri')).toBe('3pm call due:2026-12-25')
    expect(line('meet fri 13pm')).toBe('meet 13pm due:2026-12-25')
    expect(line('meet fri at 9')).toBe('meet at 9 due:2026-12-25')
    expect(line('meet fri 24:00')).toBe('meet 24:00 due:2026-12-25')
  })

  it('reads the short names that are words only after on/by/next/this or at the end', () => {
    expect(parseQuickAdd('buy sun cream').due).toBeUndefined()
    expect(parseQuickAdd('I sat down with Mon about it').due).toBeUndefined()
    expect(line('buy sun cream by sat')).toBe('buy sun cream due:2026-12-26')
    expect(line('water plants sun')).toBe('water plants due:2026-12-27')
  })
})

describe('parseQuickAdd: calendar dates', () => {
  it.each([
    ['dentist dec 28', 'dentist due:2026-12-28'],
    ['dentist December 28th', 'dentist due:2026-12-28'],
    ['dentist 28 dec', 'dentist due:2026-12-28'],
    // Passed this year: next year's.
    ['taxes apr 15', 'taxes due:2027-04-15'],
    ['taxes dec 1', 'taxes due:2027-12-01'],
    ['trip jan 3 2028', 'trip due:2028-01-03'],
    ['launch 2027-03-01', 'launch due:2027-03-01'],
  ])('%s → %s', (input, expected) => expect(line(input)).toBe(expected))

  it('drops an impossible day', () => {
    expect(parseQuickAdd('party feb 30 2027').due).toBeUndefined()
  })

  it('takes the last 31st-of-month step to the month’s last day', () => {
    expect(line('pay rent in 1 month', new Date(2027, 0, 31))).toBe('pay rent due:2027-02-28')
  })
})

describe('parseQuickAdd: priority', () => {
  it('reads !1–!3 anywhere and puts the token at the end', () => {
    expect(line('!1 call Sam')).toBe('call Sam !1')
    expect(line('call !2 Sam tomorrow')).toBe('call Sam due:2026-12-23 !2')
  })

  it('leaves other bangs alone', () => {
    expect(line('wow!1 great')).toBe('wow!1 great')
    expect(line('call Sam !4')).toBe('call Sam !4')
    expect(line('yay!!')).toBe('yay!!')
  })
})

describe('parseQuickAdd: what stays text', () => {
  it('never reads inside quotes', () => {
    expect(line('read "Monday Begins on Saturday" tomorrow')).toBe('read "Monday Begins on Saturday" due:2026-12-23')
    expect(parseQuickAdd('watch “Friday Night Lights”').due).toBeUndefined()
  })

  it('takes the last date when there are several, the rest stay text', () => {
    expect(line('move today’s meeting to tomorrow')).toBe('move today’s meeting to due:2026-12-23')
  })

  it('keeps a typed due: token, which core reads, and the dates beside it', () => {
    expect(line('call Sam tomorrow due:2027-01-09')).toBe('call Sam tomorrow due:2027-01-09')
  })

  it('a line that is only a date is a to-do called that', () => {
    expect(line('tomorrow')).toBe('tomorrow')
    expect(parseQuickAdd('tomorrow').due).toBeUndefined()
  })

  it('does not read words that merely start like a date', () => {
    for (const input of ['update todays notes', 'fried rice', 'mayday drill', 'monitor the build', 'satisfy the linter', 'sunday-school prep']) {
      expect(parseQuickAdd(input).due, input).toBeUndefined()
    }
  })

  it('tidies the gap a phrase leaves', () => {
    expect(line('call Sam, tomorrow, about rent')).toBe('call Sam, about rent due:2026-12-23')
  })

  it('reports what it read, for the preview', () => {
    expect(parseQuickAdd('call Sam on fri !1').read).toEqual(['on fri', '!1'])
  })
})
