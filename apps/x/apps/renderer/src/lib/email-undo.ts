// Undo for archive and delete in the email view (2026-12-18, Superhuman-style
// triage: `z` undoes, an "Undo" toast offers the same). The mailbox change is
// held for a short window and only sent when it expires, so undoing never has
// to reverse a provider call: Gmail and Outlook both work, and Outlook's
// archive (a folder move that renames message ids) needs no inverse.

// 'mute' (2026-12-20, Shift+M) records the mute and archives, both held.
export type ThreadActionKind = 'archive' | 'trash' | 'snooze' | 'mute'

export interface PendingThreadAction {
  threadId: string
  kind: ThreadActionKind
  /** The thread was open when acted on, so undo reopens it. */
  wasOpen: boolean
  /** ISO wake time, for a snooze. */
  until?: string
  /** Actions taken together on a multi-select (lib/email-selection) share one, so one `z` undoes the batch. */
  group?: string
}

export const UNDO_WINDOW_MS = 5000

export interface PendingThreadActions {
  /** Hold an action; it commits after the window unless undone. A second action on the same thread replaces the first. */
  add(action: PendingThreadAction): void
  /** Cancel the most recent held action and return it, or null when nothing is held. */
  undoLast(): PendingThreadAction | null
  /** Cancel the most recent held action and every held action in its group (a batch); empty when nothing is held. */
  undoLastGroup(): PendingThreadAction[]
  /** Commit every held action now (the view is going away). */
  flushAll(): void
  has(threadId: string): boolean
  /** Anything held, so `z` has something to undo. */
  readonly size: number
}

export function createPendingThreadActions(
  commit: (action: PendingThreadAction) => void,
  windowMs: number = UNDO_WINDOW_MS,
): PendingThreadActions {
  // Insertion order is recency order: undoLast takes the newest.
  const held = new Map<string, { action: PendingThreadAction; timer: ReturnType<typeof setTimeout> }>()

  const take = (threadId: string) => {
    const entry = held.get(threadId)
    if (!entry) return null
    clearTimeout(entry.timer)
    held.delete(threadId)
    return entry.action
  }

  return {
    add(action) {
      take(action.threadId)
      const timer = setTimeout(() => {
        held.delete(action.threadId)
        commit(action)
      }, windowMs)
      held.set(action.threadId, { action, timer })
    },
    undoLast() {
      const newest = [...held.keys()].pop()
      return newest === undefined ? null : take(newest)
    },
    undoLastGroup() {
      const newest = [...held.values()].pop()
      if (!newest) return []
      const group = newest.action.group
      if (group === undefined) return [take(newest.action.threadId)!]
      const ids = [...held.values()].filter((e) => e.action.group === group).map((e) => e.action.threadId)
      return ids.map((id) => take(id)!)
    },
    flushAll() {
      for (const threadId of [...held.keys()]) {
        const action = take(threadId)
        if (action) commit(action)
      }
    },
    has(threadId) {
      return held.has(threadId)
    },
    get size() {
      return held.size
    },
  }
}

/**
 * The thread to open after the open one is archived or deleted: the next row,
 * or the previous one when it was last, or null when it was the only one.
 */
export function neighbourAfterRemoval<T extends { threadId: string }>(list: readonly T[], threadId: string): T | null {
  const index = list.findIndex((t) => t.threadId === threadId)
  if (index < 0) return null
  return list[index + 1] ?? list[index - 1] ?? null
}
