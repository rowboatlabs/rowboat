import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { periodRange, periodTitle, shiftPeriod, taskInPeriod } from './spaces-task-period'

// The Tasks tab's periods (2026-12-20). Dates are built on the machine's own clock, as the tab builds them, so they hold in any zone.

const at = (month: number, day: number, hour = 12, year = 2026) => new Date(year, month - 1, day, hour)
const task = (patch: Partial<spaces.Task>): spaces.Task => ({
    id: 'T', spaceId: 'S1', title: 'T', status: 'open', waitsOn: [], outputs: [],
    createdBy: { memberId: 'arjun', actingMode: 'direct' }, createdAt: at(12, 1).toISOString(), ...patch,
})

describe('periods', () => {
    it('a day, a week from Sunday and a month each hold the moment, midnight to midnight', () => {
        // 2026-12-23 is a Wednesday.
        expect(periodRange('day', at(12, 23))).toEqual({ start: at(12, 23, 0), end: at(12, 24, 0) })
        expect(periodRange('week', at(12, 23))).toEqual({ start: at(12, 20, 0), end: at(12, 27, 0) })
        expect(periodRange('month', at(12, 23))).toEqual({ start: at(12, 1, 0), end: at(1, 1, 0, 2027) })
        expect(periodRange('all', at(12, 23))).toBeNull()
    })

    it('step by their own length, and a month from the 31st does not skip a short one', () => {
        expect(periodRange('day', shiftPeriod('day', at(12, 31), 1))!.start).toEqual(at(1, 1, 0, 2027))
        expect(periodRange('week', shiftPeriod('week', at(12, 23), -1))!.start).toEqual(at(12, 13, 0))
        expect(periodRange('month', shiftPeriod('month', at(1, 31, 12, 2027), 1))!.start).toEqual(at(2, 1, 0, 2027))
        expect(periodRange('month', shiftPeriod('month', at(1, 31, 12, 2027), -1))!.start).toEqual(at(12, 1, 0))
    })

    it('are titled as the calendar titles them', () => {
        expect(periodTitle('month', periodRange('month', at(12, 23))!)).toBe('December 2026')
        expect(periodTitle('week', periodRange('week', at(12, 23))!)).toBe('Dec 20 – 26, 2026')
        expect(periodTitle('week', periodRange('week', at(12, 30))!)).toBe('Dec 27, 2026 – Jan 2, 2027')
        expect(periodTitle('week', periodRange('week', at(11, 30))!)).toBe('Nov 29 – Dec 5, 2026')
        expect(periodTitle('day', periodRange('day', at(12, 23))!)).toBe('Wednesday, December 23, 2026')
    })
})

describe('a task in a period', () => {
    const week = periodRange('week', at(12, 23))!

    it('a finished task is in the period it was finished in, whenever it was asked for', () => {
        expect(taskInPeriod(task({ status: 'done', finishedAt: at(12, 22).toISOString() }), week)).toBe(true)
        expect(taskInPeriod(task({ status: 'cancelled', finishedAt: at(12, 26, 23).toISOString() }), week)).toBe(true)
        expect(taskInPeriod(task({ status: 'done', finishedAt: at(12, 19).toISOString() }), week)).toBe(false)
        expect(taskInPeriod(task({ status: 'done', finishedAt: at(12, 27, 0).toISOString() }), week)).toBe(false)
        // Asked for this week, finished the next: it is the next week's.
        expect(taskInPeriod(task({ status: 'done', createdAt: at(12, 22).toISOString(), finishedAt: at(12, 29).toISOString() }), week)).toBe(false)
        // Finished before Harbor recorded when: its last change stands in.
        expect(taskInPeriod(task({ status: 'done', updatedAt: at(12, 21).toISOString() }), week)).toBe(true)
    })

    it('an open task is in every period from the one it was asked for in, whatever it is due', () => {
        expect(taskInPeriod(task({ status: 'in_progress', createdAt: at(11, 3).toISOString() }), week)).toBe(true)
        expect(taskInPeriod(task({ status: 'blocked', createdAt: at(12, 26).toISOString(), due: '2027-03-01' }), week)).toBe(true)
        expect(taskInPeriod(task({ createdAt: at(12, 28).toISOString() }), week)).toBe(false)
    })
})
