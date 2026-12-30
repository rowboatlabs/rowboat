import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { WorkspaceChangeEvent } from '@x/shared/dist/workspace.js';
import {
  isIndexedNote,
  parseNote,
  type NoteEntry,
  type NoteIndexCursor,
  type NoteIndexDelta,
} from '@x/shared/dist/note-index.js';
import { WorkDir } from '../config/config.js';

// The Brain's note index (B3, 2026-12-22): every markdown note under
// knowledge/ with its title, aliases, tags, headings and outgoing links, read
// once on first use and then kept current by the workspace watcher one file at
// a time. A save re-reads that note; a delete or a move touches only the paths
// it names. Readers ask for what changed since the version they hold, so a
// window never pulls the whole index twice. Separate from knowledge_index.ts,
// the agents' People/Org/Project entity index, which rebuilds in full.

type ChangeEvent = z.infer<typeof WorkspaceChangeEvent>;

/** Disk access, so the tests drive the index with an in-memory tree. Paths are workspace-relative. */
export interface NoteIndexIO {
  /** Every markdown note under `dir`, recursively, with its mtime. A missing dir is empty. */
  list(dir: string): Promise<Array<{ path: string; mtimeMs: number }>>;
  /** The note's mtime, 'dir' for a folder, or null when nothing is there. */
  stat(path: string): Promise<number | 'dir' | null>;
  read(path: string): Promise<string | null>;
}

const ROOT = 'knowledge';
/** How many changed paths the index remembers for readers catching up; past that they get it whole. */
export const CHANGE_LOG_LIMIT = 5000;
const READ_BATCH = 64;

export class NoteIndex {
  readonly epoch = randomUUID();
  private notes = new Map<string, NoteEntry>();
  private version = 0;
  /** Path → the version it last changed at; the log readers catch up from. */
  private changed = new Map<string, number>();
  /** Readers at or past this version can catch up from `changed`. */
  private floor = 0;
  private started = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly io: NoteIndexIO,
    private readonly onChange?: (cursor: NoteIndexCursor) => void,
  ) {}

  /** Read every note, once. Watcher events before this are ignored: the first read sees their result. */
  private start(): void {
    if (this.started) return;
    this.started = true;
    this.enqueue(() => this.reconcile(ROOT));
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    const run = this.queue.then(async () => {
      const before = this.version;
      try {
        await job();
      } catch (err) {
        console.error('[note-index]', err);
      }
      if (this.version !== before) this.onChange?.({ epoch: this.epoch, version: this.version });
    });
    this.queue = run;
    return run;
  }

  /** Follow one watcher event. Only knowledge/ paths cost anything. */
  apply(event: ChangeEvent): Promise<void> {
    if (!this.started) return Promise.resolve();
    let paths: readonly string[] = [];
    switch (event.type) {
      case 'created':
      case 'changed':
      case 'deleted':
        paths = [event.path];
        break;
      case 'moved':
        paths = [event.from, event.to];
        break;
      case 'bulkChanged':
        if (!event.paths) return this.enqueue(() => this.reconcile(ROOT));
        paths = event.paths;
        break;
    }
    const mine = paths.filter((p) => p === ROOT || p.startsWith(`${ROOT}/`));
    if (mine.length === 0) return Promise.resolve();
    return this.enqueue(async () => {
      for (const p of mine) await this.refresh(p);
    });
  }

  /** Bring one path up to date with the disk: a note, a folder, or something now gone. */
  private async refresh(p: string): Promise<void> {
    const stat = await this.io.stat(p);
    if (stat === 'dir') {
      this.remove(p);
      return this.reconcile(p);
    }
    if (stat === null) {
      if (this.notes.has(p)) this.remove(p);
      else this.removeUnder(p);
      return;
    }
    if (isIndexedNote(p)) await this.upsert(p, stat);
  }

  /** Make the index under `dir` match a listing of it, re-reading only notes whose mtime moved. */
  private async reconcile(dir: string): Promise<void> {
    const listed = await this.io.list(dir);
    const present = new Set(listed.map((n) => n.path));
    const stale = listed.filter((n) => this.notes.get(n.path)?.mtimeMs !== n.mtimeMs);
    // Read in parallel batches: the first build is thousands of files.
    for (let i = 0; i < stale.length; i += READ_BATCH) {
      const batch = stale.slice(i, i + READ_BATCH);
      const texts = await Promise.all(batch.map((n) => this.io.read(n.path)));
      batch.forEach((n, j) => {
        const content = texts[j];
        if (content === null || content === undefined) this.remove(n.path);
        else this.set(n.path, content, n.mtimeMs);
      });
    }
    const prefix = `${dir}/`;
    for (const p of [...this.notes.keys()]) {
      if (p.startsWith(prefix) && !present.has(p)) this.remove(p);
    }
  }

  private async upsert(p: string, mtimeMs: number): Promise<void> {
    if (this.notes.get(p)?.mtimeMs === mtimeMs) return;
    const content = await this.io.read(p);
    if (content === null) {
      this.remove(p);
      return;
    }
    this.set(p, content, mtimeMs);
  }

  private set(p: string, content: string, mtimeMs: number): void {
    this.notes.set(p, parseNote(p, content, mtimeMs));
    this.mark(p);
  }

  private remove(p: string): void {
    if (this.notes.delete(p)) this.mark(p);
  }

  private removeUnder(dir: string): void {
    const prefix = `${dir}/`;
    for (const p of [...this.notes.keys()]) if (p.startsWith(prefix)) this.remove(p);
  }

  private mark(p: string): void {
    this.version += 1;
    this.changed.delete(p);
    this.changed.set(p, this.version);
    // The map keeps insertion order, so the oldest change is first.
    while (this.changed.size > CHANGE_LOG_LIMIT) {
      const [oldest, at] = this.changed.entries().next().value as [string, number];
      this.changed.delete(oldest);
      this.floor = at;
    }
  }

  /**
   * The index, or what changed in it since `since`. Reads every note on the
   * first call; later calls wait only for events already queued.
   */
  async read(since?: NoteIndexCursor | null): Promise<NoteIndexDelta> {
    this.start();
    await this.queue;
    const base = { epoch: this.epoch, version: this.version };
    if (since && since.epoch === this.epoch && since.version >= this.floor && since.version <= this.version) {
      const notes: NoteEntry[] = [];
      const removed: string[] = [];
      for (const [p, at] of this.changed) {
        if (at <= since.version) continue;
        const note = this.notes.get(p);
        if (note) notes.push(note);
        else removed.push(p);
      }
      return { ...base, full: false, notes, removed };
    }
    return { ...base, full: true, notes: [...this.notes.values()], removed: [] };
  }

  /** Wait until every note is read and every queued event applied. */
  async ready(): Promise<void> {
    this.start();
    await this.queue;
  }

  /** The notes as they stand, for main-process readers. Empty until the first read; await ready() first. */
  entries(): IterableIterator<NoteEntry> {
    return this.notes.values();
  }
}

/** The real disk, under the workspace. */
export function diskNoteIndexIO(root: string = WorkDir): NoteIndexIO {
  const abs = (rel: string) => path.join(root, rel);
  const list = async (dir: string): Promise<Array<{ path: string; mtimeMs: number }>> => {
    const out: Array<{ path: string; mtimeMs: number }> = [];
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(abs(dir), { withFileTypes: true });
    } catch {
      return out;
    }
    const visit = async (entry: import('node:fs').Dirent) => {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return list(rel);
      if (!entry.isFile() || !isIndexedNote(rel)) return [];
      try {
        return [{ path: rel, mtimeMs: (await fs.stat(abs(rel))).mtimeMs }];
      } catch {
        return []; // Gone between the listing and the stat; the watcher will say so.
      }
    };
    for (let i = 0; i < entries.length; i += READ_BATCH) {
      const found = await Promise.all(entries.slice(i, i + READ_BATCH).map(visit));
      for (const group of found) {
        for (const file of group) out.push(file);
      }
    }
    return out;
  };
  return {
    list,
    async stat(rel) {
      try {
        const s = await fs.stat(abs(rel));
        return s.isDirectory() ? 'dir' : s.mtimeMs;
      } catch {
        return null;
      }
    },
    async read(rel) {
      try {
        return await fs.readFile(abs(rel), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

let shared: NoteIndex | null = null;
const listeners = new Set<(cursor: NoteIndexCursor) => void>();

/** The process's one index over the workspace. */
export function noteIndex(): NoteIndex {
  shared ??= new NoteIndex(diskNoteIndexIO(), (cursor) => {
    for (const listener of listeners) listener(cursor);
  });
  return shared;
}

/** Hear when the index moves on (main broadcasts it to windows). */
export function onNoteIndexChange(listener: (cursor: NoteIndexCursor) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
