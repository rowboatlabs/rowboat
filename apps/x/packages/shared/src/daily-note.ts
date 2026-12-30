// Today's scratch note (2026-12-23, sprint B5): ⌘⇧J opens
// knowledge/Notes/Daily/<YYYY-MM-DD>.md, made on first use with the date as its
// heading, and the capture box adds a line to its bottom from anywhere. The
// renderer picks the date (the user's own day, not UTC) and main does the
// create-and-append in one place, so these helpers are shared.

export const DAILY_NOTE_DIR = 'knowledge/Notes/Daily';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const pad = (n: number) => String(n).padStart(2, '0');

/** The local calendar day: "2026-12-23". */
export function dailyNoteDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The local time a capture is stamped with: "09:05". */
export function captureTime(now: Date = new Date()): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

export function isDailyNoteDate(date: string): boolean {
  if (!DAY.test(date)) return false;
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function dailyNotePath(date: string): string {
  if (!isDailyNoteDate(date)) throw new Error(`Not a day: ${date}`);
  return `${DAILY_NOTE_DIR}/${date}.md`;
}

/** "Wednesday, December 23, 2026", whatever the machine's locale, so every day's heading reads alike. */
export function dailyNoteTitle(date: string): string {
  if (!isDailyNoteDate(date)) throw new Error(`Not a day: ${date}`);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
}

/** A new day's note: its heading and nothing else. */
export function dailyNoteSeed(date: string): string {
  return `# ${dailyNoteTitle(date)}\n\n`;
}

/**
 * The note with one capture added at the bottom, as a bullet ("- 09:05 text").
 * Further lines of a pasted clip are indented under it, so the clip stays one
 * item. A blank line separates it from a paragraph above (or the markdown
 * would read the bullet as part of that paragraph); consecutive captures stay
 * one list. Nothing to add (blank text) gives the note back unchanged.
 */
export function appendCapture(content: string, text: string, time?: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0]!.trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  if (lines.length === 0) return content;
  const [first, ...rest] = lines;
  const item = [
    `- ${time ? `${time} ` : ''}${first!.trim()}`,
    ...rest.map((l) => (l.trim() ? `  ${l.trimEnd()}` : '')),
  ].join('\n');

  const body = content.replace(/\s+$/, '');
  if (!body) return `${item}\n`;
  const last = body.slice(body.lastIndexOf('\n') + 1);
  // The last line is a list item, or the indented tail of one (an earlier clip).
  const inList = /^\s*([-*+]|\d+[.)])\s/.test(last) || /^\s+\S/.test(last);
  return `${body}\n${inList ? '' : '\n'}${item}\n`;
}
