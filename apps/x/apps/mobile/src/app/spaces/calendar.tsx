import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import type { CalendarEntry, Member } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { AgendaRow } from '@/components/calendar-parts';
import { PrimaryButton } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { useSpacesAccount } from '@/lib/spaces/account';
import { loadRoster, loadValue, peekRoster, saveRoster, saveValue } from '@/lib/spaces/cache';
import {
  addDays,
  agendaDays,
  dayLabel,
  landingOccurrence,
  localDate,
  noteCalendarEntries,
  reconcileCalendarRange,
  startOfDate,
  useCalendarEntryById,
  useSpaceCalendar,
  type AgendaDay,
  type AgendaItem,
} from '@/lib/spaces/calendar';
import { useOrgClient } from '@/lib/spaces/invites';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// A space's calendar on the phone (2026-12-12, #1446; the desktop's Calendar
// tab from #1437): what is planned here, as iOS Calendar's list draws it.
// A month grid of chips does not read at phone width, so the phone keeps the
// list: Upcoming from today on, or Past looking back, each a day at a time.
// A repeat shows each time it happens and a cancelled event keeps its place,
// struck through. Opened from the space's ⋯ menu, as Tasks and Files are, or
// from an event's card, which lands on the event's day.
//
// Everything drawn comes from the org's calendar store (lib/spaces/calendar),
// which the cards in messages read too: a range read, a write's answer and
// each `calendar_entry` frame fold in there, so an event moved anywhere moves
// here without asking Harbor again.

type Segment = 'upcoming' | 'past';
/** Days a read covers at first, and how far scrolling on reaches at most: Harbor answers at most CALENDAR_RANGE_DAYS_MAX (400). */
const STEP_DAYS = 60;
const MAX_DAYS = 360;
const ADD = 'plus';

type Section = AgendaDay & { data: AgendaItem[] };

export default function SpaceCalendarScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; title?: string; me: string; kind?: string; entry?: string }>();
  const { org, space, me } = params;
  const client = useOrgClient(org);
  const spaceLabel = params.title ? (params.kind === 'direct' ? params.title : `#${params.title}`) : 'this space';

  const entries = useSpaceCalendar(org, space);
  const [segment, setSegment] = useState<Segment>('upcoming');
  const [span, setSpan] = useState<Record<Segment, number>>({ upcoming: STEP_DAYS, past: STEP_DAYS });
  const [loaded, setLoaded] = useState<Record<Segment, boolean>>({ upcoming: false, past: false });
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);

  const [roster, setRoster] = useState<Member[] | null>(() => peekRoster(org, space) ?? null);
  const members = useMemo(() => new Map((roster ?? []).map((m) => [m.id, m])), [roster]);
  // Reading follows reading the space; writing takes membership (Harbor: any member may add, change or cancel an event).
  const writable = roster === null || members.has(me);

  // --- the range -------------------------------------------------------------------
  const today = localDate(new Date());
  const rangeOf = useCallback(
    (which: Segment, days: number) =>
      which === 'upcoming'
        ? { from: startOfDate(today), to: startOfDate(addDays(today, days)) }
        : { from: startOfDate(addDays(today, -days)), to: startOfDate(today) },
    [today],
  );
  const range = rangeOf(segment, span[segment]);

  // --- reading -----------------------------------------------------------------------
  const cacheKey = `calendar:${org}:${space}`;
  const load = useCallback(
    async (which: Segment, days: number) => {
      const { from, to } = rangeOf(which, days);
      const askedAt = new Date().toISOString();
      try {
        const read = await client.listCalendarEntries(space, from.toISOString(), to.toISOString());
        reconcileCalendarRange(org, space, from, to, askedAt, read.entries);
        setError(null);
      } catch (err) {
        setError(err);
      } finally {
        setLoaded((now) => ({ ...now, [which]: true }));
      }
    },
    [client, org, space, rangeOf],
  );
  // What the store holds is saved as it changes, once a read has answered: a cancellation seen
  // here, live or from this phone, is kept, so the list still says so after a restart. Harbor's
  // reads leave cancelled events out.
  const anyLoaded = loaded.upcoming || loaded.past;
  useEffect(() => {
    if (anyLoaded) saveValue<CalendarEntry[]>(cacheKey, entries);
  }, [anyLoaded, cacheKey, entries]);

  useEffect(() => {
    let cancelled = false;
    // What this phone saw last time paints first; the store keeps the newer copy of each entry.
    void loadValue<CalendarEntry[]>(cacheKey).then((saved) => {
      if (!cancelled && saved) noteCalendarEntries(org, saved);
    });
    void loadRoster(org, space).then((saved) => {
      if (!cancelled && saved) setRoster((prev) => prev ?? saved);
    });
    client
      .listMembers(space)
      .then((list) => {
        if (cancelled) return;
        setRoster(list);
        saveRoster(org, space, list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, org, space, cacheKey]);

  const days = span[segment];
  useEffect(() => {
    void load(segment, days);
  }, [load, segment, days]);

  // Live: every change to an event here, whoever made it. A socket that came back missed whatever changed meanwhile, so it asks again.
  const current = useRef({ segment, days });
  current.current = { segment, days };
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    let subscribedOnce = false;
    const off = live.subscribe(space, (frame) => {
      if (frame.kind === 'subscribed') {
        if (subscribedOnce) void load(current.current.segment, current.current.days);
        subscribedOnce = true;
      } else if (frame.kind === 'event' && frame.event.type === 'calendar_entry') noteCalendarEntries(org, [frame.event.entry]);
    });
    return () => {
      off();
      live.close();
    };
  }, [org, space, account, load]);

  // --- what is shown ----------------------------------------------------------------
  const sections = useMemo(
    (): Section[] => agendaDays(entries, range.from, range.to, segment === 'past').map((d) => ({ ...d, data: d.items })),
    // The range is today's dates; its Date objects are new each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, segment, range.from.getTime(), range.to.getTime()],
  );
  const now = Date.now();
  const isPast = (item: AgendaItem) => {
    if (item.entry.allDay) return (item.occurrence.end ?? item.occurrence.start) < today;
    return Date.parse(item.occurrence.end ?? item.occurrence.start) < now;
  };

  // --- landing on one event (its card's "Open in calendar") ---------------------------
  const wanted = useCalendarEntryById(org, params.entry ?? '');
  const landing = useRef<{ key: string; done: boolean } | null>(null);
  const list = useRef<SectionList<AgendaItem, Section>>(null);
  // The list scrolls under a see-through header on iOS: the row lands below it and its day's heading.
  const retry = useRef<{ sectionIndex: number; itemIndex: number; viewOffset: number; animated: boolean; tries: number } | null>(null);
  const headerHeight = useHeaderHeight() * (process.env.EXPO_OS === 'android' ? 0 : 1);
  useEffect(() => {
    if (!wanted || landing.current) return;
    const turn = landingOccurrence(wanted);
    if (!turn) return;
    const day = wanted.allDay ? turn.start : localDate(new Date(turn.start));
    const which: Segment = day < today ? 'past' : 'upcoming';
    const reach = Math.abs(Math.round((startOfDate(day).getTime() - startOfDate(today).getTime()) / 86_400_000)) + 1;
    landing.current = { key: wanted.allDay ? `${wanted.id}@${turn.start}/${day}` : `${wanted.id}@${turn.start}`, done: false };
    setSegment(which);
    setSpan((now) => ({ ...now, [which]: Math.min(MAX_DAYS, Math.max(now[which], Math.ceil(reach / STEP_DAYS) * STEP_DAYS)) }));
  }, [wanted, today]);
  useEffect(() => {
    const target = landing.current;
    if (!target || target.done || !loaded[segment]) return;
    const sectionIndex = sections.findIndex((s) => s.items.some((i) => i.key === target.key));
    if (sectionIndex < 0) return;
    target.done = true;
    const itemIndex = sections[sectionIndex]!.items.findIndex((i) => i.key === target.key);
    setHighlight(target.key);
    // The first day is already in view; anything further scrolls to it a frame later, once the list has drawn the rows.
    if (sectionIndex > 0 || itemIndex > 3) {
      retry.current = { sectionIndex, itemIndex, viewOffset: headerHeight + 48, animated: true, tries: 0 };
      requestAnimationFrame(() => retry.current && list.current?.scrollToLocation(retry.current));
    }
  }, [sections, loaded, segment, headerHeight]);
  // The row it landed on stays marked a moment, as Calendar marks an event opened from a notification.
  useEffect(() => {
    if (!highlight) return;
    const clear = setTimeout(() => setHighlight(null), 3200);
    return () => clearTimeout(clear);
  }, [highlight]);

  // --- going places -----------------------------------------------------------------
  const base = { org, space, me, ...(params.title ? { title: params.title } : {}), ...(params.kind ? { kind: params.kind } : {}) };
  const openItem = (item: AgendaItem) =>
    router.push({ pathname: '/spaces/calendar-event', params: { ...base, entry: item.entry.id, start: item.occurrence.start, ...(item.occurrence.end ? { end: item.occurrence.end } : {}) } });
  const newEvent = () => router.push({ pathname: '/spaces/calendar-edit', params: base });
  const pick = (which: Segment) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setSegment(which);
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

  return (
    <>
      <Stack.Screen options={{ title: 'Calendar' }} />
      {process.env.EXPO_OS === 'ios' ? (
        writable ? (
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button icon={ADD} accessibilityLabel="New event" onPress={newEvent} />
          </Stack.Toolbar>
        ) : null
      ) : (
        <Stack.Screen
          options={{
            headerRight: () =>
              writable ? (
                <Pressable hitSlop={10} accessibilityLabel="New event" onPress={newEvent}>
                  <Image source={`sf:${ADD}`} style={{ width: 20, height: 20 }} tintColor={colors.label} />
                </Pressable>
              ) : null,
          }}
        />
      )}
      <SectionList
        ref={list}
        sections={sections}
        keyExtractor={(item) => item.key}
        stickySectionHeadersEnabled={false}
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }}
        initialNumToRender={40}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        onEndReached={more}
        onEndReachedThreshold={0.4}
        // A row past what the list has drawn: jump to about where it is, so the list draws that far, then aim again.
        onScrollToIndexFailed={(info) => {
          const again = retry.current;
          if (!again || again.tries >= 6) return;
          again.tries += 1;
          list.current?.getScrollResponder()?.scrollTo({ y: info.averageItemLength * info.index, animated: false });
          setTimeout(() => list.current?.scrollToLocation(again), 120);
        }}
        ListHeaderComponent={
          <View style={{ gap: 10 }}>
            <SegmentedControl
              values={['Upcoming', 'Past']}
              selectedIndex={segment === 'upcoming' ? 0 : 1}
              onChange={(e) => pick(e.nativeEvent.selectedSegmentIndex === 0 ? 'upcoming' : 'past')}
              style={{ marginHorizontal: 16 }}
            />
            <StatusBanner
              error={error}
              offlineText={entries.length > 0 ? "You're offline. Showing the events saved on this phone." : "You're offline. The calendar will load when you're back online."}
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
              <AgendaRow item={item} members={members} past={isPast(item)} highlighted={highlight === item.key} first={index === 0} onPress={() => openItem(item)} />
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
                {segment === 'upcoming' ? `Nothing coming up in ${spaceLabel}` : `Nothing in ${spaceLabel} in the last ${days} days`}
              </Text>
              <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
                Events everyone in this space can see: what a member or an agent plans to do, and when.
              </Text>
              {writable && segment === 'upcoming' ? (
                <View style={{ alignSelf: 'stretch', marginTop: 14 }}>
                  <PrimaryButton label="New event" onPress={newEvent} />
                </View>
              ) : null}
            </View>
          ) : null
        }
      />
    </>
  );
}
