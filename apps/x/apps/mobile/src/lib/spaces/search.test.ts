import { describe, expect, it } from 'vitest';
import type { AssetSearchHit, MessageSearchHit, SearchResults, ThreadSearchHit } from '@rowboat/spaces-protocol';

import { EMPTY_RESULTS, assetRow, matchParts, mergeMore, searchRequest, searchRows, threadRow, visibleFiles, type RowContext, type SearchPlace } from './search';

// The phone's org search rows (2026-12-12, #1606), against the web's rules (#1619, #1625).

const now = new Date(2026, 11, 12, 15);
const today = new Date(2026, 11, 12, 9).toISOString();
const names = new Map([
  ['ramnique', 'Ramnique Singh'],
  ['gagan', 'Gagan'],
  ['echo', 'Echo'],
]);
const places = new Map<string, SearchPlace>([
  ['design', { id: 'design', name: 'design', direct: false }],
  ['old', { id: 'old', name: 'launch', direct: false, archived: true }],
  ['dm1', { id: 'dm1', name: 'Ramnique Singh', direct: true, other: 'ramnique' }],
]);
const ctx: RowContext = { names, places, now };

const message = (over: Partial<MessageSearchHit> = {}): MessageSearchHit => ({
  spaceId: 'design',
  messageId: 'm9',
  threadRootId: 'm1',
  author: { memberId: 'ramnique', actingMode: 'direct' } as MessageSearchHit['author'],
  snippet: '…ull/1496) did you **make** the [search](https://github.com/rowboatlabs/rowboat/pull/1610) faster',
  postedAt: today,
  offset: 9,
  ...over,
});
const thread = (over: Partial<ThreadSearchHit> = {}): ThreadSearchHit => ({
  spaceId: 'design',
  threadRootId: 'm1',
  titleMatch: false,
  rootText: 'Org-wide **search** plan\nmore',
  replyCount: 12,
  matches: 4,
  hit: message(),
  at: today,
  ...over,
});

describe('a conversation result', () => {
  it('leads with its name, then who said what in plain words', () => {
    const row = threadRow(thread(), ctx);
    expect(row.lead).toEqual({ kind: 'symbol', symbol: 'conversation' });
    expect(row.title).toBe('Org-wide search plan');
    expect(row.count).toBe('4 matches');
    expect(row.where).toBe('#design');
    expect(row.day).toBe('Today');
    expect(row.byline).toBe('Ramnique Singh');
    expect(row.line).toBe('…did you make the search faster');
    // Opens in the hit's own space, on the message.
    expect(row.target).toEqual({ kind: 'thread', spaceId: 'design', root: 'm1', focus: 'm9' });
  });

  it('is the conversation itself when only its name matched', () => {
    const row = threadRow(thread({ title: 'Search', titleMatch: true, matches: 0, hit: undefined, replyCount: 1 }), ctx);
    expect(row).toMatchObject({ title: 'Search', titleMatched: true, line: '1 reply', lineMatched: false });
    expect(row.byline).toBeUndefined();
    expect(row.target).toEqual({ kind: 'thread', spaceId: 'design', root: 'm1' });
    expect(threadRow(thread({ title: 'Search', titleMatch: true, matches: 0, hit: undefined, replyCount: 0 }), ctx).line).toBe('No replies yet');
  });

  it('leads a lone message with its author', () => {
    const lone = thread({ replyCount: 0, matches: 1, rootText: undefined, hit: message({ messageId: 'm1', spaceId: 'dm1', snippet: 'ping [@Gagan](#member:gagan) about search' }), spaceId: 'dm1' });
    const row = threadRow(lone, ctx);
    expect(row.lead).toEqual({ kind: 'person', id: 'ramnique', name: 'Ramnique Singh' });
    expect(row.title).toBe('Ramnique Singh');
    expect(row.byline).toBeUndefined();
    expect(row.line).toBe('ping @Gagan about search');
    // A DM says so, naming the other person unless they wrote it.
    expect(row.where).toBe('Direct message');
    const mine = threadRow({ ...lone, hit: message({ messageId: 'm1', spaceId: 'dm1', author: { memberId: 'gagan' } as MessageSearchHit['author'] }) }, ctx);
    expect(mine.where).toBe('Direct message with Ramnique Singh');
  });

  it('counts replies on a matched root, and names an agent’s author', () => {
    const row = threadRow(thread({ matches: 1, replyCount: 3, hit: message({ messageId: 'm1', author: { memberId: 'gagan', agentName: 'Echo' } as MessageSearchHit['author'] }) }), ctx);
    expect(row.count).toBe('3 replies');
    expect(row.byline).toBe('Gagan · Echo');
  });

  it('says nothing about where inside one space, and leaves unknown places unnamed', () => {
    expect(threadRow(thread(), { ...ctx, scoped: true }).where).toBeUndefined();
    expect(threadRow(thread({ spaceId: 'unlisted', hit: message({ spaceId: 'unlisted' }) }), ctx).where).toBeUndefined();
    expect(threadRow(thread({ spaceId: 'old', hit: message({ spaceId: 'old' }) }), ctx).where).toBe('#launch · Archived');
  });
});

describe('a file result', () => {
  const asset = (over: Partial<AssetSearchHit> = {}) =>
    ({ id: 'a1', spaceId: 'design', path: 'plans/org-search.md', updatedAt: today, snippet: 'the **org** search', blob: { mime: 'text/markdown' }, ...over }) as AssetSearchHit;
  it('leads with its name, its folder and space beside', () => {
    const row = assetRow(asset(), ctx);
    expect(row).toMatchObject({ title: 'org-search.md', where: 'plans · #design', line: 'the org search', lead: { kind: 'symbol', symbol: 'file' } });
    expect(row.target).toEqual({ kind: 'file', spaceId: 'design', assetId: 'a1', path: 'plans/org-search.md', mime: 'text/markdown' });
  });
  it('says what it is when it matched by name alone', () => {
    expect(assetRow(asset({ snippet: undefined, path: 'board.excalidraw' }), ctx)).toMatchObject({ line: 'Whiteboard', lineMatched: false, where: '#design', lead: { symbol: 'board' } });
  });
});

describe('asking the org', () => {
  it('asks for conversations and files, a phone page each', () => {
    expect(searchRequest('search')).toEqual({ q: 'search', kinds: ['threads', 'assets'], limit: 10 });
    expect(searchRequest('search', { spaceId: 'design' })).toEqual({ q: 'search', spaceId: 'design', kinds: ['threads', 'assets'], limit: 10 });
    expect(searchRequest('from:me')).toMatchObject({ limit: 20 });
    expect(searchRequest('search', { more: 'threads' })).toEqual({ q: 'search', kinds: ['threads'], limit: 50 });
  });
  it('Show more replaces one section and keeps the other', () => {
    const prev: SearchResults = { ...EMPTY_RESULTS, threads: [thread()], assets: [], truncated: { ...EMPTY_RESULTS.truncated, threads: true } };
    const next: SearchResults = { ...EMPTY_RESULTS, threads: [thread(), thread({ threadRootId: 'm2' })] };
    const merged = mergeMore(prev, next, 'threads');
    expect(merged.threads).toHaveLength(2);
    expect(merged.truncated.threads).toBe(false);
  });
  it('holds files past their share until Show more', () => {
    const many = { ...EMPTY_RESULTS, assets: Array.from({ length: 7 }, (_, i) => ({ id: `a${i}` }) as AssetSearchHit) };
    expect(visibleFiles(many, false)).toMatchObject({ more: true });
    expect(visibleFiles(many, false).files).toHaveLength(5);
    expect(visibleFiles(many, true)).toMatchObject({ more: false });
    expect(searchRows({ ...EMPTY_RESULTS, threads: [thread()] }, ctx).conversations).toHaveLength(1);
  });
});

describe('matchParts', () => {
  it('marks each word, case-insensitive, earliest and longest first', () => {
    expect(matchParts('Search the searches', ['search'])).toEqual([
      { text: 'Search', match: true },
      { text: ' the ', match: false },
      { text: 'search', match: true },
      { text: 'es', match: false },
    ]);
    expect(matchParts('deployment', ['de', 'deploy'])).toEqual([{ text: 'deploy', match: true }, { text: 'ment', match: false }]);
    expect(matchParts('plain', [])).toEqual([{ text: 'plain', match: false }]);
  });
});
