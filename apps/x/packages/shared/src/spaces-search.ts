import type { ThreadSearchHit } from '@rowboat/spaces-protocol';
import { resolveMentions } from './spaces.js';

// How a Spaces search reads, for every client (2026-12-12, #1606: the phone's
// org search reads results as the web's bar does, #1619 and #1625). This was
// the renderer's lib/spaces-search-text.ts and the query parse in its
// spaces-corpus.ts; they moved here so the phone shares them instead of a copy.
//
// A message's snippet arrives as raw wire text: Markdown, mention tokens, and
// an excerpt cut out of the middle of the body, which can start inside a word,
// a link or a mention. Shown as is, a result read as
// "…:01M0HWBJQ…DB7) did you **make** the [#1610](https://github.com/…)".
// This turns it into the sentence a person wrote.

// ---------------------------------------------------------------------------
// Query syntax — from:<name>, mentions:<name>, in:<title>, has:link|image|file
// beside free words. The org owns what they mean (harbor search.ts, filtered
// in the store since 2026-11-06); this parse only splits the words out for
// highlighting and says whether a filter is present.
// ---------------------------------------------------------------------------

export interface ParsedQuery {
  /** Free-text terms, the words a result's text is highlighted by. */
  terms: string[];
  /** True when any from:/in:/has:/mentions: token was present. */
  filtered: boolean;
}

const FILTER_RE = /^(from|in|has|mentions):.+$/;

export function parseSearchQuery(query: string): ParsedQuery {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const terms = tokens.filter((t) => !FILTER_RE.test(t));
  return { terms, filtered: terms.length < tokens.length };
}

/**
 * Worth asking the org: a filter alone is a search; words need two characters
 * between them (#1589: a word in most messages costs the server the most).
 */
export function searchable(q: string): boolean {
  const p = parseSearchQuery(q);
  return p.filtered || p.terms.join(' ').length >= 2;
}

/**
 * Drops what a cut left broken at either end of an excerpt (`…` marks a cut):
 * the tail of a token or a word at the start, the head of one at the end.
 */
export function dropCutEdges(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('…')) {
    text = text.slice(1);
    // Cut inside a token: drop through its closing `](#…)` or `)`, when that comes before any `[`.
    const close = /^[^[]*?(?:\]\(#[^)\s]*\)|^[^[\s]*\(#[^)\s]*\)|^[^[\s(]*\))/.exec(text);
    if (close) text = text.slice(close[0].length);
    // Then the word it cut through, unless it starts on a boundary.
    else if (/^[\p{L}\p{N}_]/u.test(text)) text = text.replace(/^\S*\s*/u, '');
    text = `…${text.trimStart()}`;
  }
  if (text.endsWith('…')) {
    text = text.slice(0, -1);
    // Cut inside a token: drop from its `[` (one with no `)` after it).
    const open = text.lastIndexOf('[');
    if (open !== -1 && !text.slice(open).includes(')')) text = text.slice(0, open);
    else if (/[\p{L}\p{N}_]$/u.test(text)) text = text.replace(/\s*\S*$/u, '');
    text = `${text.trimEnd()}…`;
  }
  return text;
}

/** A long address, shortened to its host and its last part: `github.com/…/pull/1610`. */
function shortUrl(url: string): string {
  const bare = url.replace(/^https?:\/\/(www\.)?/i, '').replace(/[/?#]+$/, '');
  if (bare.length <= 36) return bare;
  const parts = bare.split('/');
  const tail = parts.slice(-2).join('/');
  return parts.length > 3 ? `${parts[0]}/…/${tail}` : bare.slice(0, 35) + '…';
}

/** Markdown to the words it shows: links become their text, marks and markup go. */
export function plainMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => alt || 'image')
    .replace(/\[([^\]]+)\]\((?:[^)\s]+)\)/g, '$1')
    .replace(/https?:\/\/[^\s)\]|>]+/gi, (url) => shortUrl(url))
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)>\s+/g, '$1')
    // Table rows and separators: their cells, a dot between.
    .replace(/\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?/g, ' ')
    .replace(/\s*\|(\s*\|)*\s*/g, ' · ')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .replace(/\*\*|__/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A snippet or a name as a person reads it: cut edges dropped, mentions as names, Markdown as words. */
export function searchText(raw: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  return plainMarkdown(resolveMentions(dropCutEdges(raw), memberNames, spaceNames));
}

/** A thread named by its first message: the first line, as words. */
export function firstLineName(rootText: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  const line = rootText.split('\n').find((l) => l.trim() !== '') ?? rootText;
  return plainMarkdown(resolveMentions(line, memberNames, spaceNames));
}

/** A conversation's name (#1619): its discussion's or session's title, else its first line. */
export function threadName(t: ThreadSearchHit, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  if (t.title !== undefined) return firstLineName(t.title, memberNames, spaceNames);
  return t.rootText ? firstLineName(t.rootText, memberNames, spaceNames) : 'A deleted message';
}

/**
 * What a conversation result is (#1619, #1625), which decides what leads it:
 * - `named`: only its name matched — the conversation itself, with its replies;
 * - `lone`: a message with no replies and no title — its author leads;
 * - `thread`: matches inside a conversation — its name leads, "Author: what they said" follows.
 */
export function threadResultKind(t: ThreadSearchHit): 'named' | 'lone' | 'thread' {
  if (!t.hit) return 'named';
  return t.replyCount === 0 && t.title === undefined ? 'lone' : 'thread';
}

/** A hit's day, as Slack labels one: Today, Yesterday, Dec 3, or Dec 3, 2025. */
export function hitDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
