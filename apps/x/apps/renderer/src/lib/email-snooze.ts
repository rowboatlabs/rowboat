// Snooze times for the email view's `h` picker (2026-12-18, Superhuman-style
// triage). Pure functions of "now" in local time, so the picker and its tests
// agree on what "tomorrow" means.

export type SnoozeOptionId = 'later-today' | 'tomorrow' | 'weekend' | 'next-week'
  // Follow-up reminders' picks (lib/email-reminders) share the picker.
  | 'in-2-days' | 'in-3-days' | 'in-1-week'

export interface SnoozeOption {
  id: SnoozeOptionId
  label: string
  until: Date
}

// Mornings start at 8, like Superhuman's.
const MORNING_HOUR = 8
// "Later today" stops being offered once it would land after 9 PM.
const LATE_HOUR = 21

function atMorning(day: Date, addDays: number): Date {
  const d = new Date(day)
  d.setDate(d.getDate() + addDays)
  d.setHours(MORNING_HOUR, 0, 0, 0)
  return d
}

/** The quick picks for `now`, soonest first. */
export function snoozeOptions(now: Date): SnoozeOption[] {
  const options: SnoozeOption[] = []

  // Three hours out, rounded up to the hour, while that is still today.
  const later = new Date(now)
  later.setHours(later.getHours() + 3, 0, 0, 0)
  if (now.getMinutes() || now.getSeconds() || now.getMilliseconds()) later.setHours(later.getHours() + 1)
  if (later.getDate() === now.getDate() && later.getHours() <= LATE_HOUR) {
    options.push({ id: 'later-today', label: 'Later today', until: later })
  }

  options.push({ id: 'tomorrow', label: 'Tomorrow', until: atMorning(now, 1) })

  // Saturday morning; on a weekend, the next one.
  const day = now.getDay() // 0 Sunday … 6 Saturday
  const toSaturday = day === 6 ? 7 : 6 - day
  options.push({ id: 'weekend', label: day === 0 || day === 6 ? 'Next weekend' : 'This weekend', until: atMorning(now, toSaturday) })

  // Monday morning of next week.
  const toMonday = day === 0 ? 1 : 8 - day
  options.push({ id: 'next-week', label: 'Next week', until: atMorning(now, toMonday) })

  // Tomorrow can coincide with the weekend or next week (Fri → Sat, Sun → Mon);
  // keep the first of any two that land on the same time.
  const seen = new Set<number>()
  return options.filter((o) => {
    const t = o.until.getTime()
    if (seen.has(t)) return false
    seen.add(t)
    return true
  })
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** "Today, 3:00 PM", "Tomorrow, 8:00 AM" or "Sat, Dec 20, 8:00 AM". */
export function formatSnoozeTime(until: Date, now: Date): string {
  const time = until.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (sameDay(until, now)) return `Today, ${time}`
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  if (sameDay(until, tomorrow)) return `Tomorrow, ${time}`
  const date = until.toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric',
    ...(until.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
  return `${date}, ${time}`
}

/** A `datetime-local` field's value as a Date, or null when empty, invalid or not in the future. */
export function parseCustomSnooze(value: string, now: Date): Date | null {
  if (!value) return null
  const d = new Date(value)
  if (Number.isNaN(d.getTime()) || d.getTime() <= now.getTime()) return null
  return d
}

/** The `datetime-local` value for a Date, in local time. */
export function toDateTimeLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
