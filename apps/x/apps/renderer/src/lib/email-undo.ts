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

/** What a hold needs of an action (2026-12-22: the to-do list holds its dismissals too, keyed by item). */
export interface HeldAction {
  threadId: string
  group?: string
}

export interface PendingThreadActions<A extends HeldAction = PendingThreadAction> {
  /** Hold an action; it commits after the window unless undone. A second action on the same thread replaces the first. */
  add(action: A): void
  /** Cancel the most recent held action and return it, or null when nothing is held. */
  undoLast(): A | null
  /** Cancel the most recent held action and every held action in its group (a batch); empty when nothing is held. */
  undoLastGroup(): A[]
  /**
   * Commit every held action now (the view or the app is going away). The
   * promise settles once those commits, and any already running, have
   * finished, so a quit can wait for them (2026-12-21, flush on quit).
   */
  flushAll(): Promise<void>
  /** Cancel one held action by its id and return it, or null when it is not held (any more). */
  cancel(threadId: string): A | null
  has(threadId: string): boolean
  /** Anything held, so `z` has something to undo. */
  readonly size: number
  /** Held plus still committing: what a quit has to wait for. */
  readonly busy: number
}

export interface PendingThreadActionsOptions {
  /** Called whenever `busy` changes, so the main process knows whether a quit must wait. */
  onBusyChange?: (busy: number) => void
}

export function createPendingThreadActions<A extends HeldAction = PendingThreadAction>(
  commit: (action: A) => void | Promise<unknown>,
  windowMs: number = UNDO_WINDOW_MS,
  options: PendingThreadActionsOptions = {},
): PendingThreadActions<A> {
  // Insertion order is recency order: undoLast takes the newest.
  const held = new Map<string, { action: A; timer: ReturnType<typeof setTimeout> }>()
  // Commits still running. A mute is two calls in a row, so a quit has to
  // wait for the commit itself, not just for the first call to leave.
  const committing = new Set<Promise<unknown>>()

  let lastBusy = 0
  const notify = () => {
    const busy = held.size + committing.size
    if (busy === lastBusy) return
    lastBusy = busy
    options.onBusyChange?.(busy)
  }

  const run = (action: A) => {
    let done: Promise<unknown>
    try {
      done = Promise.resolve(commit(action))
    } catch (err) {
      done = Promise.reject(err)
    }
    const tracked = done.catch(() => { /* commit reports its own failures */ }).finally(() => {
      committing.delete(tracked)
      notify()
    })
    committing.add(tracked)
  }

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
        run(action)
        notify()
      }, windowMs)
      held.set(action.threadId, { action, timer })
      notify()
    },
    undoLast() {
      const newest = [...held.keys()].pop()
      const action = newest === undefined ? null : take(newest)
      notify()
      return action
    },
    undoLastGroup() {
      const newest = [...held.values()].pop()
      if (!newest) return []
      const group = newest.action.group
      if (group === undefined) {
        const action = take(newest.action.threadId)!
        notify()
        return [action]
      }
      const ids = [...held.values()].filter((e) => e.action.group === group).map((e) => e.action.threadId)
      const actions = ids.map((id) => take(id)!)
      notify()
      return actions
    },
    async flushAll() {
      for (const threadId of [...held.keys()]) {
        const action = take(threadId)
        if (action) run(action)
      }
      notify()
      await Promise.all([...committing])
    },
    cancel(threadId) {
      const action = take(threadId)
      notify()
      return action
    },
    has(threadId) {
      return held.has(threadId)
    },
    get size() {
      return held.size
    },
    get busy() {
      return held.size + committing.size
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
