import { z } from 'zod';
import { wikiTargetPath, type NoteEntry } from './note-index.js';

// What points at a note (B4, 2026-12-22, "Backlinks & unlinked mentions"): the
// notes whose [[links]] resolve to it, and the notes that name it (its title,
// file name or an alias) in prose without a link. Pure, so main finds them
// over the B3 note index and the tests drive it with strings.

export const NoteRefSnippet = z.object({
  /** 0-based line in the source file, frontmatter included: where a convert writes. */
  line: z.number(),
  /** Offset of the match in that line. */
  col: z.number(),
  /** The matched text as written (a mention's spelling, or the whole [[link]]). */
  match: z.string(),
  /** The line, cut to a window around the match. */
  text: z.string(),
  /** Where the match sits in `text`, to highlight it. */
  start: z.number(),
  end: z.number(),
});
export type NoteRefSnippet = z.infer<typeof NoteRefSnippet>;

export const NoteRefSource = z.object({
  path: z.string(),
  title: z.string(),
  snippets: z.array(NoteRefSnippet),
  /** Matches past the snippets shown. */
  more: z.number(),
});
export type NoteRefSource = z.infer<typeof NoteRefSource>;

export const NoteReferences = z.object({
  path: z.string(),
  backlinks: z.array(NoteRefSource),
  mentions: z.array(NoteRefSource),
});
export type NoteReferences = z.infer<typeof NoteReferences>;

const KNOWLEDGE = 'knowledge/';
const baseName = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/i, '');

/**
 * Whether a link target (a workspace path, as NoteEntry.links holds them)
 * opens `target`. Mirrors the editor's resolveWikiFilePath: an exact path
 * wins; a bare name with no note of its own goes to the one note with that
 * file name. A bare name that is one of the note's aliases counts too.
 */
export function linkResolvesTo(
  link: string,
  target: Pick<NoteEntry, 'path' | 'aliases'>,
  ctx: { exists: (path: string) => boolean; basenameCount: (name: string) => number },
): boolean {
  const l = link.toLowerCase();
  if (l === target.path.toLowerCase()) return true;
  if (!link.startsWith(KNOWLEDGE) || link.slice(KNOWLEDGE.length).includes('/')) return false;
  if (ctx.exists(link)) return false;
  const name = baseName(link).toLowerCase();
  if (name === baseName(target.path).toLowerCase() && ctx.basenameCount(name) === 1) return true;
  return target.aliases.some((a) => a.toLowerCase() === name);
}

/** The names a note goes by in prose, longest first so "Ada Lovelace" wins over "Ada". Short names are noise. */
export function mentionTerms(target: Pick<NoteEntry, 'path' | 'title' | 'aliases'>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [target.title, baseName(target.path), ...target.aliases]) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (term.length < 3 || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out.sort((a, b) => b.length - a.length);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
// Spans of a line where a mention isn't prose: links of either kind, inline code, URLs.
const NOT_PROSE = /!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|`+[^`\n]*`+|<[^>\n]*>|\b(?:https?:\/\/|www\.)\S+/g;
const WINDOW = 90;

function snippet(line: string, lineNo: number, col: number, match: string): NoteRefSnippet {
  const from = Math.max(0, col - WINDOW);
  const to = Math.min(line.length, col + match.length + WINDOW);
  const head = from > 0 ? '…' : '';
  const raw = line.slice(from, to);
  const lead = raw.length - raw.trimStart().length;
  const text = `${head}${raw.trim()}${to < line.length ? '…' : ''}`;
  const start = head.length + (col - from) - lead;
  return { line: lineNo, col, match, text, start, end: start + match.length };
}

/** Lines of `content` that are prose: not frontmatter, not inside a fence. */
function* proseLines(content: string): Generator<[number, string]> {
  const lines = content.split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    const close = lines.findIndex((l, j) => j > 0 && l.trim() === '---');
    if (close > 0) i = close + 1;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const f = FENCE.exec(line);
    if (f) {
      const marker = f[1]!;
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence === null) yield [i, line];
  }
}

/** Every [[link]] in `content` that `resolves` says opens the note. */
export function findLinkSnippets(content: string, resolves: (link: string) => boolean): NoteRefSnippet[] {
  const out: NoteRefSnippet[] = [];
  for (const [n, line] of proseLines(content)) {
    for (const m of line.matchAll(/!?\[\[([^[\]\n]+?)\]\]/g)) {
      const target = wikiTargetPath(m[1]!);
      if (target && resolves(target)) out.push(snippet(line, n, m.index!, m[0]));
    }
  }
  return out;
}

/** Every place `content` names one of `terms` as a whole word, in prose, outside any link. */
export function findMentionSnippets(content: string, terms: readonly string[]): NoteRefSnippet[] {
  if (terms.length === 0) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${terms.map(escape).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  const out: NoteRefSnippet[] = [];
  for (const [n, line] of proseLines(content)) {
    const blocked: Array<[number, number]> = [];
    for (const m of line.matchAll(NOT_PROSE)) blocked.push([m.index!, m.index! + m[0].length]);
    for (const m of line.matchAll(re)) {
      const at = m.index!;
      if (blocked.some(([a, b]) => at < b && at + m[0].length > a)) continue;
      out.push(snippet(line, n, at, m[0]));
    }
  }
  return out;
}

/**
 * The [[link]] that replaces a mention: `[[People/Ada.md]]` when the mention
 * is the file name as written (it renders the same), else
 * `[[People/Ada.md|Countess]]`, so the sentence reads as it did.
 */
export function mentionLink(targetPath: string, mention: string): string {
  const rel = targetPath.startsWith(KNOWLEDGE) ? targetPath.slice(KNOWLEDGE.length) : targetPath;
  return mention === baseName(targetPath) ? `[[${rel}]]` : `[[${rel}|${mention}]]`;
}

/**
 * `content` with the mention at line:col turned into a link, or null when the
 * text there is no longer the mention (the note changed since it was found).
 */
export function linkMentionIn(content: string, at: { line: number; col: number; match: string }, targetPath: string): string | null {
  const lines = content.split('\n');
  const line = lines[at.line];
  if (line === undefined || line.slice(at.col, at.col + at.match.length) !== at.match) return null;
  lines[at.line] = `${line.slice(0, at.col)}${mentionLink(targetPath, at.match)}${line.slice(at.col + at.match.length)}`;
  return lines.join('\n');
}
