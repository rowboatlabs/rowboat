import { todoDateDay, todoDateTime, type TodoItem } from '@x/shared/dist/todo.js'

// Display helpers for a to-do's due, snooze and priority tokens
// (2026-12-21, Brain & Todo sprint T1). Core owns parsing; the renderer
// only shows the fields and hands edited text back.

/** The item with its token fields cleared. An inline edit's draft holds the
 * tokens as text, and core reads them back into fields on save, so a token
 * the user deleted clears its field. */
export function withoutTokens(item: TodoItem): TodoItem {
  const rest = { ...item }
  delete rest.due
  delete rest.snoozeUntil
  delete rest.priority
  return rest
}

/** YYYY-MM-DD for a date in local time — the form the tokens use. */
export function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** "Today", "Tomorrow", "Yesterday", or "Dec 22" (with the year when it
 * isn't this one) for a YYYY-MM-DD day. */
export function dayLabel(day: string, now: Date = new Date()): string {
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diff = Math.round((date.getTime() - today.getTime()) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(y !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
}

/** A due or snooze value for a chip: "Tomorrow", or "Fri 3:00 PM" with its
 * time (2026-12-22, sprint T5: values may carry a local time). */
export function whenLabel(value: string, now: Date = new Date()): string {
  const day = dayLabel(todoDateDay(value), now)
  const time = todoDateTime(value)
  if (!time) return day
  const [h, m] = time.split(':').map(Number)
  return `${day} ${new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
}
