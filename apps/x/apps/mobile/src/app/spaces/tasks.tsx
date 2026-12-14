import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, SectionList, Text, View } from 'react-native';
import type { Member, Task, TaskRefInfo } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { BottomSheet } from '@/components/bottom-sheet';
import { Group, PrimaryButton } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { TaskDoneRow, TaskRow, useTakeTask } from '@/components/task-parts';
import { useSpacesAccount } from '@/lib/spaces/account';
import { loadRoster, loadValue, peekRoster, saveRoster, saveValue } from '@/lib/spaces/cache';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { TASK_GROUPS, filterTasks, groupTasks, loadSpaceTasks, noteTaskRefs, noteTasks, useSpaceTasks, useTaskRefs, type AssigneeFilter } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// A space's tasks (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks; the desktop's Tasks tab, space-tasks-view.tsx): who is doing what
// here, and what got done, without reading the whole channel. One list,
// grouped by status: Open, In progress, Blocked, In review, then Done, which
// holds done and cancelled together, most recently finished first, each
// with what came of it (the desktop's Done view, as the last section). The header filters by whose tasks they
// are and opens New task. Everything drawn comes from the task store, so a
// task taken or finished anywhere, by a person or an agent, moves here
// without asking Harbor again. Opened from the space's ⋯ menu, as its
// Threads and Files are.

const FILTER_ICON = 'line.3.horizontal.decrease.circle';
type Cached = { tasks: Task[]; refs: TaskRefInfo[] };
type Section = { id: string; label: string; data: Task[] };

export default function SpaceTasksScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; title?: string; me: string; kind?: string }>();
  const { org, space, me } = params;
  const client = useOrgClient(org);
  // "#launch", or the other person's name in a DM.
  const spaceLabel = params.title ? (params.kind === 'direct' ? params.title : `#${params.title}`) : 'this space';

  const tasks = useSpaceTasks(org, space);
  const refs = useTaskRefs(org);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [assignee, setAssignee] = useState<AssigneeFilter>('all');
  const [filterOpen, setFilterOpen] = useState(false);

  const [roster, setRoster] = useState<Member[] | null>(() => peekRoster(org, space) ?? null);
  const members = useMemo(() => new Map((roster ?? []).map((m) => [m.id, m])), [roster]);
  // Reading follows reading the space (an open space's tasks are read without joining); writing takes membership.
  const writable = roster === null || members.has(me);
  const { take, taking } = useTakeTask(client, org, members);

  // --- reading -----------------------------------------------------------------
  const cacheKey = `tasks:${org}:${space}`;
  const load = useCallback(async () => {
    try {
      const read = await loadSpaceTasks(client, org, space);
      saveValue<Cached>(cacheKey, read);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, [client, org, space, cacheKey]);

  useEffect(() => {
    let cancelled = false;
    // What this phone saw last time paints first. The store keeps the newer copy of each task, so a saved one never replaces what a read or an event brought.
    void loadValue<Cached>(cacheKey).then((saved) => {
      if (cancelled || !saved) return;
      noteTasks(org, saved.tasks);
      noteTaskRefs(org, saved.refs);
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

  // On open, and coming back from a task or from New task.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  // Live: every change to a task in this space, whoever made it. A socket that came back missed whatever changed meanwhile, so it asks again.
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    let subscribedOnce = false;
    const off = live.subscribe(space, (frame) => {
      if (frame.kind === 'subscribed') {
        if (subscribedOnce) void load();
        subscribedOnce = true;
      } else if (frame.kind === 'event' && frame.event.type === 'task') noteTasks(org, [frame.event.task]);
    });
    return () => {
      off();
      live.close();
    };
  }, [org, space, account, load]);

  // --- what is shown -------------------------------------------------------------
  // The members the filter offers: whoever has a task here, by name.
  const assignees = useMemo(() => {
    const ids = [...new Set(tasks.flatMap((t) => (t.assignee && t.assignee !== me ? [t.assignee] : [])))];
    return ids.map((id) => ({ id, name: members.has(id) ? memberLabel(members.get(id)!) : 'Unknown member' })).sort((a, b) => a.name.localeCompare(b.name));
  }, [tasks, members, me]);
  const filters: { id: AssigneeFilter; label: string }[] = [
    { id: 'all', label: 'Everyone' },
    { id: me, label: 'Assigned to me' },
    { id: 'unassigned', label: 'Unassigned' },
    ...assignees.map((m) => ({ id: m.id, label: m.name })),
  ];
  const filterLabel = filters.find((f) => f.id === assignee)?.label ?? 'Everyone';
  const shown = useMemo(() => filterTasks(tasks, assignee), [tasks, assignee]);
  const sections = useMemo(() => {
    const groups = groupTasks(shown);
    return TASK_GROUPS.map((g): Section => ({ id: g.id, label: g.label, data: groups[g.id] })).filter((s) => s.data.length > 0);
  }, [shown]);

  const openTask = (task: Task) => router.push({ pathname: '/spaces/task', params: { org, space: task.spaceId, task: task.id, me, ...(params.title ? { title: params.title } : {}), ...(params.kind ? { kind: params.kind } : {}) } });
  const newTask = () => router.push({ pathname: '/spaces/new-task', params: { org, space, me, ...(params.title ? { title: params.title } : {}), ...(params.kind ? { kind: params.kind } : {}) } });
  const pickFilter = (id: AssigneeFilter) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setAssignee(id);
  };

  const refresh = () => {
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Tasks' }} />
      {/* iOS gets native header items; Android draws its own and a sheet, as the threads filter does (its toolbar menu drops SF icons). */}
      {process.env.EXPO_OS === 'ios' ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon={assignee === 'all' ? FILTER_ICON : `${FILTER_ICON}.fill`} accessibilityLabel="Whose tasks">
            {filters.map((f) => (
              <Stack.Toolbar.MenuAction key={f.id} isOn={assignee === f.id} onPress={() => pickFilter(f.id)}>
                {f.label}
              </Stack.Toolbar.MenuAction>
            ))}
          </Stack.Toolbar.Menu>
          {writable ? <Stack.Toolbar.Button icon="plus" accessibilityLabel="New task" onPress={newTask} /> : null}
        </Stack.Toolbar>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
                <Pressable hitSlop={10} accessibilityLabel="Whose tasks" onPress={() => setFilterOpen(true)}>
                  <Image source={`sf:${FILTER_ICON}${assignee === 'all' ? '' : '.fill'}`} style={{ width: 22, height: 22 }} tintColor={colors.label} />
                </Pressable>
                {writable ? (
                  <Pressable hitSlop={10} accessibilityLabel="New task" onPress={newTask}>
                    <Image source="sf:plus" style={{ width: 20, height: 20 }} tintColor={colors.label} />
                  </Pressable>
                ) : null}
              </View>
            ),
          }}
        />
      )}
      <SectionList
        sections={sections}
        keyExtractor={(task) => task.id}
        stickySectionHeadersEnabled={false}
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        ListHeaderComponent={
          <View style={{ gap: 10 }}>
            <StatusBanner error={error} offlineText={tasks.length > 0 ? "You're offline. Showing the tasks saved on this phone." : "You're offline. Tasks will load when you're back online."} onRetry={() => void load()} />
            {assignee !== 'all' ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 20, marginBottom: 6 }}>
                <Image source={`sf:${FILTER_ICON}`} style={{ width: 14, height: 14 }} tintColor={colors.secondaryLabel} />
                <Text numberOfLines={1} style={{ flex: 1, ...type.caption, color: colors.secondaryLabel }}>{filterLabel}</Text>
                <Pressable hitSlop={12} accessibilityLabel="Show everyone’s tasks" onPress={() => pickFilter('all')}>
                  <Image source="sf:xmark.circle.fill" style={{ width: 17, height: 17 }} tintColor={colors.tertiaryLabel} />
                </Pressable>
              </View>
            ) : null}
            {!loaded && tasks.length === 0 && !error ? <SkeletonRows count={6} subtitle style={{ marginHorizontal: 16 }} /> : null}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 32, paddingTop: 16, paddingBottom: 6 }}>
            <Text style={{ ...type.section, color: colors.secondaryLabel }}>{section.label}</Text>
            <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{section.data.length}</Text>
          </View>
        )}
        renderItem={({ item: task, index, section }) => {
          const last = index === section.data.length - 1;
          return (
            // One card per section, drawn row by row so the list stays virtualized.
            <View
              style={{
                marginHorizontal: 16, overflow: 'hidden', backgroundColor: colors.card, borderCurve: 'continuous',
                borderTopLeftRadius: index === 0 ? 20 : 0, borderTopRightRadius: index === 0 ? 20 : 0,
                borderBottomLeftRadius: last ? 20 : 0, borderBottomRightRadius: last ? 20 : 0,
              }}
            >
              {section.id === 'done' ? (
                // What got done here, without opening each task: what came of it, its links, who had it and who finished it.
                <TaskDoneRow task={task} members={members} first={index === 0} onOpen={() => openTask(task)} />
              ) : (
                <TaskRow task={task} refs={refs} members={members} first={index === 0} onOpen={() => openTask(task)} taking={taking === task.id} {...(writable ? { onTake: () => take(task) } : {})} />
              )}
            </View>
          );
        }}
        ListEmptyComponent={
          loaded && !error ? (
            tasks.length === 0 ? (
              <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
                <Image source="sf:checklist" style={{ width: 30, height: 30, marginBottom: 6 }} tintColor={colors.tertiaryLabel} />
                <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>No tasks in {spaceLabel} yet</Text>
                <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>
                  A task is a piece of work a member asks for here, of a person or an agent: who has it, where it stands, and what came of it.
                </Text>
                {writable ? (
                  <View style={{ alignSelf: 'stretch', marginTop: 14 }}>
                    <PrimaryButton label="New task" onPress={newTask} />
                  </View>
                ) : null}
              </View>
            ) : (
              <Text style={{ ...type.caption, textAlign: 'center', color: colors.tertiaryLabel, marginTop: 40, paddingHorizontal: 32 }}>No task matches this filter.</Text>
            )
          ) : null
        }
      />
      {process.env.EXPO_OS === 'ios' ? null : (
        <BottomSheet
          visible={filterOpen}
          onClose={() => setFilterOpen(false)}
          maxHeight={0.7}
          style={{ marginHorizontal: 12, marginBottom: 40, padding: 12, borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.groupedBackground }}
        >
          <Group label="Whose tasks">
            <ScrollView style={{ flexGrow: 0 }}>
              {filters.map((f, i) => (
                // Not the grouped Row: its hairline starts past a leading glyph, and these rows have none.
                <Pressable
                  key={f.id}
                  onPress={() => {
                    setAssignee(f.id);
                    setFilterOpen(false);
                  }}
                  style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
                >
                  {i === 0 ? null : <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14 }}>
                    <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{f.label}</Text>
                    {assignee === f.id ? <Image source="sf:checkmark" style={{ width: 16, height: 16 }} tintColor={colors.accent} /> : null}
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </Group>
        </BottomSheet>
      )}
    </>
  );
}
