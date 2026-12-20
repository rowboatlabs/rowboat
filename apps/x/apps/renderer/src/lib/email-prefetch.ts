/**
 * Next-thread prefetch (2026-12-20, Superhuman speed: zero-latency j/k and
 * auto-advance). Thread bodies are already in memory; what costs time is
 * mounting a ThreadDetail, whose sandboxed iframes parse and lay out the
 * email. So "prefetch" here means mounting the threads the reader is likely
 * to open next, hidden, so opening one only reveals an already painted
 * detail. This module decides which threads those are and keeps the set
 * bounded; email-view mounts them.
 */

/** How many warmed (never opened) details stay mounted at once. */
export const MAX_WARM_THREADS = 4

/**
 * The threads worth warming for a list position: the focused row itself
 * (Enter opens it), its neighbours (j/k then Enter), and the open thread's
 * neighbours — the next row is where archive, snooze and trash auto-advance
 * to (neighbourAfterRemoval), the previous one when it is last. Nearest
 * first, no duplicates, never the open thread (it is mounted already).
 */
export function prefetchTargets<T extends { threadId: string }>(
  list: readonly T[],
  focusedId: string | null,
  selectedId: string | null,
): string[] {
  const out: string[] = []
  const add = (id: string | undefined) => {
    if (id && id !== selectedId && !out.includes(id)) out.push(id)
  }
  const around = (id: string | null) => {
    if (!id) return
    const index = list.findIndex((t) => t.threadId === id)
    if (index < 0) return
    add(list[index].threadId)
    add(list[index + 1]?.threadId)
    add(list[index - 1]?.threadId)
  }
  around(selectedId)
  around(focusedId)
  return out
}

/**
 * Least-recently-used set of thread ids, oldest first. `ids` come most
 * important first (as prefetchTargets gives them) and move to the end with
 * the first one newest, so when the set overflows `cap` the oldest and then
 * the least likely go first. Returns `current`
 * itself when nothing changes, so a React state update can bail out.
 */
export function touchLru(current: readonly string[], ids: readonly string[], cap: number): readonly string[] {
  if (ids.length === 0) return current
  const kept = current.filter((id) => !ids.includes(id))
  const fresh = ids.filter((id, i) => ids.indexOf(id) === i).reverse()
  const next = cap > 0 ? [...kept, ...fresh].slice(-cap) : []
  if (next.length === current.length && next.every((id, i) => id === current[i])) return current
  return next
}

/** Drops ids no longer in the list (archived, trashed, synced away). Same array when none go. */
export function pruneLru(current: readonly string[], present: ReadonlySet<string>): readonly string[] {
  const next = current.filter((id) => present.has(id))
  return next.length === current.length ? current : next
}
