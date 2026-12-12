// Which day floats over the stream (2026-12-11, desktop #1635 "calm session
// view", issue #1636): the day of the last divider that has gone above the
// line the floating chip sits on. Pure, so it runs in the Node tests; the
// screen measures the dividers that are mounted and asks here.

/** A mounted day divider: its row's index in the list, and its top and bottom edges (window y). */
export type MeasuredDivider = { index: number; top: number; bottom: number };

/**
 * The row whose day floats, or null for none (the top of the stream, or its
 * first divider still under the line). `visibleRow` is any row on screen, for
 * when no divider is mounted: then every mounted row is one day, whose divider
 * is far above. While the next divider is within `chipHeight` of the line its
 * own chip is about to sit where the floating one does, so nothing floats
 * (two chips overlapped there on the simulator, 2026-12-12).
 */
export function floatingDayRow(dividers: readonly MeasuredDivider[], line: number, visibleRow: number | null, chipHeight = 24): number | null {
  const sorted = [...dividers].sort((a, b) => a.index - b.index);
  let above: number | null = null;
  for (const d of sorted) {
    if (d.bottom > line) {
      if (d.top < line + chipHeight) return null;
      // The first divider still below the line: the day before it holds the top.
      return above ?? (d.index > 0 ? d.index - 1 : null);
    }
    above = d.index;
  }
  return above ?? visibleRow;
}
