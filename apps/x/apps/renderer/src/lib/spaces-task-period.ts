import type { spaces } from '@x/shared'
import { getIntlLocale, t } from '@/i18n'

// The Tasks tab's Day | Week | Month (2026-12-20, Arjun in rowboat, "common
// cal and tasks": "add week, month, day option just like calendar"). A task
// has no time of its own as an event has, but it records when it was asked
// for and when it reached an end (`createdAt`, `finishedAt`), and that is
// what a period reads: what was finished in it, and what was there to do.
//
//   a finished task   shows in the period it was finished in
//   an open task      shows in every period from the one it was asked for in
//
// So Done for a week is what got done that week, and the other columns are
// the work that stood open, which is the work that still does: where a task
// stood on a past day is not recorded (no started date, by Arjun's choice,
// "leave the started out for now"). A due date narrows nothing: hiding an
// open task because it is due later would hide work.
//
// Periods are on the reader's own clock, and a week starts on Sunday, as the
// calendar's does.

export type TaskPeriod = 'all' | 'day' | 'week' | 'month'
export interface PeriodRange { start: Date; end: Date }

export function getTaskPeriods(): Array<{ value: TaskPeriod; label: string }> {
    return [
        { value: 'all', label: t('time.periodAll') },
        { value: 'month', label: t('time.periodMonth') },
        { value: 'week', label: t('time.periodWeek') },
        { value: 'day', label: t('time.periodDay') },
    ]
}

export const TASK_PERIODS: Array<{ value: TaskPeriod; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'month', label: 'Month' },
    { value: 'week', label: 'Week' },
    { value: 'day', label: 'Day' },
]

/** The period of `kind` that holds `at`: from its first midnight to the next period's. Null for all time. */
export function periodRange(kind: TaskPeriod, at: Date): PeriodRange | null {
    const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()]
    if (kind === 'day') return { start: new Date(y, m, d), end: new Date(y, m, d + 1) }
    if (kind === 'week') return { start: new Date(y, m, d - at.getDay()), end: new Date(y, m, d - at.getDay() + 7) }
    if (kind === 'month') return { start: new Date(y, m, 1), end: new Date(y, m + 1, 1) }
    return null
}

/** A moment in the period `by` periods on from the one that holds `at` (back when negative). */
export function shiftPeriod(kind: TaskPeriod, at: Date, by: number): Date {
    const [y, m, d] = [at.getFullYear(), at.getMonth(), at.getDate()]
    if (kind === 'day') return new Date(y, m, d + by)
    if (kind === 'week') return new Date(y, m, d + 7 * by)
    // The first, so a step from the 31st cannot skip a short month.
    if (kind === 'month') return new Date(y, m + by, 1)
    return at
}

/** "December 2026", "Dec 20 – 26, 2026", "Sunday, December 20, 2026": the calendar's own titles. */
export function periodTitle(kind: TaskPeriod, range: PeriodRange): string {
    const loc = getIntlLocale()
    if (kind === 'month') return range.start.toLocaleDateString(loc, { month: 'long', year: 'numeric' })
    if (kind === 'day') return range.start.toLocaleDateString(loc, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    const last = new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate() - 1)
    const short = (date: Date, year: boolean) => date.toLocaleDateString(loc, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
    if (range.start.getFullYear() !== last.getFullYear()) return `${short(range.start, true)} – ${short(last, true)}`
    if (range.start.getMonth() !== last.getMonth()) return `${short(range.start, false)} – ${short(last, true)}`
    return loc.startsWith('zh') ? `${short(range.start, true)} – ${last.getDate()}日` : `${short(range.start, false)} – ${last.getDate()}, ${last.getFullYear()}`
}

/** When a finished task was finished; one finished before Harbor recorded it falls back to its last change, as the Done log does. */
const finishedAt = (task: spaces.Task): string => task.finishedAt ?? task.updatedAt ?? task.createdAt

/** Whether a task belongs to a period (the rule above). */
export function taskInPeriod(task: spaces.Task, range: PeriodRange): boolean {
    if (task.status === 'done' || task.status === 'cancelled') {
        const at = Date.parse(finishedAt(task))
        return at >= range.start.getTime() && at < range.end.getTime()
    }
    return Date.parse(task.createdAt) < range.end.getTime()
}
