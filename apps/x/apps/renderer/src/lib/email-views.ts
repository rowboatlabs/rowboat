import { senderAddress } from '@x/shared/src/email-vip.js'

// The inbox's views and which rows each shows (2026-12-18, 18:00 IST email
// cycle, Split Inbox / VIP triage). Pulled out of email-view so the VIP view,
// Tab cycling and auto-advance (which opens the next row of the same list,
// lib/email-undo neighbourAfterRemoval) can be tested as one rule.

/** `split:<id>` is a custom split (2026-12-19, shared email-splits). */
export type SplitView = `split:${string}`
export type InboxFilter = 'all' | 'vip' | 'important' | 'reply-ready' | 'other' | 'snoozed' | 'reminders' | 'outbox' | 'muted' | SplitView

export const splitView = (id: string): SplitView => `split:${id}`
/** The split id of a split view, else null. */
export function splitIdOf(filter: InboxFilter | 'drafts'): string | null {
  return filter.startsWith('split:') ? filter.slice('split:'.length) : null
}

/** The split inbox Tab walks, in order; Shift+Tab walks it backwards. */
export const CYCLED_VIEWS = ['vip', 'important', 'other', 'all'] as const
export type CycledView = typeof CYCLED_VIEWS[number]

export const CYCLED_VIEW_NAMES: Record<CycledView, string> = {
  vip: 'VIP', important: 'Important', other: 'Everything else', all: 'All mail',
}

/** One tab of the split tab bar: a fixed view or a custom split. */
export type InboxTab = CycledView | SplitView

/**
 * The tab bar, left to right, which is also what Tab walks and 1–9 pick
 * (2026-12-19): VIP, then the custom splits in their order, then Important,
 * Everything else and All. Custom splits sit next to VIP because they are,
 * like VIP, slices the user chose; the classifier's sections follow.
 */
export function inboxTabs(splitIds: readonly string[] = []): InboxTab[] {
  return ['vip', ...splitIds.map(splitView), 'important', 'other', 'all']
}

/**
 * The view Tab (dir 1) or Shift+Tab (dir -1) goes to. From a view outside the
 * cycle (Reply ready, Snoozed, Reminders, Outbox, Muted, Drafts) Tab starts at the first and Shift+Tab
 * at the last.
 */
export function cycleInboxView(current: InboxFilter | 'drafts', dir: 1 | -1, tabs: readonly InboxTab[] = CYCLED_VIEWS): InboxTab {
  const at = (tabs as readonly string[]).indexOf(current)
  if (at < 0) return dir === 1 ? tabs[0] : tabs[tabs.length - 1]
  return tabs[(at + dir + tabs.length) % tabs.length]
}

/**
 * The rows an inbox view lists, in order: the j/k cursor's domain and the
 * list auto-advance walks. VIP spans both sections so a thread shows there the
 * moment its sender is made VIP, before the reload moves it to Important.
 */
export function inboxViewRows<T>(filter: Exclude<InboxFilter, 'reply-ready' | 'snoozed' | 'reminders' | 'outbox' | 'muted'>, rows: {
  needsYou: T[]
  waiting: T[]
  other: T[]
  isVip: (thread: T) => boolean
  /** The custom split a thread lists in (shared threadSplitId), for split views. */
  splitOf?: (thread: T) => string | null
}): T[] {
  const important = [...rows.needsYou, ...rows.waiting]
  // A split spans both sections, like VIP: Important's rows first, then the rest.
  const split = splitIdOf(filter)
  if (split !== null) return [...important, ...rows.other].filter((t) => rows.splitOf?.(t) === split)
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

/**
 * A tab's live unread count (2026-12-19): core's unread ids for the whole
 * inbox, less those read, archived or moved out here since, plus loaded
 * unread rows that belong to it now (a split made or a sender moved here
 * since). `pending` are rows leaving under an undo window.
 */
export function liveUnreadCount<T extends { threadId: string; unread?: boolean }>(
  coreIds: readonly string[],
  loaded: Iterable<T>,
  belongs: (thread: T) => boolean,
  pending: ReadonlySet<string>,
): number {
  const byId = new Map<string, T>()
  for (const t of loaded) byId.set(t.threadId, t)
  const ids = new Set(coreIds.filter((id) => {
    const thread = byId.get(id)
    return !thread || (thread.unread === true && belongs(thread))
  }))
  for (const thread of byId.values()) if (thread.unread && belongs(thread)) ids.add(thread.threadId)
  for (const id of pending) ids.delete(id)
  return ids.size
}
