import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, LayoutAnimation, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { positionsInTeam, teamOf, type Member, type Position, type Team } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { ChartTag, PositionRow } from '@/components/chart-parts';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { useSpacesAccount } from '@/lib/spaces/account';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import {
  chartLine,
  chartOutline,
  countHolders,
  holdersLine,
  holdsDri,
  liveTasksLine,
  refreshChart,
  teamChannelLine,
  useChart,
  type ChartFilter,
  type OutlineRow,
} from '@/lib/spaces/chart';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel, useChartRoster } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// The org chart (2026-12-01, "pods, org charts and tasks"; harbor spec §5
// The org chart and teams; the desktop's chart-view.tsx): who does what on
// this server, people and agents on one chart. On the phone it is an
// outline, not a canvas.
//
// Since 2026-12-02 (Arjun: "a team is a named collection of positions … not
// every position is part of a named team"; "an agent can report to another
// agent") it is one tree of positions by whom each reports to: a card for
// each position at the top, its reports indented under it, folding at any
// position with reports. A position that heads a named team carries the
// team's header: its name, which opens the team's channel, the channel's
// name when it is not the team's, whether it is autonomous, and the "DRI"
// tag on the holder who runs it. Positions under no named team talk in the
// org's default space, said above the outline. A reader sees the positions
// whose channels they can read, so two members' charts differ; one whose
// manager they cannot read is at the top and says so.
//
// A position is filled, emptied and renamed, and a report is added under
// it, on its own screen: an "Add a report" under every row an admin may add
// to would be most of the outline. Moves, removals and naming teams are the
// desktop's. Opened from the More tab, under My tasks.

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
  const { chart, loaded } = useChart(org);
  // Holders are people and agents of the org, in any space: names, faces and who is an agent come from the org's roster.
  const members = useChartRoster(client, org, chart);

  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<ChartFilter>('everyone');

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

  // Live: Harbor says only that the chart changed, and the phone reads it again. Joining or leaving a channel changes which positions this member may see.
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    const off = live.onMemberFrame((frame) => {
      if (frame.kind !== 'chart_changed' && frame.kind !== 'space_added' && frame.kind !== 'space_removed') return;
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
  }, [org, account, load]);

  // Which positions are folded, kept on this phone as Home keeps its sections.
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
  const fold = (positionId: string) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(positionId)) next.delete(positionId);
      else next.add(positionId);
      saveValue(foldKey, [...next]);
      return next;
    });
  };


  const rows = useMemo(() => chartOutline(chart, folded), [chart, folded]);
  // One card for each position at the top, with everything under it.
  const cards = useMemo(() => {
    const out: OutlineRow[][] = [];
    for (const row of rows) {
      if (row.depth === 0 || out.length === 0) out.push([row]);
      else out[out.length - 1]!.push(row);
    }
    return out;
  }, [rows]);
  const empty = loaded && chart.positions.length === 0;

  const openChannel = (spaceId: string, name: string) => router.push({ pathname: '/spaces/chat', params: { org, space: spaceId, title: name, me } });
  const openPosition = (positionId: string) => router.push({ pathname: '/spaces/position', params: { org, me, position: positionId } });
  const nameOf = (id: string) => {
    const m = members.get(id);
    return id === me ? 'you' : m ? memberLabel(m) : 'Unknown member';
  };
  const teamPositions = (team: Team) => positionsInTeam(chart, team.id);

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
      {!loaded && !error ? <SkeletonRows count={6} leading="avatar" subtitle style={{ marginHorizontal: 16 }} /> : null}
      {empty ? (
        <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
          <Image source="sf:point.3.connected.trianglepath.dotted" style={{ width: 30, height: 30, marginBottom: 6 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
          <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>No positions yet</Text>
          <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
            The chart is the positions of the org and whom each reports to. A manager's position can carry a named team, with a channel of its own. Positions whose channels you can read show up here. The chart is made on the desktop.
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
          {/* The default team: every position under no named team talks in the org's default space. */}
          {chart.defaultSpace ? (
            <Pressable
              accessibilityLabel={`Open ${chart.defaultSpace.name}, the channel of positions in no named team`}
              onPress={() => openChannel(chart.defaultSpace!.spaceId, chart.defaultSpace!.name)}
              style={({ pressed }) => ({ paddingHorizontal: 20, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>
                Positions in no named team talk in <Text style={{ fontWeight: '600', color: colors.secondaryLabel }}>#{chart.defaultSpace.name}</Text>
              </Text>
            </Pressable>
          ) : null}
          {cards.map((card) => (
            <View key={card[0]!.position.id} style={{ marginHorizontal: 16, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
              {card.map((row, i) => (
                <OutlineLine
                  key={row.position.id}
                  row={row}
                  first={i === 0}
                  closed={folded.has(row.position.id)}
                  members={members}
                  me={me}
                  filter={filter}
                  teamPositions={teamPositions}
                  inTeam={teamOf(chart, row.position.id)}
                  nameOf={nameOf}
                  onOpen={() => openPosition(row.position.id)}
                  onOpenChannel={openChannel}
                  onFold={() => fold(row.position.id)}
                />
              ))}
            </View>
          ))}
        </>
      ) : null}
    </ScrollView>
    </>
  );
}

/**
 * One position in the outline, indented by how far down it reports: the
 * header of the team it heads, if any, its row, and the fold.
 */
function OutlineLine({ row, first, closed, members, me, filter, teamPositions, inTeam: own, nameOf, onOpen, onOpenChannel, onFold }: {
  row: OutlineRow;
  first: boolean;
  closed: boolean;
  members: ReadonlyMap<string, Member>;
  me: string;
  filter: ChartFilter;
  teamPositions: (team: Team) => Position[];
  /** The nearest named team at or above it, whose channel's DRI is tagged. */
  inTeam: Team | undefined;
  nameOf: (memberId: string) => string;
  onOpen: () => void;
  onOpenChannel: (spaceId: string, name: string) => void;
  onFold: () => void;
}) {
  const colors = useColors();
  const { position, depth, team, reports } = row;
  // A phone has room for a few steps of indent, then they share one.
  const indent = 14 + Math.min(depth, 4) * 16;
  const inTeam = team ? teamPositions(team) : [];
  const channelLine = team ? teamChannelLine(team, inTeam, nameOf) : null;
  return (
    <View>
      {first ? null : <View style={{ height: 0.5, marginLeft: indent, backgroundColor: colors.separator }} />}
      {team ? (
        <Pressable
          accessibilityLabel={`Team ${team.name}. Open ${team.spaceName}`}
          onPress={() => {
            if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
            onOpenChannel(team.spaceId, team.spaceName);
          }}
          style={({ pressed }) => ({ paddingLeft: indent, paddingRight: 14, paddingTop: 12, gap: 3, opacity: pressed ? 0.6 : 1 })}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Image
              source={team.visibility === 'private' ? 'sf:lock' : 'sf:number'}
              accessibilityLabel={team.visibility === 'private' ? 'Private team' : undefined}
              style={{ width: 14, height: 14 }}
              contentFit="contain"
              tintColor={colors.secondaryLabel}
            />
            <Text numberOfLines={1} style={{ flexShrink: 1, ...type.bodyStrong, color: colors.label }}>{team.name}</Text>
            {team.autonomous ? <ChartTag>Autonomous</ChartTag> : null}
            {team.archived ? <ChartTag>Archived</ChartTag> : null}
          </View>
          {channelLine ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{channelLine}</Text> : null}
          <Text style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>
            {holdersLine(countHolders(inTeam, members))} · {liveTasksLine(team)}
          </Text>
          {!closed && team.purpose ? <Text numberOfLines={2} style={{ ...type.caption, lineHeight: 18, color: colors.tertiaryLabel }}>{team.purpose}</Text> : null}
        </Pressable>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
        <View style={{ flex: 1, paddingLeft: indent }}>
          {position.reportsToHidden && depth === 0 ? <Text style={{ ...type.caption, fontStyle: 'italic', color: colors.tertiaryLabel, paddingTop: 10 }}>reports to a position you can’t see</Text> : null}
          <PositionRow position={position} members={members} me={me} filter={filter} first dri={holdsDri(own, position)} onOpen={onOpen} />
          {closed && reports > 0 ? <Text style={{ ...type.caption, color: colors.tertiaryLabel, paddingBottom: 10, marginTop: -4 }}>{reports === 1 ? '1 report' : `${reports} reports`} folded</Text> : null}
        </View>
        {reports > 0 ? (
          <Pressable
            hitSlop={6}
            accessibilityLabel={closed ? `Show who reports to ${position.title}` : `Fold who reports to ${position.title}`}
            onPress={onFold}
            style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}
          >
            <Image source={closed ? 'sf:chevron.right' : 'sf:chevron.down'} style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
