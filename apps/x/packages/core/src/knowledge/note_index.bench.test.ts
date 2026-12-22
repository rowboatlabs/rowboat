import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NoteIndex, diskNoteIndexIO } from './note_index.js';

// B3 (2026-12-22): what the index costs on a 5,000-note brain against what the
// graph and search paid before it. Bounds are loose so CI noise passes; set
// NOTE_INDEX_BENCH_OUT to a file to keep the numbers.

const NOTES = 5000;
let root = '';
const results: Record<string, number> = {};
const time = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t = performance.now();
  const out = await fn();
  results[label] = Math.round((performance.now() - t) * 100) / 100;
  return out;
};

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'note-index-bench-'));
  const folders = ['People', 'Projects', 'Orgs', 'Topics', 'Inbox'];
  for (const f of folders) await fs.mkdir(path.join(root, 'knowledge', f), { recursive: true });
  await Promise.all(Array.from({ length: NOTES }, (_, i) => {
    const folder = folders[i % folders.length]!;
    const links = [1, 7, 31].map((k) => `[[${folders[(i + k) % folders.length]}/note-${(i + k) % NOTES}]]`).join(' ');
    const body = `---\ntitle: Note ${i}\ntags: [t${i % 40}]\n---\n# Note ${i}\n\n${'Some prose about things. '.repeat(40)}\n\n## Section A\n${links}\n\n## Section B\n#tag${i % 13}\n`;
    return fs.writeFile(path.join(root, 'knowledge', folder, `note-${i}.md`), body);
  }));
});

afterAll(async () => {
  if (process.env.NOTE_INDEX_BENCH_OUT) await fs.writeFile(process.env.NOTE_INDEX_BENCH_OUT, JSON.stringify(results, null, 2));
  await fs.rm(root, { recursive: true, force: true });
});

describe('note index benchmark (5,000 notes)', () => {
  it('builds once, then follows a save for the cost of one note', async () => {
    const io = diskNoteIndexIO(root);
    const paths = (await io.list('knowledge')).map((n) => n.path);
    expect(paths).toHaveLength(NOTES);

    // Before: the graph read every note (one IPC round-trip each, not counted
    // here) and regexed it, on every open and every change to the note list.
    await time('before_graph_read_all_ms', async () => {
      let links = 0;
      let bytes = 0;
      for (const chunk of Array.from({ length: Math.ceil(paths.length / 64) }, (_, i) => paths.slice(i * 64, i * 64 + 64))) {
        const texts = await Promise.all(chunk.map((p) => fs.readFile(path.join(root, p), 'utf8')));
        for (const t of texts) {
          bytes += t.length;
          links += [...t.matchAll(/\[\[([^[\]]+)\]\]/g)].length;
        }
      }
      results.before_graph_payload_kb = Math.round(bytes / 1024);
      return links;
    });
    // Before: search's title pass walked knowledge/ on every keystroke's query.
    await time('before_search_walk_ms', () => io.list('knowledge'));

    const index = new NoteIndex(io);
    const full = await time('index_first_build_ms', () => index.read());
    expect(full.notes).toHaveLength(NOTES);
    results.index_full_payload_kb = Math.round(JSON.stringify(full).length / 1024);

    const target = 'knowledge/People/note-0.md';
    await new Promise((r) => setTimeout(r, 15));
    await fs.appendFile(path.join(root, target), '\n[[Topics/note-42]]\n');
    await time('index_one_save_ms', () => index.apply({ type: 'changed', path: target }));
    const delta = await time('index_delta_read_ms', () => index.read(full));
    expect(delta.full).toBe(false);
    expect(delta.notes.map((n) => n.path)).toEqual([target]);
    expect(delta.notes[0]!.links).toContain('knowledge/Topics/note-42.md');
    results.index_delta_payload_kb = Math.round(JSON.stringify(delta).length / 1024 * 10) / 10;

    await time('index_unrelated_sync_burst_ms', async () => {
      for (let i = 0; i < 300; i++) await index.apply({ type: 'changed', path: `gmail_sync/thread-${i}.md` });
    });

    expect(results.index_one_save_ms).toBeLessThan(50);
    expect(results.index_unrelated_sync_burst_ms).toBeLessThan(50);
  }, 60_000);
});
