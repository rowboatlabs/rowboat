import type { TodoBlock, TodoItem } from '@x/shared/dist/todo.js'

// Keyboard triage on Home's to-do list (2026-12-22, sprint T3): the row
// cursor (j/k), reordering (⌥↑/⌥↓) and the inverse moves that let `z` undo
// them. Pure functions over the blocks, so the view and core agree on what a
// move does: these mirror core's moveItem (packages/core/src/todo/fileops.ts).

/** An item's place: `parent` is null for a top-level item. */
export interface FoundItem {
  item: TodoItem
  parent: TodoItem | null
}

export function findItem(blocks: readonly TodoBlock[], key: string): FoundItem | null {
  for (const b of blocks) {
    if (b.kind !== 'item') continue
    if (b.item.key === key) return { item: b.item, parent: null }
    const child = b.item.children.find((c) => c.key === key)
    if (child) return { item: child, parent: b.item }
  }
  return null
}

/** The keys the cursor walks, in screen order: each item, then its steps unless the row is folded. */
export function cursorRows(blocks: readonly TodoBlock[], isFolded: (item: TodoItem) => boolean = () => false): string[] {
  const rows: string[] = []
  for (const b of blocks) {
    if (b.kind !== 'item') continue
    rows.push(b.item.key)
    if (isFolded(b.item)) continue
    for (const c of b.item.children) rows.push(c.key)
  }
  return rows
}

/**
 * The cursor after a step of `delta` rows, clamped at the ends (no wrap, as in
 * the email list). With no cursor, or one whose row has gone, a step down
 * lands on the first row and a step up on the last.
 */
export function stepCursor(rows: readonly string[], current: string | null, delta: number): string | null {
  if (rows.length === 0) return null
  const at = current === null ? -1 : rows.indexOf(current)
  if (at < 0) return delta > 0 ? rows[0] : rows[rows.length - 1]
  return rows[Math.min(rows.length - 1, Math.max(0, at + delta))]
}

/** Where the cursor goes when its row leaves the list: the next row, else the previous. */
export function cursorAfterRemoval(rows: readonly string[], key: string, goneWithIt: readonly string[] = []): string | null {
  const at = rows.indexOf(key)
  if (at < 0) return null
  // A to-do's steps leave with it (2026-12-22, sprint T6): skip past them.
  const gone = new Set([key, ...goneWithIt])
  return rows.slice(at + 1).find((k) => !gone.has(k)) ?? rows.slice(0, at).reverse().find((k) => !gone.has(k)) ?? null
}

export interface MoveOp {
  key: string
  targetKey: string
  position: 'before' | 'after'
}

function siblingsOf(blocks: readonly TodoBlock[], found: FoundItem): TodoItem[] {
  if (found.parent) return found.parent.children
  return blocks.flatMap((b) => (b.kind === 'item' ? [b.item] : []))
}

/**
 * The move one place up (-1) or down (+1) among an item's siblings: steps
 * within their parent, top-level items among top-level items (headings stay
 * where they are, as in core). Null at either end.
 */
export function moveOneStep(blocks: readonly TodoBlock[], key: string, dir: -1 | 1): MoveOp | null {
  const found = findItem(blocks, key)
  if (!found) return null
  const siblings = siblingsOf(blocks, found)
  const at = siblings.indexOf(found.item)
  const target = siblings[at + dir]
  if (!target) return null
  return { key, targetKey: target.key, position: dir < 0 ? 'before' : 'after' }
}

/** The move that puts an item back where it is now: beside its next sibling, else its previous. */
export function placementOf(blocks: readonly TodoBlock[], key: string): MoveOp | null {
  const found = findItem(blocks, key)
  if (!found) return null
  const siblings = siblingsOf(blocks, found)
  const at = siblings.indexOf(found.item)
  if (siblings[at + 1]) return { key, targetKey: siblings[at + 1].key, position: 'before' }
  if (siblings[at - 1]) return { key, targetKey: siblings[at - 1].key, position: 'after' }
  return null
}

/** The screen after a move, as core's moveItem writes it; the blocks unchanged when core would refuse. */
export function applyMove(blocks: readonly TodoBlock[], op: MoveOp): TodoBlock[] {
  const found = findItem(blocks, op.key)
  const target = findItem(blocks, op.targetKey)
  if (!found || !target || found.item === target.item) return [...blocks]
  if (!found.parent && target.parent) return [...blocks]
  if (target.parent === found.item) return [...blocks]

  // Take the item out (copying the parents touched, never mutating).
  let next: TodoBlock[] = blocks.flatMap((b): TodoBlock[] => {
    if (b.kind !== 'item') return [b]
    if (!found.parent && b.item === found.item) return []
    if (found.parent && b.item === found.parent) {
      return [{ kind: 'item', item: { ...b.item, children: b.item.children.filter((c) => c !== found.item) } }]
    }
    return [b]
  })
  // Put it back beside the target.
  if (target.parent) {
    next = next.map((b): TodoBlock => {
      if (b.kind !== 'item' || b.item.key !== target.parent!.key) return b
      const children = [...b.item.children]
      const at = children.findIndex((c) => c.key === op.targetKey)
      children.splice(op.position === 'before' ? at : at + 1, 0, found.item)
      return { kind: 'item', item: { ...b.item, children } }
    })
  } else {
    const at = next.findIndex((b) => b.kind === 'item' && b.item.key === op.targetKey)
    next.splice(op.position === 'before' ? at : at + 1, 0, { kind: 'item', item: found.item })
  }
  return next
}

/** The screen without one item (a held dismiss, which has not reached disk yet). */
export function withoutItem(blocks: readonly TodoBlock[], key: string): TodoBlock[] {
  return blocks.flatMap((b): TodoBlock[] => {
    if (b.kind !== 'item') return [b]
    if (b.item.key === key) return []
    if (!b.item.children.some((c) => c.key === key)) return [b]
    return [{ kind: 'item', item: { ...b.item, children: b.item.children.filter((c) => c.key !== key) } }]
  })
}

/** The screen with one item's checked state, and for a parent its steps', set as core's toggle sets them. */
export function withChecked(blocks: readonly TodoBlock[], key: string, checked: boolean): TodoBlock[] {
  return blocks.map((b): TodoBlock => {
    if (b.kind !== 'item') return b
    if (b.item.key === key) {
      return { kind: 'item', item: { ...b.item, checked, children: b.item.children.map((c) => (c.checked === checked ? c : { ...c, checked })) } }
    }
    if (!b.item.children.some((c) => c.key === key)) return b
    return { kind: 'item', item: { ...b.item, children: b.item.children.map((c) => (c.key === key ? { ...c, checked } : c)) } }
  })
}

/** The list with one top-level item's snooze set, or cleared with null
 * (2026-12-22, sprint T6: `h`). A step has no snooze of its own here: it
 * goes where its parent does. */
export function withSnooze(blocks: readonly TodoBlock[], key: string, until: string | null): TodoBlock[] {
  return blocks.map((b): TodoBlock => {
    if (b.kind !== 'item' || b.item.key !== key) return b
    const item = { ...b.item }
    if (until) item.snoozeUntil = until
    else delete item.snoozeUntil
    return { kind: 'item', item }
  })
}
