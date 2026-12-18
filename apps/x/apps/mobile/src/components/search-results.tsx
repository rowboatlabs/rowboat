import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { SearchResults } from '@rowboat/spaces-protocol';
import { spacesSearch } from '@x/shared';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import type { SpacesClient } from '@/lib/spaces/client';
import { friendlyError, isNetworkError } from '@/lib/spaces/errors';
import {
  EMPTY_RESULTS,
  matchParts,
  mergeMore,
  searchRequest,
  searchRows,
  visibleFiles,
  type SearchPlace,
  type SearchRow,
} from '@/lib/spaces/search';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// The org's search on the phone (2026-12-12, #1606): the Search tab asks
// every space and DM you are in, a space's own search screen asks that space
// (GET /v1/search, with `spaceId` there). Both draw the same rows, the web's
// since #1619 and #1625 — one per conversation, led by what it is, then
// "Author: what they said" in plain words — as inset-grouped cards, the
// shape the rest of Spaces on the phone uses. Every hit opens in its own
// space (each hit carries its `spaceId`; before, hits opened in the screen's).

export type OrgSearch = {
  /** The query the rows answer, as words to highlight. */
  words: string[];
  results: SearchResults;
  /** The query is long enough to ask (two characters, or a filter). */
  asked: boolean;
  /** A request for the current query is in flight. */
  searching: boolean;
  error: { text: string; offline: boolean } | null;
  /** The section "Show more" widened, for this query only. */
  more: 'threads' | 'assets' | null;
  showMore: (kind: 'threads' | 'assets') => void;
};

/**
 * Asks the org as you type: one request per pause (250ms, the web's), and a
 * stale answer never replaces a newer one.
 */
export function useOrgSearch(client: SpacesClient, query: string, spaceId?: string): OrgSearch {
  const q = query.trim();
  const asked = spacesSearch.searchable(q);
  const [results, setResults] = useState<SearchResults>(EMPTY_RESULTS);
  const [answered, setAnswered] = useState('');
  const [error, setError] = useState<{ text: string; offline: boolean } | null>(null);
  const [more, setMore] = useState<'threads' | 'assets' | null>(null);
  // Show more belongs to the query and scope it was asked for (adjusted during render).
  const [moreFor, setMoreFor] = useState(`${q}|${spaceId ?? ''}`);
  if (moreFor !== `${q}|${spaceId ?? ''}`) {
    setMoreFor(`${q}|${spaceId ?? ''}`);
    if (more !== null) setMore(null);
  }
  const key = `${q}|${spaceId ?? ''}|${more ?? ''}`;

  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    if (!asked) return;
    const t = setTimeout(() => {
      client
        .searchOrg(searchRequest(q, { spaceId, more }))
        .then((r) => {
          if (seq.current !== mine) return;
          setResults((prev) => (more ? mergeMore(prev, r, more) : r));
          setError(null);
        })
        .catch((err) => {
          if (seq.current !== mine) return;
          // Search is the org's: offline there is nothing saved on the phone to show.
          setError({ text: friendlyError(err, 'Search needs a connection. Try again when you’re back online.'), offline: isNetworkError(err) });
        })
        .finally(() => {
          if (seq.current === mine) setAnswered(key);
        });
    }, more ? 0 : 250);
    return () => clearTimeout(t);
  }, [client, q, spaceId, more, asked, key]);

  return {
    words: spacesSearch.parseSearchQuery(q).terms,
    // Below the threshold the last page is stale by definition: show nothing.
    results: asked ? results : EMPTY_RESULTS,
    asked,
    searching: asked && answered !== key,
    error: asked ? error : null,
    more,
    showMore: setMore,
  };
}

/** True when an answered search found no conversation and no file. */
export function noHits(search: OrgSearch): boolean {
  return search.asked && !search.searching && !search.error && search.results.threads.length === 0 && search.results.assets.length === 0;
}

/**
 * The Messages and Files sections of a search. `places` names each hit's
 * space or DM; `scoped` (a space's own search) leaves the name off.
 */
export function SearchHits({ search, org, me, places, names, avatarOf, scoped, header }: {
  search: OrgSearch;
  org: string;
  me: string;
  places: ReadonlyMap<string, SearchPlace>;
  names: ReadonlyMap<string, string>;
  avatarOf?: (memberId: string) => string | undefined;
  scoped?: boolean;
  /** Drawn above the sections once there are any (the Search tab's name matches sit above instead). */
  header?: ReactNode;
}) {
  const { results, words, more } = search;
  const ctx = useMemo(() => ({ names, places, scoped }), [names, places, scoped]);
  const shownFiles = visibleFiles(results, more === 'assets');
  const { conversations, files } = useMemo(
    () => searchRows({ ...results, assets: shownFiles.files }, ctx),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- shownFiles derives from results and more
    [results, more, ctx],
  );

  const open = (row: SearchRow) => {
    const t = row.target;
    const place = places.get(t.spaceId);
    if (t.kind === 'file') {
      router.push({ pathname: '/spaces/file', params: { org, space: t.spaceId, assetId: t.assetId, path: t.path, title: t.path.split('/').pop() ?? t.path, mime: t.mime } });
      return;
    }
    // 'Thread' asks the thread to name its space itself, and to leave a DM
    // unnamed (thread.tsx): a DM's person is no `#space`.
    const title = place && !place.direct ? place.name : 'Thread';
    router.push({ pathname: '/spaces/thread', params: { org, space: t.spaceId, title, me, root: t.root, ...(t.focus ? { focus: t.focus } : {}) } });
  };

  if (conversations.length === 0 && files.length === 0) return null;
  return (
    <View style={{ gap: 24 }}>
      {header}
      {conversations.length > 0 ? (
        <ResultSection label="Messages" note={more === 'threads' && results.truncated.threads ? 'The newest 50. Add a word or a filter to narrow.' : undefined}>
          {conversations.map((row, i) => <ResultRow key={row.key} row={row} first={i === 0} words={words} avatarOf={avatarOf} onPress={() => open(row)} />)}
          {results.truncated.threads && more !== 'threads' ? <ShowMore label="Show more messages" onPress={() => search.showMore('threads')} /> : null}
        </ResultSection>
      ) : null}
      {files.length > 0 ? (
        <ResultSection label="Files">
          {files.map((row, i) => <ResultRow key={row.key} row={row} first={i === 0} words={words} avatarOf={avatarOf} onPress={() => open(row)} />)}
          {shownFiles.more ? <ShowMore label="Show more files" onPress={() => search.showMore('assets')} /> : null}
        </ResultSection>
      ) : null}
      {search.searching && more ? <SkeletonRows count={2} subtitle /> : null}
    </View>
  );
}

function ResultSection({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ ...type.section, color: colors.secondaryLabel, paddingHorizontal: 16 }}>{label}</Text>
      <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>{children}</View>
      {note ? <Text style={{ ...type.caption, color: colors.tertiaryLabel, paddingHorizontal: 16 }}>{note}</Text> : null}
    </View>
  );
}

const LEAD = 32;
const SYMBOL: Record<'conversation' | 'file' | 'board', string> = {
  conversation: 'sf:bubble.left.and.bubble.right',
  file: 'sf:doc.text',
  board: 'sf:scribble',
};

/** Text with the query's words on the find wash. */
function Marked({ text, words, on }: { text: string; words: readonly string[]; on: boolean }) {
  const colors = useColors();
  if (!on) return <>{text}</>;
  return (
    <>
      {matchParts(text, words).map((p, i) =>
        p.match ? <Text key={i} style={{ backgroundColor: colors.searchMatch, color: colors.label }}>{p.text}</Text> : p.text,
      )}
    </>
  );
}

/**
 * A result beside its lead (#1625's row, fitted to a phone): what it is in
 * bold with its day, then who said what, then where it lives in the quietest
 * ink. The hairline starts past the lead, as the other grouped rows' do.
 */
function ResultRow({ row, first, words, avatarOf, onPress }: {
  row: SearchRow;
  first: boolean;
  words: readonly string[];
  avatarOf?: (memberId: string) => string | undefined;
  onPress: () => void;
}) {
  const colors = useColors();
  // Where it lives and how much matched, under what was said: a phone row is
  // too narrow to put them beside the name without cutting the name short.
  const meta = [row.where, row.count].filter(Boolean).join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, row.count, row.byline ? `${row.byline}: ${row.line}` : row.line, row.where, row.day].filter(Boolean).join(', ')}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 14 + LEAD + 12, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
        {row.lead.kind === 'person' ? (
          <Avatar id={row.lead.id} name={row.lead.name} size={LEAD} url={avatarOf?.(row.lead.id)} />
        ) : (
          <View style={{ width: LEAD, height: LEAD, borderRadius: 8, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
            <Image source={SYMBOL[row.lead.symbol]} style={{ width: 16, height: 16 }} contentFit="contain" tintColor={colors.secondaryLabel} />
          </View>
        )}
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <Text numberOfLines={1} style={{ flex: 1, ...type.bodyStrong, color: colors.label }}>
              <Marked text={row.title} words={words} on={row.titleMatched} />
            </Text>
            <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{row.day}</Text>
          </View>
          <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 20, color: colors.secondaryLabel }}>
            {row.byline ? <Text style={{ fontWeight: '600', color: colors.label }}>{row.byline}: </Text> : null}
            <Marked text={row.line} words={words} on={row.lineMatched} />
          </Text>
          {meta ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{meta}</Text> : null}
        </View>
      </View>
    </Pressable>
  );
}

function ShowMore({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}>
      <View style={{ height: 0.5, marginLeft: 14 + LEAD + 12, backgroundColor: colors.separator }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingHorizontal: 14 }}>
        <View style={{ width: LEAD, alignItems: 'center' }}>
          <Image source="sf:chevron.down" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
        </View>
        <Text style={{ ...type.body, color: colors.secondaryLabel }}>{label}</Text>
      </View>
    </Pressable>
  );
}

/** The status under the field: searching, a refusal, or nothing found. */
export function SearchStatus({ search, query }: { search: OrgSearch; query: string }) {
  const colors = useColors();
  if (search.error) {
    return search.error.offline
      ? <Notice icon="sf:wifi.slash" title="You’re offline" text={search.error.text} />
      : <Notice icon="sf:exclamationmark.magnifyingglass" title="Search didn’t work" text={search.error.text} selectable />;
  }
  if (search.searching && !search.more) return <SkeletonRows count={4} subtitle style={{ marginTop: 8 }} />;
  if (noHits(search)) return <Notice icon="sf:magnifyingglass" title={`No results for “${query.trim()}”`} text="Try other words, or a filter like from:name or has:link." />;
  return null;
}

/** The iOS empty-state shape: a symbol, a line in bold, a line of help. */
function Notice({ icon, title, text, selectable }: { icon: string; title: string; text: string; selectable?: boolean }) {
  const colors = useColors();
  return (
    <View style={{ alignItems: 'center', gap: 6, paddingTop: 32, paddingHorizontal: 24 }}>
      <Image source={icon} style={{ width: 28, height: 28 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
      <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>{title}</Text>
      <Text selectable={selectable} style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, textAlign: 'center' }}>{text}</Text>
    </View>
  );
}
