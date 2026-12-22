// How much of a stream its list holds (2026-12-14). The list guesses the height
// of rows it hasn't drawn from those it has, and ours run from one line to
// several screens: on some opens the guess collapsed and it drew the whole
// stream at once, about a second with nothing answering a touch. It holds the
// newest rows instead, and takes more as you scroll up.

export const PAGE_ROWS = 30;

/** What is shown once the stream is on screen: from the message at this offset, about this many rows. */
export interface StreamWindow {
  from: number;
  count: number;
}

type Row = { message: { offset: number } };

/**
 * The first row shown. It stays at the same message as new ones arrive, so
 * nothing moves under you; but a saved stream replaced by a much newer one
 * (you were away for days) is cut to a page more than was shown.
 */
export function windowStart(rows: readonly Row[], shown: StreamWindow | null): number {
  if (!shown) return Math.max(0, rows.length - PAGE_ROWS);
  const first = rows.findIndex((r) => r.message.offset >= shown.from);
  return Math.max(0, first, rows.length - shown.count - PAGE_ROWS);
}

/** The window a page further up; the same one when there is nothing older. */
export function olderWindow(rows: readonly Row[], start: number): StreamWindow {
  const next = Math.max(0, start - PAGE_ROWS);
  return { from: rows[next]?.message.offset ?? 0, count: rows.length - next };
}

type Placed = { id: string; offset: number };

/**
 * The server's latest page over what is here: older messages you scrolled to
 * stay, as do newer ones live delivered after the page was read. Only where
 * the two meet: with a gap between them (you were away longer than a page
 * holds) the older ones go, or the stream would skip what is in the gap.
 */
export function withLatest<T extends Placed>(prev: readonly T[] | null, page: readonly T[]): T[] {
  if (!prev || page.length === 0) return [...page];
  const ids = new Set(page.map((m) => m.id));
  const first = page[0]!.offset;
  const last = page[page.length - 1]!.offset;
  const meets = prev.some((m) => ids.has(m.id));
  return [...(meets ? prev.filter((m) => m.offset < first) : []), ...page, ...prev.filter((m) => m.offset > last && !ids.has(m.id))];
}

/** An older page put before the message it was asked from; unchanged when that one is no longer the first. */
export function withOlder<T extends Placed>(prev: readonly T[], page: readonly T[], before: number): T[] {
  if (prev[0]?.offset !== before) return prev as T[];
  return [...page.filter((m) => m.offset < before), ...prev];
}
