// The open thread's reading keys (2026-12-19, 10:00 IST email cycle,
// Superhuman-style): n / p walk the messages, o / Enter fold the one under the
// cursor, ; and : unfold and fold them all, Mod+' shows or hides the quoted
// history. Kept apart from the view so the key map and the folding rules are
// tested without rendering a thread.

export type ReadingAction =
  | { kind: 'step'; delta: 1 | -1 }
  | { kind: 'toggle-focused' }
  | { kind: 'expand-all' }
  | { kind: 'collapse-all' }
  | { kind: 'toggle-quotes' }

interface KeyLike {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

/**
 * The reading action a key press asks for, or null. `messageFocused` is
 * whether n / p have put the cursor on a message yet: until they have,
 * o / Enter keep their list meaning (open / close the thread).
 */
export function readingActionFor(e: KeyLike, isMac: boolean, messageFocused: boolean): ReadingAction | null {
  if (e.altKey) return null
  const mod = isMac ? e.metaKey : e.ctrlKey
  const otherMod = isMac ? e.ctrlKey : e.metaKey
  if (otherMod) return null
  // Mod+' on US layouts; some report the shifted quote, so accept both.
  if (mod) return e.key === "'" || e.key === '"' ? { kind: 'toggle-quotes' } : null
  // ":" needs Shift on most layouts, so Shift is allowed through and the
  // shifted letters (N, P, O) simply match nothing below.
  switch (e.key) {
    case 'n': return { kind: 'step', delta: 1 }
    case 'p': return { kind: 'step', delta: -1 }
    case ';': return { kind: 'expand-all' }
    case ':': return { kind: 'collapse-all' }
    case 'o':
    case 'Enter':
      return messageFocused && !e.shiftKey ? { kind: 'toggle-focused' } : null
  }
  return null
}

/**
 * The messages a thread opens with unfolded: every unread one, and the latest.
 * Older read messages fold to a one-line header (sender, date, snippet).
 */
export function initialExpanded(messages: { unread?: boolean }[]): Set<number> {
  const open = new Set<number>()
  messages.forEach((m, i) => { if (m.unread) open.add(i) })
  if (messages.length > 0) open.add(messages.length - 1)
  return open
}

/**
 * Where n / p put the message cursor. With no cursor yet, the reader is on the
 * latest message, so p goes to the one before it and n lands on the latest.
 */
export function stepMessage(current: number | null, delta: 1 | -1, count: number): number | null {
  if (count === 0) return null
  const from = current ?? count - 1
  return Math.min(Math.max(from + delta, 0), count - 1)
}

/** The message Mod+' acts on: the one under the cursor, else the latest. */
export function quoteTarget(focused: number | null, count: number): number | null {
  if (count === 0) return null
  return focused ?? count - 1
}
