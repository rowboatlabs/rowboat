// Dates in lists (2026-12-14). toLocaleTimeString builds a formatter on every
// call, and that was the largest cost of our own when scrolling a stream: each
// row asks two or three times. The formatters are kept; the words are the same.

const SHAPES = {
  /** 10:02 PM */
  time: { hour: 'numeric', minute: '2-digit' },
  /** Sep 1 */
  day: { month: 'short', day: 'numeric' },
  /** Sep 1, 2025 */
  dayYear: { month: 'short', day: 'numeric', year: 'numeric' },
  /** Sep */
  month: { month: 'short' },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const formatters = new Map<keyof typeof SHAPES, Intl.DateTimeFormat>();
let offset: number | null = null;

export function formatWhen(at: Date, shape: keyof typeof SHAPES): string {
  // A formatter holds the zone it was made in, and the phone travels.
  const now = new Date().getTimezoneOffset();
  if (now !== offset) {
    formatters.clear();
    offset = now;
  }
  let formatter = formatters.get(shape);
  if (!formatter) formatters.set(shape, (formatter = new Intl.DateTimeFormat([], SHAPES[shape])));
  return formatter.format(at);
}
