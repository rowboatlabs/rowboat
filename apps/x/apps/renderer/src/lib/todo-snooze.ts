import { todoDateDay, todoDateTime } from '@x/shared/dist/todo.js'
import { localDay } from '@/lib/todo-meta'

// The to-do list's `h` (2026-12-22, Brain & Todo sprint T6) uses email's
// picker and its quick picks (lib/email-snooze); these turn its times into
// the `snooze:` token and back.

/** A picked time as a `snooze:` value, `YYYY-MM-DDTHH:mm` in local time. */
export function snoozeValue(until: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${localDay(until)}T${pad(until.getHours())}:${pad(until.getMinutes())}`
}

/** When a `snooze:` value comes round: its time, or the start of its day
 * (a whole-day snooze is back in Today from that morning's midnight). */
export function snoozeInstant(value: string): Date {
  const [y, m, d] = todoDateDay(value).split('-').map(Number)
  const time = todoDateTime(value)
  const [h, min] = time ? time.split(':').map(Number) : [0, 0]
  return new Date(y, m - 1, d, h, min)
}
