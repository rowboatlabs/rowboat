import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import type { Member, Space, Task } from '@rowboat/spaces-protocol';

import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { TaskRow } from '@/components/task-parts';
import { loadValue, peekValue } from '@/lib/spaces/cache';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { isToReview, refreshMyTasks, tasksBySpace, useMyTasks, useTaskRefs } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// Your tasks across the server (2026-12-01, "pods, org charts and tasks";
// harbor myTasks; the desktop's my-tasks-view.tsx): the tasks you have that
// are still to be done, and the ones waiting for your review, in every space
// you are in, grouped by space. Harbor decides the list. It is the same
// question an agent asks when it wakes ("what do I have"), drawn for a
// person. A row opens the task in its own space; nothing is changed from
// here. Opened from the More tab, beside Your threads.

/** Harbor is asked again this often while the list is on screen: a task given to you in a space this phone is not listening to shows up within a minute, as on the desktop. */
const REFRESH_MS = 60_000;

export default function MyTasksScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const { org, me } = params;
  const client = useOrgClient(org);
  const { tasks, loaded } = useMyTasks(org);
  const refs = useTaskRefs(org);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    () =>
      refreshMyTasks(client, org).then(
        () => setError(null),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      ),
    [client, org],
  );
  // On open, coming back from a task (it may be done now), and once a minute while this is the screen in front.
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load();
      }, REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  // Names and space names come from what Home already keeps: the org's spaces, and each one's roster.
  const [spaces, setSpaces] = useState<Space[]>(() => peekValue<Space[]>(`spaces:${org}`) ?? []);
  const [rosters, setRosters] = useState<Map<string, Member[]>>(() => new Map(peekValue<[string, Member[]][]>(`orgMembers:${org}`) ?? []));
  useEffect(() => {
    let cancelled = false;
    void loadValue<Space[]>(`spaces:${org}`).then((saved) => {
      if (!cancelled && saved) setSpaces((prev) => (prev.length ? prev : saved));
    });
    void loadValue<[string, Member[]][]>(`orgMembers:${org}`).then((saved) => {
      if (!cancelled && saved) setRosters((prev) => (prev.size ? prev : new Map(saved)));
    });
    return () => {
      cancelled = true;
    };
  }, [org]);
  // A space Home hasn't listed yet (joined since) is asked for by name, and for its roster.
  const listed = useMemo(() => [...new Set(tasks.map((t) => t.spaceId))], [tasks]);
  useEffect(() => {
    let cancelled = false;
    if (listed.some((id) => !spaces.some((s) => s.id === id))) {
      client.listSpaces({ includeDirect: true }).then((all) => !cancelled && setSpaces(all)).catch(() => {});
    }
    const missing = listed.filter((id) => !rosters.has(id));
    if (missing.length > 0) {
      void Promise.all(missing.map(async (id) => [id, await client.listMembers(id).catch(() => [] as Member[])] as const)).then((pairs) => {
        if (!cancelled) setRosters((prev) => new Map([...prev, ...pairs]));
      });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asked once per set of spaces on the list; what is known grows from the answers
  }, [client, listed]);

  const members = useMemo(() => {
    const out = new Map<string, Member>();
    for (const list of rosters.values()) for (const m of list) out.set(m.id, m);
    return out;
  }, [rosters]);

  // Home's order: shared spaces, then direct messages.
  const order = useMemo(() => [...spaces.filter((s) => s.kind !== 'direct'), ...spaces.filter((s) => s.kind === 'direct')].map((s) => s.id), [spaces]);
  const groups = useMemo(() => tasksBySpace(tasks, order), [tasks, order]);
  /** "#launch", or the other person's name in a DM, with what the task screen needs to say the same. */
  const whereOf = (spaceId: string): { label: string; title?: string; direct: boolean } => {
    const space = spaces.find((s) => s.id === spaceId);
    if (!space) return { label: 'A space', direct: false };
    if (space.kind !== 'direct') return { label: `#${space.name}`, title: space.name, direct: false };
    const roster = rosters.get(spaceId) ?? [];
    const other = roster.find((m) => m.id !== me) ?? roster.find((m) => m.id === me);
    const name = other ? (other.id === me ? `${other.displayName} (you)` : memberLabel(other)) : undefined;
    return { label: name ?? 'Direct message', ...(name ? { title: name } : {}), direct: true };
  };
  const link = (spaceId: string) => {
    const where = whereOf(spaceId);
    return { org, space: spaceId, me, ...(where.title ? { title: where.title } : {}), ...(where.direct ? { kind: 'direct' } : {}) };
  };
  const openTask = (task: Task) => router.push({ pathname: '/spaces/task', params: { ...link(task.spaceId), task: task.id } });

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, gap: 20 }}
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
      <Stack.Screen options={{ title: 'My tasks' }} />
      <StatusBanner error={error} offlineText={loaded ? "You're offline. Showing your tasks as last loaded." : "You're offline. Your tasks will load when you're back online."} onRetry={() => void load()} />
      {!loaded && !error ? <SkeletonRows count={6} subtitle style={{ marginHorizontal: 16 }} /> : null}
      {loaded && tasks.length === 0 ? (
        <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
          <Image source="sf:checklist" style={{ width: 30, height: 30, marginBottom: 6 }} tintColor={colors.tertiaryLabel} />
          <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>Nothing is waiting on you</Text>
          <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
            Tasks given to you, or sent to you for review, show up here. Open a space’s Tasks to take one.
          </Text>
        </View>
      ) : null}
      {groups.map((group) => {
        const where = whereOf(group.spaceId);
        return (
          <View key={group.spaceId} style={{ gap: 6 }}>
            {/* The space's name opens its Tasks, where one can be taken. */}
            <Pressable
              hitSlop={6}
              accessibilityLabel={`${where.label} tasks`}
              onPress={() => router.push({ pathname: '/spaces/tasks', params: link(group.spaceId) })}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 32, opacity: pressed ? 0.6 : 1 })}
            >
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, fontWeight: '600', color: colors.secondaryLabel }}>{where.label}</Text>
              <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{group.tasks.length}</Text>
            </Pressable>
            <View style={{ marginHorizontal: 16, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
              {group.tasks.map((task, i) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  refs={refs}
                  members={members}
                  first={i === 0}
                  showStatus
                  onOpen={() => openTask(task)}
                  // Yours to check, not to do: the one kind of row here that is not assigned to you.
                  lead={
                    isToReview(task, me) ? (
                      <View style={{ height: 24, paddingHorizontal: 8, justifyContent: 'center', borderRadius: 6, backgroundColor: 'rgba(245,158,11,0.16)' }}>
                        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.isDark ? '#fbbf24' : '#92590a' }}>To review</Text>
                      </View>
                    ) : undefined
                  }
                />
              ))}
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}
