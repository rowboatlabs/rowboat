import path from 'node:path';
import type { NoteEntry } from '@x/shared/dist/note-index.js';
import {
  findLinkSnippets,
  findMentionSnippets,
  linkResolvesTo,
  mentionTerms,
  type NoteRefSnippet,
  type NoteRefSource,
  type NoteReferences,
} from '@x/shared/dist/note-references.js';
import { WorkDir } from '../config/config.js';
import { findFilesContaining } from '../search/search.js';

// Backlinks and unlinked mentions for one note (B4, 2026-12-22). Backlinks come
// straight off the B3 note index (each note's links), so only the notes that
// link here are opened, for their snippets. Mentions need the text: grep picks
// the notes holding one of the note's names, and only those are read.

export interface ReferencesIO {
  read(path: string): Promise<string | null>;
  /** Workspace paths of knowledge/ markdown files holding `term`, any case. */
  filesContaining(term: string): Promise<string[]>;
}

export const MAX_SOURCES = 50;
export const MAX_SNIPPETS = 3;
const READ_BATCH = 32;

const baseName = (p: string) => (p.split('/').pop() ?? p).replace(/\.md$/i, '').toLowerCase();

async function readAll(io: ReferencesIO, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < paths.length; i += READ_BATCH) {
    const batch = paths.slice(i, i + READ_BATCH);
    const texts = await Promise.all(batch.map((p) => io.read(p)));
    batch.forEach((p, j) => {
      const t = texts[j];
      if (t !== null && t !== undefined) out.set(p, t);
    });
  }
  return out;
}

function sources(entries: NoteEntry[], texts: Map<string, string>, find: (content: string) => NoteRefSnippet[]): NoteRefSource[] {
  const out: NoteRefSource[] = [];
  for (const e of entries) {
    const content = texts.get(e.path);
    if (content === undefined) continue;
    const snippets = find(content);
    if (snippets.length === 0) continue;
    out.push({ path: e.path, title: e.title, snippets: snippets.slice(0, MAX_SNIPPETS), more: Math.max(0, snippets.length - MAX_SNIPPETS) });
    if (out.length >= MAX_SOURCES) break;
  }
  return out;
}

export async function findReferences(notes: Iterable<NoteEntry>, targetPath: string, io: ReferencesIO): Promise<NoteReferences> {
  const all = [...notes];
  const byPath = new Map(all.map((n) => [n.path, n]));
  const exists = new Set(all.map((n) => n.path));
  const counts = new Map<string, number>();
  for (const n of all) counts.set(baseName(n.path), (counts.get(baseName(n.path)) ?? 0) + 1);
  const target = byPath.get(targetPath) ?? { path: targetPath, title: path.basename(targetPath, '.md'), aliases: [] };
  const ctx = { exists: (p: string) => exists.has(p), basenameCount: (n: string) => counts.get(n) ?? 0 };
  const resolves = (link: string) => linkResolvesTo(link, target, ctx);
  const newest = (a: NoteEntry, b: NoteEntry) => b.mtimeMs - a.mtimeMs;

  const linking = all.filter((n) => n.path !== targetPath && n.links.some(resolves)).sort(newest);

  const terms = mentionTerms(target);
  const hits = new Set<string>();
  for (const term of terms) for (const p of await io.filesContaining(term)) hits.add(p);
  const mentioning = [...hits].map((p) => byPath.get(p)).filter((n): n is NoteEntry => !!n && n.path !== targetPath).sort(newest);

  const texts = await readAll(io, [...new Set([...linking, ...mentioning].map((n) => n.path))]);
  return {
    path: targetPath,
    backlinks: sources(linking, texts, (c) => findLinkSnippets(c, resolves)),
    mentions: sources(mentioning, texts, (c) => findMentionSnippets(c, terms)),
  };
}

/** The workspace's disk: grep for candidates, as search does. */
export function diskReferencesIO(read: (p: string) => Promise<string | null>, root: string = WorkDir): ReferencesIO {
  const knowledge = path.join(root, 'knowledge');
  return {
    read,
    async filesContaining(term) {
      const files = await findFilesContaining(term, knowledge, ['*.md']);
      return files.map((f) => path.relative(root, f).split(path.sep).join('/'));
    },
  };
}
