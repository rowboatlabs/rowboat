import { senderAddress } from '@x/shared/src/email-vip.js'

// The inbox's views and which rows each shows (2026-12-18, 18:00 IST email
// cycle, Split Inbox / VIP triage). Pulled out of email-view so the VIP view,
// Tab cycling and auto-advance (which opens the next row of the same list,
// lib/email-undo neighbourAfterRemoval) can be tested as one rule.

export type InboxFilter = 'all' | 'vip' | 'important' | 'reply-ready' | 'other' | 'snoozed' | 'reminders' | 'outbox'

/** The split inbox Tab walks, in order; Shift+Tab walks it backwards. */
export const CYCLED_VIEWS = ['vip', 'important', 'other', 'all'] as const
export type CycledView = typeof CYCLED_VIEWS[number]

export const CYCLED_VIEW_NAMES: Record<CycledView, string> = {
  vip: 'VIP', important: 'Important', other: 'Everything else', all: 'All mail',
}

/**
 * The view Tab (dir 1) or Shift+Tab (dir -1) goes to. From a view outside the
 * cycle (Reply ready, Snoozed, Reminders, Outbox, Drafts) Tab starts at the first and Shift+Tab
 * at the last.
 */
export function cycleInboxView(current: InboxFilter | 'drafts', dir: 1 | -1): CycledView {
  const at = (CYCLED_VIEWS as readonly string[]).indexOf(current)
  if (at < 0) return dir === 1 ? CYCLED_VIEWS[0] : CYCLED_VIEWS[CYCLED_VIEWS.length - 1]
  return CYCLED_VIEWS[(at + dir + CYCLED_VIEWS.length) % CYCLED_VIEWS.length]
}

/**
 * The rows an inbox view lists, in order: the j/k cursor's domain and the
 * list auto-advance walks. VIP spans both sections so a thread shows there the
 * moment its sender is made VIP, before the reload moves it to Important.
 */
export function inboxViewRows<T>(filter: Exclude<InboxFilter, 'reply-ready' | 'snoozed' | 'reminders' | 'outbox'>, rows: {
  needsYou: T[]
  waiting: T[]
  other: T[]
  isVip: (thread: T) => boolean
}): T[] {
  const important = [...rows.needsYou, ...rows.waiting]
  if (filter === 'vip') return [...important, ...rows.other].filter(rows.isVip)
  if (filter === 'important') return important
  if (filter === 'other') return rows.other
  return [...important, ...rows.other]
}

/**
 * Whose VIP status `v` toggles on a thread: the newest sender who is not the
 * user (a thread the user replied to last is still about the other person),
 * else whoever started it. Lowercased bare address, or '' when there is none.
 */
export function vipCandidate(
  thread: { from?: string; messages: Array<{ from?: string }> },
  selfEmail: string | null | undefined,
): string {
  const self = (selfEmail || '').trim().toLowerCase()
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    const address = senderAddress(thread.messages[i].from)
    if (address && address !== self) return address
  }
  return senderAddress(thread.from)
}
