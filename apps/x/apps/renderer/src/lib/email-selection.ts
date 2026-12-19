// Multi-select in the email list (2026-12-19, Superhuman-style batch triage):
// `x` picks the cursor row, Shift+J/K (or Shift+↓/↑) extend the pick as the
// cursor moves, Mod+A picks every row on screen, and the triage keys then act
// on all of them at once. These helpers are the pure part: which rows a pick
// covers, and where the cursor and the open thread land when they leave.

/** `x`: add the row, or drop it when it is already picked. */
export function togglePicked(picked: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(picked)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

/**
 * Shift+click: every row from the anchor (the last row picked by hand) to the
 * clicked one, inclusive, added to the pick. With no anchor on screen, only
 * the clicked row.
 */
export function pickRange(
  picked: ReadonlySet<string>,
  order: readonly string[],
  anchor: string | null,
  to: string,
): Set<string> {
  const next = new Set(picked)
  const end = order.indexOf(to)
  if (end < 0) return next
  const start = anchor === null ? -1 : order.indexOf(anchor)
  if (start < 0) {
    next.add(to)
    return next
  }
  const [lo, hi] = start <= end ? [start, end] : [end, start]
  for (const id of order.slice(lo, hi + 1)) next.add(id)
  return next
}

/**
 * Shift+J / Shift+K: the cursor row joins the pick, the cursor moves one row,
 * and the row it lands on joins too, as in a text selection extended by
 * arrows. Returns the new pick and the new cursor; at either end of the list
 * the cursor stays.
 */
export function extendPick(
  picked: ReadonlySet<string>,
  order: readonly string[],
  cursor: string | null,
  delta: 1 | -1,
): { picked: Set<string>; cursor: string | null } {
  const next = new Set(picked)
  const index = cursor === null ? -1 : order.indexOf(cursor)
  if (index < 0) {
    // No cursor yet: start the pick at the first (or last) row.
    const first = delta === 1 ? order[0] : order[order.length - 1]
    if (first !== undefined) next.add(first)
    return { picked: next, cursor: first ?? null }
  }
  next.add(order[index])
  const landed = order[Math.min(Math.max(index + delta, 0), order.length - 1)]
  next.add(landed)
  return { picked: next, cursor: landed }
}

/** The pick, limited to rows still on screen, in list order. */
export function pickedInOrder(picked: ReadonlySet<string>, order: readonly string[]): string[] {
  return order.filter((id) => picked.has(id))
}

/**
 * Drops picked rows that left the list (archived, filtered out, another view).
 * Returns the same set when nothing changed, so a React state update is a no-op.
 */
export function prunePicked(picked: ReadonlySet<string>, order: readonly string[]): ReadonlySet<string> {
  if (picked.size === 0) return picked
  const onScreen = new Set(order)
  for (const id of picked) {
    if (!onScreen.has(id)) return new Set([...picked].filter((p) => onScreen.has(p)))
  }
  return picked
}

/**
 * The row to open (or put the cursor on) after a batch leaves: the first row
 * after the removed one that is not itself leaving, else the nearest before
 * it, else null.
 */
export function neighbourAfterBatch<T extends { threadId: string }>(
  list: readonly T[],
  threadId: string,
  leaving: ReadonlySet<string>,
): T | null {
  const index = list.findIndex((t) => t.threadId === threadId)
  if (index < 0) return null
  for (let i = index + 1; i < list.length; i++) if (!leaving.has(list[i].threadId)) return list[i]
  for (let i = index - 1; i >= 0; i--) if (!leaving.has(list[i].threadId)) return list[i]
  return null
}

/**
 * What a toggle key does to a mixed pick, like a tri-state checkbox: if any
 * picked row lacks the state, they all get it; only when every row has it
 * does it come off. `u` on three read and one unread marks all four read.
 */
export function batchTurnsOn(states: readonly boolean[]): boolean {
  return states.some((on) => !on)
}

/** "3 conversations" / "1 conversation". */
export function conversations(count: number): string {
  return `${count} conversation${count === 1 ? '' : 's'}`
}
