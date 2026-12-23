import { appendCapture, dailyNotePath, dailyNoteSeed } from '@x/shared/dist/daily-note.js';

// Today's scratch note on disk (2026-12-23, sprint B5). Opening it makes it on
// first use; a capture makes it too if need be, then adds one line at its
// bottom. Each is a read and a write, so the calls for one note run one after
// another: two quick captures (⌘⇧D, Enter, ⌘⇧D, Enter) must not both read the
// note before either writes, or the second would drop the first.

export interface DailyNoteIO {
  /** The note's text, or null when there is no such file. */
  read(path: string): Promise<string | null>;
  write(path: string, data: string): Promise<void>;
}

export interface DailyNoteResult {
  path: string;
  created: boolean;
}

const tails = new Map<string, Promise<unknown>>();

function oneAtATime<T>(key: string, run: () => Promise<T>): Promise<T> {
  const prev = tails.get(key) ?? Promise.resolve();
  const next = prev.then(run, run);
  const tail = next.catch(() => undefined);
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return next;
}

/** Today's note, made with its date heading if it is not there yet. An existing note is never rewritten. */
export function ensureDailyNote(io: DailyNoteIO, date: string): Promise<DailyNoteResult> {
  const path = dailyNotePath(date);
  return oneAtATime(path, async () => {
    if ((await io.read(path)) !== null) return { path, created: false };
    await io.write(path, dailyNoteSeed(date));
    return { path, created: true };
  });
}

/** Add one capture at the bottom of the day's note, making the note first if need be. */
export function captureToDailyNote(io: DailyNoteIO, date: string, text: string, time?: string): Promise<DailyNoteResult> {
  const path = dailyNotePath(date);
  return oneAtATime(path, async () => {
    const existing = await io.read(path);
    const before = existing ?? dailyNoteSeed(date);
    const after = appendCapture(before, text, time);
    if (existing === null || after !== existing) await io.write(path, after);
    return { path, created: existing === null };
  });
}
