import { todoDateDay, todoDateTime, type TodoBlock, type TodoItem } from '@x/shared/dist/todo.js'
import { dayLabel, localDay } from '@/lib/todo-meta'
import { snoozeInstant } from '@/lib/todo-snooze'

// Today / Upcoming / Someday / Done (2026-12-22, Brain & Todo sprint T5),
// with All — the file as it is — first, so a list nobody has dated yet does
// not open on an empty tab (agreed with the DRI). Rules, per top-level item;
// a step goes where its parent does:
//
//   Done      checked
//   Upcoming  snoozed to a later day, or due on a later day
//   Today     due today or earlier (earlier = overdue, shown first), or a
//             snooze that has come round (agreed with the DRI: it resurfaces)
//   Someday   neither a due day nor a snooze
//
// A snooze decides before a due: snoozing an overdue item parks it in
// Upcoming until the snooze day, when it comes back to Today, still overdue.

export type TodoViewId = 'all' | 'today' | 'upcoming' | 'someday' | 'done'

export const TODO_VIEWS: { id: TodoViewId; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'someday', label: 'Someday' },
  { id: 'done', label: 'Done' },
]

/** When a due or snooze value is, in local time: a whole day is its end. */
function instant(value: string): number {
  const [y, m, d] = todoDateDay(value).split('-').map(Number)
  const time = todoDateTime(value)
  if (!time) return new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
  const [h, min] = time.split(':').map(Number)
  return new Date(y, m - 1, d, h, min).getTime()
}

/** Past due: an earlier day, or today past its time. */
export function isOverdue(item: Pick<TodoItem, 'due' | 'checked'>, now: Date = new Date()): boolean {
  return Boolean(item.due && !item.checked && instant(item.due) < now.getTime())
}

/** Snoozed to a later moment: a later day, or later today at a time. */
export function isSnoozed(item: Pick<TodoItem, 'snoozeUntil'>, now: Date = new Date()): boolean {
  if (!item.snoozeUntil) return false
  const day = todoDateDay(item.snoozeUntil)
  const today = localDay(now)
  if (day !== today) return day > today
  const time = todoDateTime(item.snoozeUntil)
  return time !== null && instant(item.snoozeUntil) > now.getTime()
}

/** The next moment a snoozed top-level item comes back to Today, or null
 * when none is snoozed (2026-12-22, sprint T6): the view sets a timer for
 * it, so a snooze resurfaces with nobody touching the list. */
export function nextResurface(blocks: readonly TodoBlock[], now: Date = new Date()): Date | null {
  let next: number | null = null
  for (const b of blocks) {
    if (b.kind !== 'item' || b.item.checked || !isSnoozed(b.item, now)) continue
    const at = snoozeInstant(b.item.snoozeUntil!).getTime()
    if (next === null || at < next) next = at
  }
  return next === null ? null : new Date(next)
}

/** Which tab a top-level item lives on (All aside). */
export function viewOf(item: TodoItem, now: Date = new Date()): Exclude<TodoViewId, 'all'> {
  if (item.checked) return 'done'
  if (isSnoozed(item, now)) return 'upcoming'
  // A snooze that has come round brings the item back, whatever its due.
  if (item.snoozeUntil) return 'today'
  if (item.due) return todoDateDay(item.due) > localDay(now) ? 'upcoming' : 'today'
  return 'someday'
}

/** One line of a tab: a group heading, or one of the file's blocks by its index. */
export type ViewRow =
  | { kind: 'group'; id: string; label: string; tone?: 'overdue' }
  | { kind: 'block'; index: number; block: TodoBlock }

/** The moment an Upcoming item comes up: its snooze while snoozed, else its due. */
function comesUp(item: TodoItem, now: Date): string {
  return isSnoozed(item, now) ? item.snoozeUntil! : item.due!
}

/** A timed value before a whole day on the same day; the file's order breaks ties. */
function byWhen(a: string, b: string): number {
  const day = todoDateDay(a).localeCompare(todoDateDay(b))
  if (day !== 0) return day
  return (todoDateTime(a) ?? '99:99').localeCompare(todoDateTime(b) ?? '99:99')
}

/** "Thu, Dec 24", with Today / Tomorrow in words. */
function groupDayLabel(day: string, now: Date): string {
  const label = dayLabel(day, now)
  if (label === 'Today' || label === 'Tomorrow') return label
  const [y, m, d] = day.split('-').map(Number)
  return `${new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short' })}, ${label}`
}

/** What a tab shows, top to bottom. */
export function viewRows(blocks: readonly TodoBlock[], view: TodoViewId, now: Date = new Date()): ViewRow[] {
  const all: ViewRow[] = blocks.map((block, index) => ({ kind: 'block', index, block }))
  if (view === 'all') return all
  const items = all.filter((r): r is Extract<ViewRow, { kind: 'block' }> & { block: { kind: 'item'; item: TodoItem } } =>
    r.kind === 'block' && r.block.kind === 'item' && viewOf(r.block.item, now) === view)
  const itemOf = (r: (typeof items)[number]) => r.block.item

  if (view === 'today') {
    const overdue = items.filter((r) => isOverdue(itemOf(r), now)).sort((a, b) => byWhen(itemOf(a).due!, itemOf(b).due!))
    const rest = items.filter((r) => !isOverdue(itemOf(r), now))
      .sort((a, b) => byWhen(itemOf(a).due ?? '9999-12-31', itemOf(b).due ?? '9999-12-31'))
    if (overdue.length === 0) return rest
    return [
      { kind: 'group', id: 'overdue', label: 'Overdue', tone: 'overdue' },
      ...overdue,
      ...(rest.length > 0 ? [{ kind: 'group' as const, id: 'today', label: 'Today' }, ...rest] : []),
    ]
  }
  if (view === 'upcoming') {
    const sorted = [...items].sort((a, b) => byWhen(comesUp(itemOf(a), now), comesUp(itemOf(b), now)))
    const out: ViewRow[] = []
    let day = ''
    for (const r of sorted) {
      const d = todoDateDay(comesUp(itemOf(r), now))
      if (d !== day) {
        day = d
        out.push({ kind: 'group', id: d, label: groupDayLabel(d, now) })
      }
      out.push(r)
    }
    return out
  }
  return items
}

/** The badge on each tab: open items (Done counts checked ones still on the list). */
export function viewCounts(blocks: readonly TodoBlock[], now: Date = new Date()): Record<TodoViewId, number> & { overdue: number } {
  const counts = { all: 0, today: 0, upcoming: 0, someday: 0, done: 0, overdue: 0 }
  for (const b of blocks) {
    if (b.kind !== 'item') continue
    const view = viewOf(b.item, now)
    counts[view] += 1
    if (view !== 'done') counts.all += 1
    if (view === 'today' && isOverdue(b.item, now)) counts.overdue += 1
  }
  return counts
}

/** The next tab to the right (or left), wrapping. */
export function cycleView(view: TodoViewId, delta: 1 | -1): TodoViewId {
  const at = TODO_VIEWS.findIndex((v) => v.id === view)
  return TODO_VIEWS[(at + delta + TODO_VIEWS.length) % TODO_VIEWS.length].id
}

/** Reordering means the file's order, which only All and Someday show. */
export function viewKeepsFileOrder(view: TodoViewId): boolean {
  return view === 'all' || view === 'someday'
}
