import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import type { Chart, ChartMember, ChartSpace, Member } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { TaskStatusDot } from '@/components/task-parts';
import { useSpacesAccount } from '@/lib/spaces/account';
import { chartMemberIds, chartSpaceLine, inHand } from '@/lib/spaces/autonomy';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel, useChartRoster } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Autonomous spaces (2026-12-02, "autonomous spaces", in place of the org
// chart; harbor spec §5 Autonomous spaces): every autonomous space this member
// can read, its DRI, its other members, and what each has in hand. It is a
// read: nothing here changes a space. A space's name opens it; who runs it
// is changed from its Members screen. Opened from the More tab, under My tasks.
//
// Harbor says only that the chart changed (`chart_changed`, to every member)
// and the phone reads it again. Members joining and tasks moving do not send
// it, so the screen also reads again when it comes back into view and once a
// minute while it is in front.

/** While the chart is on screen it is read again this often: tasks move in spaces this phone is not listening to. */
const REFRESH_MS = 60_000;
/** Several frames about one change are one read. */
const DEBOUNCE_MS = 400;

export default function AutonomousSpacesScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const { org, me } = useLocalSearchParams<{ org: string; me: string }>();
  const client = useOrgClient(org);
  const cacheKey = `chart:${org}`;
  const [chart, setChart] = useState<Chart | null>(() => peekValue<Chart>(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const ids = useMemo(() => chartMemberIds(chart?.spaces ?? []), [chart]);
  // DRIs and members are anyone of the org, in any space: names and faces come from the org's roster.
  const members = useChartRoster(client, org, ids);

  useEffect(() => {
    let cancelled = false;
    void loadValue<Chart>(cacheKey).then((saved) => {
      if (!cancelled && saved) setChart((prev) => prev ?? saved);
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey]);

  const load = useCallback(
    () =>
      client.getChart().then(
        (next) => {
          setChart(next);
          saveValue(cacheKey, next);
          setError(null);
        },
        (err: unknown) => setError(friendlyError(err)),
      ),
    [client, cacheKey],
  );
  // On open, coming back from a space, and once a minute while this is the screen in front.
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load();
      }, REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
  );
  // Live: a space made autonomous or regular, a DRI named or gone, or an autonomous space renamed,
  // archived, made private or open. Joining or leaving a space changes which ones this member may read.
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

  const loaded = chart !== null;
  const spaces = chart?.spaces ?? [];
  const openSpace = (space: ChartSpace) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    router.push({ pathname: '/spaces/chat', params: { org, space: space.spaceId, title: space.name, me } });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, paddingHorizontal: 16, gap: 12 }}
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
      <Stack.Screen options={{ title: 'Autonomous spaces' }} />
      <StatusBanner error={error} offlineText={loaded ? "You're offline. Showing the spaces as last loaded." : "You're offline. They will load when you're back online."} onRetry={() => void load()} />
      {!loaded && !error ? <ActivityIndicator style={{ marginTop: 32 }} /> : null}
      {loaded && spaces.length === 0 ? (
        <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
          <Image source="sf:sparkles" style={{ width: 30, height: 30, marginBottom: 6 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
          <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>No autonomous spaces yet</Text>
          <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
            An autonomous space is run by its DRI, a team agent, with a charter that says what it is for. Make one from New space, or from a space's Members screen.
          </Text>
        </View>
      ) : null}
      {spaces.map((space) => (
        <View key={space.spaceId} style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
          <Pressable
            accessibilityLabel={`Open ${space.name}`}
            onPress={() => openSpace(space)}
            style={({ pressed }) => ({ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 10, gap: 3, backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Image
                source={space.visibility === 'private' ? 'sf:lock' : 'sf:number'}
                accessibilityLabel={space.visibility === 'private' ? 'Private space' : undefined}
                style={{ width: 14, height: 14 }}
                contentFit="contain"
                tintColor={colors.secondaryLabel}
              />
              <Text numberOfLines={1} style={{ flex: 1, ...type.bodyStrong, color: colors.label }}>{space.name}</Text>
              {space.archived ? <Tag>Archived</Tag> : null}
              <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
            </View>
            <Text style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>{chartSpaceLine(space)}</Text>
          </Pressable>
          <View style={{ paddingLeft: 14 }}>
            <View style={{ height: 0.5, backgroundColor: colors.separator }} />
            {space.dri ? (
              <MemberRow entry={space.dri} members={members} me={me} dri first />
            ) : (
              // A DRI who left leaves the space autonomous with no one running it, until a member names another (spec §5).
              <Text style={{ ...type.caption, color: colors.tertiaryLabel, paddingVertical: 10 }}>No DRI: a member can name one from the space's Members screen</Text>
            )}
            {space.members.length > 0 ? (
              <View style={{ marginLeft: 6, paddingLeft: 12, borderLeftWidth: 1.5, borderLeftColor: colors.separator }}>
                {space.members.map((m) => (
                  <MemberRow key={m.memberId} entry={m} members={members} me={me} first={false} />
                ))}
              </View>
            ) : null}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

/** A small outlined word beside a name: "DRI", "Archived". */
function Tag({ children }: { children: string }) {
  const colors = useColors();
  return (
    <View style={{ height: 18, paddingHorizontal: 6, justifyContent: 'center', borderRadius: 9, borderWidth: 1, borderColor: colors.separator }}>
      <Text style={{ fontSize: 11, fontWeight: '600', color: colors.secondaryLabel }}>{children}</Text>
    </View>
  );
}

/** One member of an autonomous space: face, name, whether they are its DRI, and the task in hand or that they are idle. */
function MemberRow({ entry, members, me, dri = false, first }: { entry: ChartMember; members: ReadonlyMap<string, Member>; me: string; dri?: boolean; first: boolean }) {
  const colors = useColors();
  const member = members.get(entry.memberId);
  const name = member ? memberLabel(member) : 'Unknown member';
  const work = inHand(entry);
  return (
    <View accessible accessibilityLabel={`${name}${dri ? ', DRI' : ''}. ${work.text}`}>
      {first ? null : <View style={{ height: 0.5, backgroundColor: colors.separator }} />}
      <View style={{ paddingVertical: 10, paddingRight: 14, gap: 5 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Avatar id={entry.memberId} name={name} size={20} url={member?.avatarUrl} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, fontWeight: '600', color: colors.label }}>{name}</Text>
          {entry.memberId === me ? <Text style={{ fontSize: 11, color: colors.tertiaryLabel }}>you</Text> : null}
          {member?.kind === 'agent' ? <Text style={{ fontSize: 11, color: colors.tertiaryLabel }}>Agent</Text> : null}
          {dri ? <Tag>DRI</Tag> : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {work.status ? <TaskStatusDot status={work.status} /> : <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.separator }} />}
          <Text numberOfLines={1} style={{ flex: 1, ...type.caption, color: work.status ? colors.secondaryLabel : colors.tertiaryLabel }}>{work.text}</Text>
        </View>
      </View>
    </View>
  );
}
