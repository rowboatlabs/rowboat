import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoteIndex, diskNoteIndexIO } from './note_index.js';
import { diskReferencesIO, findReferences } from './note_references.js';

// B4 (2026-12-22): one note's backlinks and mentions on a 5,000-note brain.
// Backlinks come off the index; mentions are grep, then a read of the hits.
// Loose bound for CI; NOTE_REFS_BENCH_OUT keeps the numbers.

const NOTES = 5000;
let root = '';
const results: Record<string, number> = {};

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'note-refs-bench-'));
  await fs.mkdir(path.join(root, 'knowledge', 'People'), { recursive: true });
  await fs.mkdir(path.join(root, 'knowledge', 'Notes'), { recursive: true });
  await fs.writeFile(path.join(root, 'knowledge/People/Ada Lovelace.md'), '---\naliases: [Countess]\n---\n# Ada Lovelace\n');
  await Promise.all(Array.from({ length: NOTES }, (_, i) => {
    const extra = i % 250 === 0 ? 'Met [[People/Ada Lovelace]] today.\n' : i % 100 === 0 ? 'The Countess wrote back.\n' : '';
    return fs.writeFile(path.join(root, 'knowledge', 'Notes', `n${i}.md`), `# Note ${i}\n${'Prose about engines. '.repeat(50)}\n${extra}[[Notes/n${(i + 1) % NOTES}]]\n`);
  }));
});

afterAll(async () => {
  if (process.env.NOTE_REFS_BENCH_OUT) await fs.writeFile(process.env.NOTE_REFS_BENCH_OUT, JSON.stringify(results, null, 2));
  await fs.rm(root, { recursive: true, force: true });
});

describe('references benchmark (5,000 notes)', () => {
  it('finds a note’s backlinks and mentions without reading the brain', async () => {
    const io = diskNoteIndexIO(root);
    const index = new NoteIndex(io);
    await index.ready();
    let reads = 0;
    const refsIO = diskReferencesIO(async (p) => { reads++; return io.read(p); }, root);
    const runs: number[] = [];
    let refs = await findReferences(index.entries(), 'knowledge/People/Ada Lovelace.md', refsIO);
    for (let r = 0; r < 5; r++) {
      const t = performance.now();
      refs = await findReferences(index.entries(), 'knowledge/People/Ada Lovelace.md', refsIO);
      runs.push(performance.now() - t);
    }
    runs.sort((a, b) => a - b);
    results.lookup_median_ms = Math.round(runs[2]! * 10) / 10;
    results.notes_read_per_lookup = reads / 6;
    results.backlinks = refs.backlinks.length;
    results.mentions = refs.mentions.length;
    expect(refs.backlinks).toHaveLength(NOTES / 250);
    // Every 100th note names the Countess, except every 500th, which links instead.
    expect(refs.mentions).toHaveLength(NOTES / 100 - NOTES / 500);
    expect(results.lookup_median_ms).toBeLessThan(1500);
  }, 60_000);
});
