import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState, Pressable, RefreshControl, ScrollView, SectionList, Text, View } from 'react-native';
import type { CalendarEntry, Member } from '@rowboat/spaces-protocol';

import { AgendaRow } from '@/components/calendar-parts';
import { BottomSheet } from '@/components/bottom-sheet';
import { Group } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { SkeletonRows } from '@/components/skeleton';
import { StatusBanner } from '@/components/status-banner';
import { coveredSpaces, spaceParams, whereOf, type Where } from '@/lib/spaces/across';
import { useSpacesAccount, type SpacesOrg } from '@/lib/spaces/account';
import {
  addDays,
  agendaDays,
  dayLabel,
  inSpaces,
  localDate,
  orgCalendar,
  reconcileCalendarAcross,
  startOfDate,
  useCalendarStoreVersion,
  type AgendaDay,
  type AgendaItem,
} from '@/lib/spaces/calendar';
import { SpacesClient } from '@/lib/spaces/client';
import { loadDirectory, useDirectories } from '@/lib/spaces/directory';
import { memberLabel } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Activity's Calendar (2026-12-22, #1777; the desktop's Activity Calendar tab
// from #1776): every event of every space you are in, read in one ask per
// server (harbor allCalendarEntries), not only the ones that tag you. The
// phone draws it as a space's Calendar screen does, a list a day at a time,
// Upcoming or Past, since a month grid does not read at phone width; each row
// names its space. A Spaces filter narrows the list, as the desktop's menu
// narrows its grid.
//
// It reads and opens; it does not write. An event belongs to a space and here
// none is implied, so an event opens read-only with "Open in #launch", where
// it is changed (calendar-event.tsx, `across`).

type Segment = 'upcoming' | 'past';
/** As a space's Calendar: days a read covers at first, and how far scrolling on reaches at most (Harbor answers at most 400). */
const STEP_DAYS = 60;
const MAX_DAYS = 360;
/** No socket is held for every space, so the list asks again this often while it is in front. */
const REFRESH_MS = 60_000;

interface Item extends AgendaItem {
  org: SpacesOrg;
  where: Where;
}
type Section = AgendaDay & { data: Item[] };

export function ActivityCalendar({ header }: { header: ReactNode }) {
  const colors = useColors();
  const account = useSpacesAccount();
  const orgs = useMemo(() => account.orgs ?? [], [account.orgs]);
  const clients = useMemo(
    () => new Map(orgs.map((org) => [org.address, new SpacesClient({ baseUrl: `https://${org.address}`, token: account.getAccessToken })])),
    [orgs, account.getAccessToken],
  );
  const directories = useDirectories();
  const version = useCalendarStoreVersion();
  const [segment, setSegment] = useState<Segment>('upcoming');
  const [span, setSpan] = useState<Record<Segment, number>>({ upcoming: STEP_DAYS, past: STEP_DAYS });
  const [loaded, setLoaded] = useState<Record<Segment, boolean>>({ upcoming: false, past: false });
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  /** Space ids; none is every space. */
  const [chosen, setChosen] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);

  // --- the range ---------------------------------------------------------------------
  const today = localDate(new Date());
  const rangeOf = useCallback(
    (which: Segment, days: number) =>
      which === 'upcoming'
        ? { from: startOfDate(today), to: startOfDate(addDays(today, days)) }
        : { from: startOfDate(addDays(today, -days)), to: startOfDate(today) },
    [today],
  );
  const days = span[segment];
  const range = useMemo(() => rangeOf(segment, days), [rangeOf, segment, days]);

  // The spaces each server answers for, once Home has listed them; until then nothing is dropped and every space is shown.
  const covered = useMemo(() => {
    const out = new Map<string, string[] | null>();
    for (const org of orgs) {
      const spaces = directories.get(org.address)?.spaces;
      out.set(org.address, spaces ? coveredSpaces(spaces) : null);
    }
    return out;
  }, [orgs, directories]);
  // Read by a load when it lands, not a reason to load again: Home's lists change with every unread count.
  const coveredNow = useRef(covered);
  useEffect(() => {
    coveredNow.current = covered;
  }, [covered]);

  // --- reading -----------------------------------------------------------------------
  const load = useCallback(
    async (which: Segment, span: number) => {
      const { from, to } = rangeOf(which, span);
      const reads = await Promise.allSettled(
        orgs.map(async (org) => {
          const client = clients.get(org.address)!;
          // The spaces and rosters: what each row's space is called, and the faces of who an event is for.
          void loadDirectory(client, org.address);
          const askedAt = new Date().toISOString();
          const read = await client.allCalendarEntries(from.toISOString(), to.toISOString());
          reconcileCalendarAcross(org.address, coveredNow.current.get(org.address) ?? [], from, to, askedAt, read.entries);
        }),
      );
      // An older Harbor has no such read: said in place, with what the spaces' own calendars put in the store still drawn.
      setError(reads.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason ?? null);
      setLoaded((now) => ({ ...now, [which]: true }));
    },
    [orgs, clients, rangeOf],
  );
  useEffect(() => {
    void load(segment, days);
  }, [load, segment, days]);
  // Coming back to the tab, and once a minute while it is in front.
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load(segment, days);
      }, REFRESH_MS);
      return () => clearInterval(timer);
    }, [load, segment, days]),
  );

  // --- what is shown -----------------------------------------------------------------
  const membersByOrg = useMemo(() => {
    const out = new Map<string, Map<string, Member>>();
    for (const org of orgs) {
      const members = new Map<string, Member>();
      for (const list of directories.get(org.address)?.rosters.values() ?? []) for (const m of list) members.set(m.id, m);
      out.set(org.address, members);
    }
    return out;
  }, [orgs, directories]);
  const whereIn = useCallback(
    (org: SpacesOrg, spaceId: string): Where => {
      const directory = directories.get(org.address);
      const where = whereOf(directory?.spaces?.find((s) => s.id === spaceId), directory?.rosters.get(spaceId), org.memberId, memberLabel);
      return orgs.length > 1 ? { ...where, label: `${where.label} · ${org.name}` } : where;
    },
    [directories, orgs],
  );

  // Every entry of every server the store knows in the spaces covered, each with its server.
  const known = useMemo(() => {
    const out: { org: SpacesOrg; entry: CalendarEntry }[] = [];
    for (const org of orgs) {
      const spaces = covered.get(org.address);
      const inCovered = spaces ? new Set(spaces) : null;
      for (const entry of orgCalendar(org.address)) if (!inCovered || inCovered.has(entry.spaceId)) out.push({ org, entry });
    }
    return out;
    // `version`: the store moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgs, covered, version]);
  // The filter offers the spaces that have events, by name.
  const offered = useMemo(() => {
    const seen = new Map<string, { id: string; label: string }>();
    for (const { org, entry } of known) if (!seen.has(entry.spaceId)) seen.set(entry.spaceId, { id: entry.spaceId, label: whereIn(org, entry.spaceId).label });
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [known, whereIn]);

  const sections = useMemo((): Section[] => {
    const shown = inSpaces(known.map((k) => k.entry), chosen);
    const orgOf = new Map(known.map((k) => [k.entry.id, k.org]));
    return agendaDays(shown, range.from, range.to, segment === 'past').map((d) => {
      const data = d.items.map((item): Item => {
        const org = orgOf.get(item.entry.id)!;
        return { ...item, org, where: whereIn(org, item.entry.spaceId) };
      });
      return { ...d, items: data, data };
    });
  }, [known, chosen, segment, range, whereIn]);
  const now = new Date();
  const isPast = (item: AgendaItem) => {
    if (item.entry.allDay) return (item.occurrence.end ?? item.occurrence.start) < today;
    return Date.parse(item.occurrence.end ?? item.occurrence.start) < now.getTime();
  };

  // --- going places ------------------------------------------------------------------
  const openItem = (item: Item) =>
    router.push({
      pathname: '/spaces/calendar-event',
      params: {
        ...spaceParams(item.org.address, item.org.memberId, item.entry.spaceId, item.where),
        entry: item.entry.id,
        start: item.occurrence.start,
        ...(item.occurrence.end ? { end: item.occurrence.end } : {}),
        across: '1',
      },
    });
  const pick = (which: Segment) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setSegment(which);
  };
  const toggle = (id: string | null) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setChosen((now) => (id === null ? [] : now.includes(id) ? now.filter((c) => c !== id) : [...now, id]));
  };
  const refresh = () => {
    setRefreshing(true);
    void load(segment, days).finally(() => setRefreshing(false));
  };
  const more = () => {
    if (!loaded[segment] || days >= MAX_DAYS || sections.length === 0) return;
    setSpan((now) => ({ ...now, [segment]: Math.min(MAX_DAYS, now[segment] + STEP_DAYS) }));
  };
  const reachEnd = segment === 'upcoming' ? range.to : range.from;
  const reachWords = reachEnd.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const filterWords =
    chosen.length === 0
      ? 'All spaces'
      : `${offered.find((o) => o.id === chosen[0])?.label ?? 'A space'}${chosen.length > 1 ? ` +${chosen.length - 1}` : ''}`;

  return (
    <>
      <SectionList
        sections={sections}
        keyExtractor={(item) => `${item.org.address}/${item.key}`}
        stickySectionHeadersEnabled={false}
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }}
        initialNumToRender={40}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        onEndReached={more}
        onEndReachedThreshold={0.4}
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            {header}
            <SegmentedControl
              values={['Upcoming', 'Past']}
              selectedIndex={segment === 'upcoming' ? 0 : 1}
              onChange={(e) => pick(e.nativeEvent.selectedSegmentIndex === 0 ? 'upcoming' : 'past')}
              style={{ marginHorizontal: 16 }}
            />
            {/* The Spaces filter: a pill that says what is shown, filled while it narrows the list. */}
            <View style={{ flexDirection: 'row', paddingHorizontal: 16, gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Spaces: ${filterWords}`}
                onPress={() => setFilterOpen(true)}
                style={({ pressed }) => ({
                  flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 14, borderRadius: 17, maxWidth: '100%',
                  backgroundColor: chosen.length > 0 ? colors.label : colors.card, opacity: pressed ? 0.7 : 1,
                })}
              >
                <Text numberOfLines={1} style={{ flexShrink: 1, ...type.caption, fontWeight: '600', color: chosen.length > 0 ? colors.background : colors.secondaryLabel }}>{filterWords}</Text>
                <Image source="sf:chevron.down" style={{ width: 10, height: 10 }} contentFit="contain" tintColor={chosen.length > 0 ? colors.background : colors.tertiaryLabel} />
              </Pressable>
            </View>
            <StatusBanner
              error={error}
              offlineText={known.length > 0 ? "You're offline. Showing events as last loaded." : "You're offline. The calendar will load when you're back online."}
              onRetry={() => void load(segment, days)}
            />
            {!loaded[segment] && sections.length === 0 && !error ? <SkeletonRows count={5} subtitle label style={{ marginHorizontal: 16 }} /> : null}
          </View>
        }
        renderSectionHeader={({ section }) => {
          const label = dayLabel(section.day, today);
          const date = startOfDate(section.day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
          const near = label === 'Today' || label === 'Tomorrow' || label === 'Yesterday';
          return (
            <View accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 32, paddingTop: 18, paddingBottom: 6 }}>
              <Text style={{ ...type.bodyStrong, fontSize: 15, color: section.day === today ? colors.label : colors.secondaryLabel }}>{label}</Text>
              {near ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{date}</Text> : null}
            </View>
          );
        }}
        renderItem={({ item, index, section }) => {
          const last = index === section.data.length - 1;
          return (
            // One card per day, drawn row by row so the list stays virtualized.
            <View
              style={{
                marginHorizontal: 16, overflow: 'hidden', backgroundColor: colors.card, borderCurve: 'continuous',
                borderTopLeftRadius: index === 0 ? 20 : 0, borderTopRightRadius: index === 0 ? 20 : 0,
                borderBottomLeftRadius: last ? 20 : 0, borderBottomRightRadius: last ? 20 : 0,
              }}
            >
              <AgendaRow
                item={item}
                members={membersByOrg.get(item.org.address) ?? new Map<string, Member>()}
                past={isPast(item)}
                highlighted={false}
                first={index === 0}
                where={item.where.label}
                onPress={() => openItem(item)}
              />
            </View>
          );
        }}
        ListFooterComponent={
          sections.length > 0 ? (
            <Text style={{ ...type.caption, textAlign: 'center', color: colors.tertiaryLabel, marginTop: 24, paddingHorizontal: 32 }}>
              {segment === 'upcoming' ? `Showing events through ${reachWords}` : `Showing events since ${reachWords}`}
            </Text>
          ) : null
        }
        ListEmptyComponent={
          loaded[segment] && !error ? (
            <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
              <Image source="sf:calendar" style={{ width: 30, height: 30, marginBottom: 6 }} tintColor={colors.tertiaryLabel} />
              <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>
                {segment === 'upcoming' ? 'Nothing coming up' : `Nothing in the last ${days} days`}
              </Text>
              <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
                {chosen.length > 0 ? 'Nothing in the spaces picked. Show all spaces to see the rest.' : 'Events in every space you are in show up here. Add one from a space’s Calendar.'}
              </Text>
            </View>
          ) : null
        }
      />
      <BottomSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        maxHeight={0.7}
        style={{ marginHorizontal: 12, marginBottom: 40, padding: 12, borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.groupedBackground }}
      >
        <Group label="Spaces">
          <ScrollView style={{ flexGrow: 0 }}>
            {[{ id: null, label: 'All spaces' }, ...offered].map((f, i) => {
              const on = f.id === null ? chosen.length === 0 : chosen.includes(f.id);
              return (
                <Pressable
                  key={f.id ?? 'all'}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  onPress={() => toggle(f.id)}
                  style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
                >
                  {i === 0 ? null : <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14 }}>
                    <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{f.label}</Text>
                    {on ? <Image source="sf:checkmark" style={{ width: 16, height: 16 }} tintColor={colors.accent} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </Group>
      </BottomSheet>
    </>
  );
}
