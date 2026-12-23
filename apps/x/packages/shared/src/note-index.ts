import { z } from 'zod';
import { parseFrontmatter } from './frontmatter.js';

// What the Brain knows about each note without opening it (B3, 2026-12-22,
// "In-memory note index"): its title, aliases, tags, headings and outgoing
// [[wiki links]]. Main keeps one index and follows the watcher a file at a
// time; ⌘K, the editor's [[ menu and the graph read it instead of each
// scanning the disk. The parser lives here so core and the renderer agree on
// what a link or a tag is.

export const NoteEntry = z.object({
  /** Workspace-relative, e.g. `knowledge/People/Ada.md`. */
  path: z.string(),
  /** Frontmatter `title`, else the first `# H1`, else the file name. */
  title: z.string(),
  aliases: z.array(z.string()),
  /** Frontmatter tags and inline #tags, without the `#`, first spelling kept. */
  tags: z.array(z.string()),
  headings: z.array(z.string()),
  /** Workspace-relative targets of the note's [[links]], deduped, self-links dropped. */
  links: z.array(z.string()),
  mtimeMs: z.number(),
});
export type NoteEntry = z.infer<typeof NoteEntry>;

/** Where a reader stands: the index it last saw (its epoch changes when main restarts) and the version. */
export const NoteIndexCursor = z.object({ epoch: z.string(), version: z.number() });
export type NoteIndexCursor = z.infer<typeof NoteIndexCursor>;

export const NoteIndexDelta = z.object({
  epoch: z.string(),
  version: z.number(),
  /** True when `notes` is the whole index (first read, or the reader fell too far behind). */
  full: z.boolean(),
  notes: z.array(NoteEntry),
  removed: z.array(z.string()),
});
export type NoteIndexDelta = z.infer<typeof NoteIndexDelta>;

const KNOWLEDGE = 'knowledge/';
// Extensions a [[link]] may name as-is; anything else is a note name and gets
// `.md` (the renderer's ensureMarkdownExtension, which reads lib/file-types).
const LINKABLE_EXTS = new Set([
  'md', 'html', 'htm', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'avif', 'bmp', 'ico',
  'mp4', 'mov', 'webm', 'm4v', 'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac',
  'pdf', 'docx', 'pptx', 'xlsx', 'xls', 'csv', 'tsv',
]);
const MAX_HEADINGS = 200;
const MAX_LINKS = 1000;

/**
 * The workspace path a [[link]]'s inner text points at, or null for a link
 * to no file (`[[#Heading]]`, `[[../x]]`, `[[folder/]]`). Mirrors the
 * renderer's toKnowledgePath: links are knowledge-relative paths.
 */
export function wikiTargetPath(inner: string): string | null {
  // `[[a\|b]]` is how a link escapes its pipe inside a table.
  let target = inner.replace(/\\\|/g, '|');
  const bar = target.indexOf('|');
  if (bar !== -1) target = target.slice(0, bar);
  const hash = target.indexOf('#');
  if (hash !== -1) target = target.slice(0, hash);
  target = target.trim().replace(/^\/+/, '').replace(/^\.\//, '');
  if (target.startsWith(KNOWLEDGE)) target = target.slice(KNOWLEDGE.length);
  if (!target || target.includes('..') || target.endsWith('/')) return null;
  const dot = target.lastIndexOf('.');
  const ext = dot > target.lastIndexOf('/') ? target.slice(dot + 1).toLowerCase() : '';
  return `${KNOWLEDGE}${LINKABLE_EXTS.has(ext) ? target : `${target}.md`}`;
}

function fieldList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  const raw = Array.isArray(value) ? value : value.replace(/^\[|\]$/g, '').split(',');
  return raw.map((v) => v.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}

const fileTitle = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/i, '');
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const LINK = /\[\[([^[\]\n]+?)\]\]/g;
// A tag starts after whitespace or the line start, holds a letter, and may
// nest with `/` (#project/alpha). `#1` and `C#` are not tags; neither is a URL fragment.
const TAG = /(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu;
const INLINE_CODE = /`+[^`]*`+/g;

/** Read one note. Pure: the index and its tests call it with the file's text. */
export function parseNote(path: string, content: string, mtimeMs: number): NoteEntry {
  const { fields, body } = parseFrontmatter(content);
  const fmTitle = typeof fields.title === 'string' ? fields.title.trim().replace(/^["']|["']$/g, '') : '';
  const aliases = [...fieldList(fields.aliases), ...fieldList(fields.alias)];
  const tags: string[] = [];
  const tagKeys = new Set<string>();
  const addTag = (raw: string) => {
    const tag = raw.replace(/^#/, '').replace(/\/+$/, '');
    if (!tag || !/\p{L}|_/u.test(tag)) return;
    const key = tag.toLowerCase();
    if (tagKeys.has(key)) return;
    tagKeys.add(key);
    tags.push(tag);
  };
  for (const t of [...fieldList(fields.tags), ...fieldList(fields.tag)]) addTag(t);

  const headings: string[] = [];
  const links: string[] = [];
  const linkSet = new Set<string>([path]);
  let h1 = '';
  let fence: string | null = null;

  for (const line of body.split('\n')) {
    const f = FENCE.exec(line);
    if (f) {
      const marker = f[1]!;
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;

    const text = line.replace(INLINE_CODE, ' ');
    const h = HEADING.exec(text);
    if (h) {
      const heading = h[2]!.replace(LINK, (_m, inner: string) => inner.split('|').pop() ?? inner).trim();
      if (heading) {
        if (!h1 && h[1] === '#') h1 = heading;
        if (headings.length < MAX_HEADINGS) headings.push(heading);
      }
    }
    for (const m of text.matchAll(LINK)) {
      if (links.length >= MAX_LINKS) break;
      const target = wikiTargetPath(m[1]!);
      if (!target || linkSet.has(target)) continue;
      linkSet.add(target);
      links.push(target);
    }
    if (!h) for (const m of text.matchAll(TAG)) addTag(m[1]!);
  }

  return {
    path,
    title: fmTitle || h1 || fileTitle(path),
    aliases,
    tags,
    headings,
    links,
    mtimeMs,
  };
}

/** Whether a workspace path is a note the index holds. */
export function isIndexedNote(path: string): boolean {
  return path.startsWith(KNOWLEDGE) && path.toLowerCase().endsWith('.md');
}
