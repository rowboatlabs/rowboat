import { describe, expect, it } from 'vitest';
import { captureToDailyNote, ensureDailyNote, type DailyNoteIO } from './daily_note.js';

const PATH = 'knowledge/Notes/Daily/2026-12-23.md';
const SEED = '# Wednesday, December 23, 2026\n\n';

/** A disk whose reads and writes each take a turn of the event loop, so unserialized calls would interleave. */
function disk(files: Record<string, string> = {}) {
  const writes: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const io: DailyNoteIO = {
    async read(p) { await tick(); return files[p] ?? null; },
    async write(p, d) { await tick(); files[p] = d; writes.push(p); },
  };
  return { files, writes, io };
}

describe('daily note on disk (B5)', () => {
  it('makes today’s note with its heading, once', async () => {
    const { files, writes, io } = disk();
    expect(await ensureDailyNote(io, '2026-12-23')).toEqual({ path: PATH, created: true });
    expect(files[PATH]).toBe(SEED);
    expect(await ensureDailyNote(io, '2026-12-23')).toEqual({ path: PATH, created: false });
    expect(writes).toHaveLength(1);
  });

  it('never rewrites a note that is already there', async () => {
    const { files, writes, io } = disk({ [PATH]: 'my own words' });
    await ensureDailyNote(io, '2026-12-23');
    expect(files[PATH]).toBe('my own words');
    expect(writes).toHaveLength(0);
  });

  it('captures into a note it makes on the way', async () => {
    const { files, io } = disk();
    expect(await captureToDailyNote(io, '2026-12-23', 'call Sam', '09:05')).toEqual({ path: PATH, created: true });
    expect(files[PATH]).toBe(`${SEED}- 09:05 call Sam\n`);
  });

  it('keeps every one of several captures made at once, in order', async () => {
    const { files, io } = disk();
    await Promise.all([
      ensureDailyNote(io, '2026-12-23'),
      ...['one', 'two', 'three', 'four'].map((t, i) => captureToDailyNote(io, '2026-12-23', t, `09:0${i}`)),
    ]);
    expect(files[PATH]).toBe(`${SEED}- 09:00 one\n- 09:01 two\n- 09:02 three\n- 09:03 four\n`);
  });

  it('goes on after a failed write', async () => {
    const { files, io } = disk();
    let fail = true;
    const flaky: DailyNoteIO = { read: io.read, write: async (p, d) => { if (fail) { fail = false; throw new Error('disk full'); } await io.write(p, d); } };
    await expect(captureToDailyNote(flaky, '2026-12-23', 'lost')).rejects.toThrow('disk full');
    await captureToDailyNote(flaky, '2026-12-23', 'kept', '10:00');
    expect(files[PATH]).toBe(`${SEED}- 10:00 kept\n`);
  });

  it('refuses a date that is not a day, before touching the disk', async () => {
    const { writes, io } = disk();
    expect(() => captureToDailyNote(io, '../../etc', 'x')).toThrow();
    expect(writes).toHaveLength(0);
  });
});
