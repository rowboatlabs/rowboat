import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, LayoutAnimation, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { leadOf, positionsIn, type Pod, type Space } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { ChartTag, PositionRow, PositionTitleSheet } from '@/components/chart-parts';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { useSpacesAccount } from '@/lib/spaces/account';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import {
  addPosition,
  applyChart,
  canChangePod,
  chartLine,
  chartOutline,
  countHolders,
  holdersLine,
  holdsDri,
  liveTasksLine,
  podChannelLine,
  refreshChart,
  useChart,
  type ChartFilter,
  type ChartSelf,
} from '@/lib/spaces/chart';
import { useOrg, useOrgClient } from '@/lib/spaces/invites';
import { memberLabel, useChartRoster } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The org chart (2026-12-01, "pods, org charts and tasks"; harbor spec §5
// Pods and the org chart; the desktop's chart-view.tsx): who does what on
// this server, people and agents on one chart. On the phone it is an
// outline, not a canvas: each pod a card with its positions under its lead,
// and the pods under it indented below. A pod talks in its channel, a space,
// so a pod's name opens that space. A reader sees the pods whose channels
// they can read, so two members' charts differ; a pod under one they cannot
// read is a root that says so.
//
// Since 2026-12-02 (Arjun: "by default each pod is a separate autonomous
// channel, but the user can change that so pods share the same channel") a
// pod is its own record and several may share a channel: a card says when
// its channel is autonomous, names the channel when it is not the pod's own
// name, and tags the position whose holder is the channel's DRI.
//
// From here a member who may change a pod adds a position to it; a position
// is filled, emptied and renamed on its own screen. New pods, moves and
// removals are the desktop's. Opened from the More tab, under My tasks.

const FILTERS: { value: ChartFilter; label: string }[] = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'people', label: 'People' },
  { value: 'agents', label: 'Agents' },
];
/** While the chart is on screen it is read again this often: what a position is working on moves with tasks in spaces this phone is not listening to. */
const REFRESH_MS = 60_000;
/** Several frames about one change are one read. */
const DEBOUNCE_MS = 400;

export default function OrgChartScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const { org, me } = params;
  const client = useOrgClient(org);
  const admin = useOrg(org)?.role === 'admin';
  const { chart, loaded } = useChart(org);
  // Holders are people and agents of the org, in any space: names, faces and who is an agent come from the org's roster.
  const members = useChartRoster(client, org, chart);

  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<ChartFilter>('everyone');
  const [adding, setAdding] = useState<Pod | null>(null);

  const load = useCallback(
    () =>
      refreshChart(client, org).then(
        () => setError(null),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      ),
    [client, org],
  );
  // On open, coming back from a position or a space, and once a minute while this is the screen in front.
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load();
      }, REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  // The spaces this member is in, as Home last listed them and then as Harbor says: changing a pod is an act in its space.
  const [spaces, setSpaces] = useState<Space[]>(() => peekValue<Space[]>(`spaces:${org}`) ?? []);
  const readSpaces = useCallback(
    () =>
      client
        .listSpaces({ includeDirect: true })
        .then((all) => {
          setSpaces(all);
          saveValue(`spaces:${org}`, all);
        })
        .catch(() => {}),
    [client, org],
  );
  useEffect(() => {
    let cancelled = false;
    void loadValue<Space[]>(`spaces:${org}`).then((saved) => {
      if (!cancelled && saved) setSpaces((prev) => (prev.length ? prev : saved));
    });
    void readSpaces();
    return () => {
      cancelled = true;
    };
  }, [org, readSpaces]);
  // Live: Harbor says only that the chart changed, and the phone reads it again. Joining or leaving a pod's channel changes which pods this member may see.
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    const off = live.onMemberFrame((frame) => {
      if (frame.kind !== 'chart_changed' && frame.kind !== 'space_added' && frame.kind !== 'space_removed') return;
      if (frame.kind !== 'chart_changed') void readSpaces();
      if (pending.current) return;
      pending.current = setTimeout(() => {
        pending.current = undefined;
        void load();
      }, DEBOUNCE_MS);
    });
    return () => {
      off();
      live.close();
      if (pending.current) clearTimeout(pending.current);
      pending.current = undefined;
    };
  }, [org, account, load, readSpaces]);

  const self: ChartSelf = useMemo(() => ({ memberId: me, admin, memberOf: new Set(spaces.map((s) => s.id)) }), [me, admin, spaces]);

  // Which pods are folded, kept on this phone as Home keeps its sections.
  const foldKey = `chartFolded:${org}`;
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(peekValue<string[]>(foldKey) ?? []));
  useEffect(() => {
    let cancelled = false;
    void loadValue<string[]>(foldKey).then((saved) => {
      if (!cancelled && saved) setFolded(new Set(saved));
    });
    return () => {
      cancelled = true;
    };
  }, [foldKey]);
  const fold = (podId: string) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(podId)) next.delete(podId);
      else next.add(podId);
      saveValue(foldKey, [...next]);
      return next;
    });
  };

  const rows = useMemo(() => chartOutline(chart, folded), [chart, folded]);
  const empty = loaded && chart.pods.length === 0;

  const openPod = (pod: Pod) => router.push({ pathname: '/spaces/chat', params: { org, space: pod.spaceId, title: pod.spaceName, me } });
  const nameOf = (id: string) => {
    const m = members.get(id);
    return id === me ? 'you' : m ? memberLabel(m) : 'Unknown member';
  };
  const openPosition = (positionId: string) => router.push({ pathname: '/spaces/position', params: { org, me, position: positionId } });

  return (
    <>
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, gap: 12 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      <Stack.Screen options={{ title: 'Org chart' }} />
      <StatusBanner error={error} offlineText={loaded ? "You're offline. Showing the chart as last loaded." : "You're offline. The chart will load when you're back online."} onRetry={() => void load()} />
      {!loaded && !error ? <ActivityIndicator style={{ marginTop: 32 }} /> : null}
      {empty ? (
        <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
          <Image source="sf:point.3.connected.trianglepath.dotted" style={{ width: 30, height: 30, marginBottom: 6 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
          <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>No pods yet</Text>
          <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
            A pod is a team on the chart, with a lead and the positions under it, and a channel it talks in: an autonomous space of its own, unless it shares one. Pods whose channels you can read show up here. Pods are made on the desktop.
          </Text>
        </View>
      ) : null}
      {loaded && !empty ? (
        <>
          <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 20 }}>{chartLine(chart, members)}</Text>
          <SegmentedControl
            values={FILTERS.map((f) => f.label)}
            selectedIndex={FILTERS.findIndex((f) => f.value === filter)}
            onChange={(e) => setFilter(FILTERS[e.nativeEvent.selectedSegmentIndex]?.value ?? 'everyone')}
            style={{ marginHorizontal: 16 }}
          />
          {rows.map(({ pod, depth, under }) => {
            const positions = positionsIn(chart, pod.id);
            const lead = leadOf(chart, pod.id);
            const rest = positions.filter((p) => !p.lead);
            const closed = folded.has(pod.id);
            const mayChange = canChangePod(chart, pod, self);
            const channelLine = podChannelLine(pod, positions, nameOf);
            return (
              // A pod under another sits further in; a phone has room for a few steps of that, then they share one.
              <View key={pod.id} style={{ marginLeft: 16 + Math.min(depth, 4) * 14, marginRight: 16, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
                  <Pressable
                    accessibilityLabel={`Open ${pod.spaceName}`}
                    onPress={() => {
                      if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                      openPod(pod);
                    }}
                    style={({ pressed }) => ({ flex: 1, paddingLeft: 14, paddingTop: 12, paddingBottom: 10, gap: 3, opacity: pressed ? 0.6 : 1 })}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Image
                        source={pod.visibility === 'private' ? 'sf:lock' : 'sf:number'}
                        accessibilityLabel={pod.visibility === 'private' ? 'Private pod' : undefined}
                        style={{ width: 14, height: 14 }}
                        contentFit="contain"
                        tintColor={colors.secondaryLabel}
                      />
                      <Text numberOfLines={1} style={{ flexShrink: 1, ...type.bodyStrong, color: colors.label }}>{pod.name}</Text>
                      {pod.autonomous ? <ChartTag>Autonomous</ChartTag> : null}
                      {pod.archived ? <ChartTag>Archived</ChartTag> : null}
                    </View>
                    {channelLine ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{channelLine}</Text> : null}
                    {pod.parentHidden ? <Text style={{ ...type.caption, fontStyle: 'italic', color: colors.tertiaryLabel }}>under a pod you can’t see</Text> : null}
                    <Text style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>
                      {holdersLine(countHolders(positions, members))} · {liveTasksLine(pod)}
                    </Text>
                    {!closed && pod.purpose ? <Text numberOfLines={2} style={{ ...type.caption, lineHeight: 18, color: colors.tertiaryLabel }}>{pod.purpose}</Text> : null}
                    {closed && under > 0 ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{under === 1 ? '1 pod under it' : `${under} pods under it`}</Text> : null}
                  </Pressable>
                  <Pressable
                    hitSlop={6}
                    accessibilityLabel={closed ? `Show ${pod.name}` : `Fold ${pod.name}`}
                    onPress={() => fold(pod.id)}
                    style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}
                  >
                    <Image source={closed ? 'sf:chevron.right' : 'sf:chevron.down'} style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
                  </Pressable>
                </View>
                {closed ? null : (
                  <View style={{ paddingLeft: 14 }}>
                    <View style={{ height: 0.5, backgroundColor: colors.separator }} />
                    {lead ? (
                      <PositionRow position={lead} members={members} me={me} filter={filter} first dri={holdsDri(pod, lead)} onOpen={() => openPosition(lead.id)} />
                    ) : (
                      <Text style={{ ...type.caption, color: colors.tertiaryLabel, paddingVertical: 10 }}>No lead position</Text>
                    )}
                    {/* The rest report to the lead: they sit under it, behind a rule. */}
                    {rest.length > 0 ? (
                      <View style={{ marginLeft: 6, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: colors.separator }}>
                        {rest.map((position) => (
                          <PositionRow key={position.id} position={position} members={members} me={me} filter={filter} first={false} dri={holdsDri(pod, position)} onOpen={() => openPosition(position.id)} />
                        ))}
                      </View>
                    ) : null}
                    {mayChange ? (
                      <Pressable
                        onPress={() => {
                          if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                          setAdding(pod);
                        }}
                        style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
                      >
                        <View style={{ height: 0.5, backgroundColor: colors.separator }} />
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 42 }}>
                          <Image source="sf:plus" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
                          <Text style={{ fontSize: 14, fontWeight: '500', color: colors.secondaryLabel }}>Add a position</Text>
                        </View>
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </View>
            );
          })}
        </>
      ) : null}
    </ScrollView>
      {/* Beside the scroll view, not in it: a sheet is a modal, but its touches still pass through the tree it is
          rendered in, and a scroll view takes the first tap to put the keyboard away. */}
      <PositionTitleSheet
        visible={adding !== null}
        heading="Add a position"
        confirm="Add"
        about={adding ? `A new, open position in #${adding.name}. Give it to a person or a team agent from its own screen.` : undefined}
        onSubmit={async (title) => {
          if (adding) await applyChart(client, org, addPosition(adding.id, title));
        }}
        onClose={() => setAdding(null)}
      />
    </>
  );
}
