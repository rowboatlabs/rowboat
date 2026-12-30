import { describe, expect, it, vi } from 'vitest';
import { CHANGE_LOG_LIMIT, NoteIndex, type NoteIndexIO } from './note_index.js';

/** An in-memory knowledge tree that counts what the index asks of it. */
function memoryDisk(initial: Record<string, string> = {}) {
  const files = new Map<string, { content: string; mtimeMs: number }>();
  let clock = 1;
  const put = (p: string, content: string) => files.set(p, { content, mtimeMs: clock++ });
  for (const [p, c] of Object.entries(initial)) put(p, c);
  const calls = { list: 0, stat: 0, read: 0 };
  const io: NoteIndexIO = {
    async list(dir) {
      calls.list++;
      const prefix = `${dir}/`;
      return [...files].filter(([p]) => p.startsWith(prefix) && p.toLowerCase().endsWith('.md'))
        .map(([p, f]) => ({ path: p, mtimeMs: f.mtimeMs }));
    },
    async stat(p) {
      calls.stat++;
      const f = files.get(p);
      if (f) return f.mtimeMs;
      return [...files.keys()].some((k) => k.startsWith(`${p}/`)) ? 'dir' : null;
    },
    async read(p) {
      calls.read++;
      return files.get(p)?.content ?? null;
    },
  };
  return { io, files, put, calls, reset: () => Object.assign(calls, { list: 0, stat: 0, read: 0 }) };
}

const byPath = (notes: { path: string }[]) => notes.map((n) => n.path).sort();

describe('NoteIndex', () => {
  it('reads every note once, on first use, and ignores events before that', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': '# Alpha\n[[B]]', 'knowledge/B.md': 'b', 'knowledge/x.xlsx': '' });
    const index = new NoteIndex(disk.io);
    await index.apply({ type: 'changed', path: 'knowledge/A.md' });
    expect(disk.calls.read).toBe(0);
    const first = await index.read();
    expect(first.full).toBe(true);
    expect(byPath(first.notes)).toEqual(['knowledge/A.md', 'knowledge/B.md']);
    expect(first.notes.find((n) => n.path === 'knowledge/A.md')).toMatchObject({ title: 'Alpha', links: ['knowledge/B.md'] });
    expect(disk.calls).toEqual({ list: 1, stat: 0, read: 2 });
  });

  it('re-reads only the saved note, and hands readers just that change', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a', 'knowledge/B.md': 'b' });
    const onChange = vi.fn();
    const index = new NoteIndex(disk.io, onChange);
    const first = await index.read();
    disk.reset();
    disk.put('knowledge/A.md', '# Renamed\n[[C]] #tag');
    await index.apply({ type: 'changed', path: 'knowledge/A.md', kind: 'file' });
    expect(disk.calls).toEqual({ list: 0, stat: 1, read: 1 });
    expect(onChange).toHaveBeenLastCalledWith({ epoch: index.epoch, version: first.version + 1 });
    const delta = await index.read(first);
    expect(delta.full).toBe(false);
    expect(delta.removed).toEqual([]);
    expect(delta.notes).toEqual([expect.objectContaining({ path: 'knowledge/A.md', title: 'Renamed', links: ['knowledge/C.md'], tags: ['tag'] })]);
  });

  it('skips a note whose mtime did not move (a watcher echo)', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a' });
    const onChange = vi.fn();
    const index = new NoteIndex(disk.io, onChange);
    const first = await index.read();
    onChange.mockClear();
    disk.reset();
    await index.apply({ type: 'changed', path: 'knowledge/A.md' });
    expect(disk.calls.read).toBe(0);
    expect(onChange).not.toHaveBeenCalled();
    expect((await index.read(first)).notes).toEqual([]);
  });

  it('follows creates, deletes and moves of notes', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a' });
    const index = new NoteIndex(disk.io);
    const v0 = await index.read();
    disk.put('knowledge/New.md', 'n');
    await index.apply({ type: 'created', path: 'knowledge/New.md', kind: 'file' });
    disk.files.delete('knowledge/A.md');
    await index.apply({ type: 'deleted', path: 'knowledge/A.md', kind: 'file' });
    const v1 = await index.read(v0);
    expect(byPath(v1.notes)).toEqual(['knowledge/New.md']);
    expect(v1.removed).toEqual(['knowledge/A.md']);

    const moved = disk.files.get('knowledge/New.md')!;
    disk.files.delete('knowledge/New.md');
    disk.files.set('knowledge/People/New.md', moved);
    await index.apply({ type: 'moved', from: 'knowledge/New.md', to: 'knowledge/People/New.md', kind: 'file' });
    const v2 = await index.read(v1);
    expect(byPath(v2.notes)).toEqual(['knowledge/People/New.md']);
    expect(v2.removed).toEqual(['knowledge/New.md']);
  });

  it('drops a deleted folder by prefix and reads in a folder that appeared', async () => {
    const disk = memoryDisk({ 'knowledge/P/a.md': 'a', 'knowledge/P/b.md': 'b', 'knowledge/Q.md': 'q', 'knowledge/PX.md': 'px' });
    const index = new NoteIndex(disk.io);
    const v0 = await index.read();
    disk.files.delete('knowledge/P/a.md');
    disk.files.delete('knowledge/P/b.md');
    disk.reset();
    await index.apply({ type: 'deleted', path: 'knowledge/P', kind: 'dir' });
    expect(disk.calls.read).toBe(0);
    const v1 = await index.read(v0);
    expect(v1.removed.sort()).toEqual(['knowledge/P/a.md', 'knowledge/P/b.md']);
    expect(byPath([...index.entries()])).toEqual(['knowledge/PX.md', 'knowledge/Q.md']);

    disk.put('knowledge/R/x.md', 'x');
    disk.put('knowledge/R/deep/y.md', 'y');
    await index.apply({ type: 'created', path: 'knowledge/R', kind: 'dir' });
    expect(byPath((await index.read(v1)).notes)).toEqual(['knowledge/R/deep/y.md', 'knowledge/R/x.md']);
  });

  it('refreshes each path of a bulk change, and rescans for a pathless one', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a', 'knowledge/B.md': 'b' });
    const index = new NoteIndex(disk.io);
    const v0 = await index.read();
    disk.put('knowledge/A.md', '# A2');
    disk.files.delete('knowledge/B.md');
    await index.apply({ type: 'bulkChanged', paths: ['knowledge/A.md', 'knowledge/B.md', 'gmail_sync/x.md'] });
    const v1 = await index.read(v0);
    expect(v1.notes.map((n) => n.title)).toEqual(['A2']);
    expect(v1.removed).toEqual(['knowledge/B.md']);

    disk.put('knowledge/C.md', 'c');
    disk.reset();
    await index.apply({ type: 'bulkChanged' });
    expect(disk.calls).toEqual({ list: 1, stat: 0, read: 1 });
    expect(byPath((await index.read(v1)).notes)).toEqual(['knowledge/C.md']);
  });

  it('costs nothing for paths outside knowledge/', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a' });
    const index = new NoteIndex(disk.io);
    await index.read();
    disk.reset();
    await index.apply({ type: 'changed', path: 'gmail_sync/thread.md' });
    await index.apply({ type: 'bulkChanged', paths: ['calendar_sync/a.json', 'knowledgeable/x.md'] });
    expect(disk.calls).toEqual({ list: 0, stat: 0, read: 0 });
  });

  it('sends the whole index to a reader from another epoch or too far behind', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'a' });
    const index = new NoteIndex(disk.io);
    const v0 = await index.read();
    expect((await index.read({ epoch: 'old-process', version: v0.version })).full).toBe(true);
    expect((await index.read({ epoch: index.epoch, version: v0.version + 99 })).full).toBe(true);

    for (let i = 0; i <= CHANGE_LOG_LIMIT; i++) disk.put(`knowledge/n${i}.md`, 'x');
    await index.apply({ type: 'bulkChanged' });
    const behind = await index.read(v0);
    expect(behind.full).toBe(true);
    expect(behind.notes).toHaveLength(CHANGE_LOG_LIMIT + 2);
  });

  it('applies events in order even when they arrive faster than reads finish', async () => {
    const disk = memoryDisk({ 'knowledge/A.md': 'v1' });
    const index = new NoteIndex(disk.io);
    const v0 = await index.read();
    disk.put('knowledge/A.md', '# two');
    const a = index.apply({ type: 'changed', path: 'knowledge/A.md' });
    disk.files.delete('knowledge/A.md');
    const b = index.apply({ type: 'deleted', path: 'knowledge/A.md' });
    await Promise.all([a, b]);
    const delta = await index.read(v0);
    expect(delta.notes).toEqual([]);
    expect(delta.removed).toEqual(['knowledge/A.md']);
    expect([...index.entries()]).toEqual([]);
  });
});

it('applies knowledge changes at the end of a large workspace event', async () => {
  const disk = memoryDisk({ 'knowledge/A.md': 'a', 'knowledge/B.md': 'b' });
  const index = new NoteIndex(disk.io);
  const first = await index.read();
  disk.files.delete('knowledge/A.md');
  const paths = Array.from({ length: 150_000 }, (_, i) => `gmail_sync/${i}.md`);
  paths.push('knowledge/A.md');
  await index.apply({ type: 'bulkChanged', paths });
  expect((await index.read(first)).removed).toEqual(['knowledge/A.md']);
  expect(disk.calls.stat).toBe(1);
});

it('replaces an indexed file with a folder and later removes its descendants', async () => {
  const disk = memoryDisk({ 'knowledge/A.md': 'a' });
  const index = new NoteIndex(disk.io);
  const first = await index.read();
  disk.files.delete('knowledge/A.md');
  disk.put('knowledge/A.md/B.md', 'b');
  await index.apply({ type: 'changed', path: 'knowledge/A.md' });
  const changed = await index.read(first);
  expect(changed.removed).toEqual(['knowledge/A.md']);
  expect(byPath(changed.notes)).toEqual(['knowledge/A.md/B.md']);
  disk.files.clear();
  await index.apply({ type: 'deleted', path: 'knowledge/A.md', kind: 'dir' });
  expect((await index.read(changed)).removed).toEqual(['knowledge/A.md/B.md']);
});
