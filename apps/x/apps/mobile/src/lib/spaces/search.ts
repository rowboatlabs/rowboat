import type { AssetSearchHit, SearchKind, SearchResults, ThreadSearchHit } from '@rowboat/spaces-protocol';
import { spacesSearch } from '@x/shared';

// The phone's org search (2026-12-12, #1606): the web's search (#1589) over
// GET /v1/search, read as the web reads it — one result per conversation,
// found by its name too (#1619), plain words, names first, two-line rows
// (#1625). The reading rules are @x/shared's spaces-search; this file turns a
// page of hits into the rows the phone draws, so the screens only lay out.

/** What the screens ask for: conversations (matches grouped by thread) and files, as the web's bar does. */
export const SEARCH_KINDS: SearchKind[] = ['threads', 'assets'];
/** A page on the phone: a screenful of conversations, a few files. */
export const PAGE = { threads: 10, assets: 5 } as const;
/** A filtered query is about messages alone, so it gets their room (the web's FILTERED_PAGE). */
export const FILTERED_PAGE = 20;
/** The org's per-category cap: what "Show more" asks for. */
export const MORE_PAGE = 50;

export const EMPTY_RESULTS: SearchResults = {
  messages: [],
  topics: [],
  assets: [],
  threads: [],
  truncated: { messages: false, topics: false, assets: false, threads: false },
};

/** A space or DM of the org, as a result names it. */
export type SearchPlace = { id: string; name: string; direct: boolean; archived?: boolean; /** A DM's other person. */ other?: string };

/** Where a result opens. */
export type SearchTarget =
  | { kind: 'thread'; spaceId: string; root: string; focus?: string }
  | { kind: 'file'; spaceId: string; assetId: string; path: string; mime: string };

export type SearchRow = {
  key: string;
  /** What leads the row: the author's face for a message on its own, else a symbol. */
  lead: { kind: 'person'; id: string; name: string } | { kind: 'symbol'; symbol: 'conversation' | 'file' | 'board' };
  /** What the result is: the conversation's name, the author of a lone message, or the file's name. */
  title: string;
  /** The query's words matched the title (highlight it). */
  titleMatched: boolean;
  /** "4 matches" beside a conversation's name. */
  count?: string;
  /** Where it lives, across the org: `#space`, or the DM's person. Absent inside one space. */
  where?: string;
  day: string;
  /** Who said it, before the second line's words. */
  byline?: string;
  /** The second line: what was said, as plain words, or what the row is. */
  line: string;
  /** The second line holds the matched words (highlight it). */
  lineMatched: boolean;
  target: SearchTarget;
};

export type RowContext = {
  /** The org's names, for mentions and authors. */
  names: ReadonlyMap<string, string>;
  places: ReadonlyMap<string, SearchPlace>;
  /** Inside one space: no row says where. */
  scoped?: boolean;
  now?: Date;
};

const replies = (n: number) => `${n} ${n === 1 ? 'reply' : 'replies'}`;

/**
 * Where a result lives, as the web labels it: `#space`, or a DM, which names
 * the other person unless they wrote the hit. An archived space says so.
 */
function whereOf(spaceId: string, ctx: RowContext, author?: string): string | undefined {
  if (ctx.scoped) return undefined;
  const place = ctx.places.get(spaceId);
  if (!place) return undefined;
  if (place.direct) return author !== undefined && author === place.other ? 'Direct message' : `Direct message with ${place.name}`;
  return place.archived ? `#${place.name} · Archived` : `#${place.name}`;
}

function spaceNames(ctx: RowContext): Map<string, string> {
  return new Map([...ctx.places.values()].map((p) => [p.id, p.name]));
}

/** One conversation result (#1619/#1625): what leads it depends on what it is. */
export function threadRow(t: ThreadSearchHit, ctx: RowContext): SearchRow {
  const spaces = spaceNames(ctx);
  const name = spacesSearch.threadName(t, ctx.names, spaces);
  const kind = spacesSearch.threadResultKind(t);
  const key = `t:${t.spaceId}/${t.threadRootId}`;
  const where = whereOf(t.spaceId, ctx);
  if (kind === 'named' || !t.hit) {
    return {
      key,
      lead: { kind: 'symbol', symbol: 'conversation' },
      title: name,
      titleMatched: t.titleMatch,
      where,
      day: spacesSearch.hitDay(t.at, ctx.now),
      line: t.replyCount > 0 ? replies(t.replyCount) : 'No replies yet',
      lineMatched: false,
      target: { kind: 'thread', spaceId: t.spaceId, root: t.threadRootId },
    };
  }
  const m = t.hit;
  const author = ctx.names.get(m.author.memberId) ?? m.author.memberId;
  const byline = m.author.agentName ? `${author} · ${m.author.agentName}` : author;
  const said = spacesSearch.searchText(m.snippet, ctx.names, spaces);
  const target: SearchTarget = { kind: 'thread', spaceId: m.spaceId, root: m.threadRootId, focus: m.messageId };
  if (kind === 'lone') {
    // A message on its own: its author leads, and its words follow.
    return { key, lead: { kind: 'person', id: m.author.memberId, name: author }, title: byline, titleMatched: false, where: whereOf(t.spaceId, ctx, m.author.memberId), day: spacesSearch.hitDay(m.postedAt, ctx.now), line: said, lineMatched: true, target };
  }
  const isRoot = m.threadRootId === m.messageId;
  return {
    key,
    lead: { kind: 'symbol', symbol: 'conversation' },
    title: name,
    titleMatched: t.titleMatch,
    count: t.matches > 1 ? `${t.matches} matches` : isRoot && t.replyCount > 0 ? replies(t.replyCount) : undefined,
    where,
    day: spacesSearch.hitDay(m.postedAt, ctx.now),
    byline,
    line: said,
    lineMatched: true,
    target,
  };
}

/** One file result: its name leads, its folder and excerpt follow. */
export function assetRow(a: AssetSearchHit, ctx: RowContext): SearchRow {
  const board = /\.excalidraw$/i.test(a.path);
  const slash = a.path.lastIndexOf('/');
  const folder = slash > 0 ? a.path.slice(0, slash) : undefined;
  const said = a.snippet ? spacesSearch.searchText(a.snippet, ctx.names, spaceNames(ctx)) : undefined;
  return {
    key: `a:${a.spaceId}/${a.id}`,
    lead: { kind: 'symbol', symbol: board ? 'board' : 'file' },
    title: a.path.slice(slash + 1),
    titleMatched: true,
    where: [folder, whereOf(a.spaceId, ctx)].filter(Boolean).join(' · ') || undefined,
    day: spacesSearch.hitDay(a.updatedAt, ctx.now),
    line: said ?? (board ? 'Whiteboard' : 'File'),
    lineMatched: said !== undefined,
    target: { kind: 'file', spaceId: a.spaceId, assetId: a.id, path: a.path, mime: a.blob?.mime ?? '' },
  };
}

/** A page of hits as the two sections the screens draw. */
export function searchRows(results: SearchResults, ctx: RowContext): { conversations: SearchRow[]; files: SearchRow[] } {
  return { conversations: results.threads.map((t) => threadRow(t, ctx)), files: results.assets.map((a) => assetRow(a, ctx)) };
}

/** What to ask the org for a query: a page of both kinds, or one kind widened to the cap by "Show more". */
export function searchRequest(q: string, opts: { spaceId?: string; more?: 'threads' | 'assets' | null } = {}): { q: string; spaceId?: string; kinds: SearchKind[]; limit: number } {
  const within = opts.spaceId ? { spaceId: opts.spaceId } : {};
  if (opts.more) return { q, ...within, kinds: [opts.more], limit: MORE_PAGE };
  // The org's limit is per kind; files are trimmed to their share on screen (showRows).
  const filtered = spacesSearch.parseSearchQuery(q).filtered;
  return { q, ...within, kinds: SEARCH_KINDS, limit: filtered ? FILTERED_PAGE : PAGE.threads };
}

/** Merges a "Show more" answer into the page it widens: that kind replaced, the other kept. */
export function mergeMore(prev: SearchResults, next: SearchResults, kind: 'threads' | 'assets'): SearchResults {
  return { ...prev, [kind]: next[kind], truncated: { ...prev.truncated, [kind]: next.truncated[kind] } };
}

/** Files past their share of a page are held back until "Show more" (the org's limit is one number for both kinds). */
export function visibleFiles(results: SearchResults, widened: boolean): { files: AssetSearchHit[]; more: boolean } {
  if (widened) return { files: results.assets, more: false };
  const files = results.assets.slice(0, PAGE.assets);
  return { files, more: results.assets.length > files.length || results.truncated.assets };
}

/**
 * Where the query's words fall in a line, for the match highlight: each
 * occurrence of a word, case-insensitive, earliest first (the web's highlight()).
 */
export function matchParts(text: string, words: readonly string[]): { text: string; match: boolean }[] {
  const list = words.filter(Boolean);
  if (list.length === 0) return text ? [{ text, match: false }] : [];
  const lower = text.toLowerCase();
  const parts: { text: string; match: boolean }[] = [];
  let at = 0;
  while (at < text.length) {
    let hit = -1;
    let len = 0;
    for (const w of list) {
      const i = lower.indexOf(w, at);
      if (i !== -1 && (hit === -1 || i < hit || (i === hit && w.length > len))) {
        hit = i;
        len = w.length;
      }
    }
    if (hit === -1) {
      parts.push({ text: text.slice(at), match: false });
      break;
    }
    if (hit > at) parts.push({ text: text.slice(at, hit), match: false });
    parts.push({ text: text.slice(hit, hit + len), match: true });
    at = hit + len;
  }
  return parts;
}
