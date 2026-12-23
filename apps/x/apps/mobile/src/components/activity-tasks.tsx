import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Alert, AppState, Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import type { Member, Task, TaskStatus } from '@rowboat/spaces-protocol';

import { Image } from '@/components/sf-image';
import { SkeletonRows } from '@/components/skeleton';
import { StatusBanner } from '@/components/status-banner';
import { TaskDoneRow, TaskRow } from '@/components/task-parts';
import { TaskPromptSheet, TaskStatusSheet, type TaskPrompt } from '@/components/task-sheets';
import { spaceParams, whereOf, type Where } from '@/lib/spaces/across';
import { useSpacesAccount, type SpacesOrg } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { loadDirectory, useDirectories } from '@/lib/spaces/directory';
import { friendlyError } from '@/lib/spaces/errors';
import { memberLabel } from '@/lib/spaces/profiles';
import {
  FINISHED_DAYS,
  TASK_GROUPS,
  changeTask,
  groupTasks,
  isMine,
  latestTasks,
  listedTasks,
  moveTo,
  refreshAllTasks,
  refreshMyTasks,
  takeTask,
  taskList,
  useTaskLists,
  useTaskRefs,
  useTaskStoreVersion,
  type TaskScope,
} from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Activity's Tasks (2026-12-22, #1777 and #1786; the desktop's Activity Tasks
// tab from #1776 and #1783): every task in every space you are in, in one
// list grouped by status as a space's Tasks screen is, with Done holding what
// was finished in the last FINISHED_DAYS. Each row names its space and opens
// the task there; its status is changed, or it is taken, in place, and each
// write goes to the task's own space. A task in an archived space only reads.
//
// Everyone | Mine, opening on Everyone, as the desktop does since #1783: the
// tab is for seeing the whole team's work at once. Mine is what is yours to
// do or to review. Harbor decides both lists (allTasks, myTasks).
//
// Not on the phone: the desktop's Board, which needs a wide screen and a
// drag, and its Day | Week | Month periods; Done here is the last 30 days.
// New task needs a space picked first, so it stays in the space's own Tasks.

/** Asked again this often while the tab is in front, as My tasks is: a task given to you in a space this phone is not listening to shows up within a minute. */
const REFRESH_MS = 60_000;
const OFFLINE = "You're offline. Try again when you're back online.";

const EMPTY: Record<TaskScope, { title: string; body: string }> = {
  mine: { title: 'Nothing is waiting on you', body: 'Tasks given to you, or sent to you for review, show up here. Open a space’s Tasks to take one.' },
  all: { title: 'No tasks yet', body: 'Tasks in any space you are in show up here. Open a space’s Tasks to add one.' },
};

interface Row {
  org: SpacesOrg;
  task: Task;
  where: Where;
  /** The task's space is one you may write in: not archived. */
  writable: boolean;
}
type Section = { id: string; label: string; data: Row[]; count: number };

export function ActivityTasks({ header }: { header: ReactNode }) {
  const colors = useColors();
  const account = useSpacesAccount();
  const orgs = useMemo(() => account.orgs ?? [], [account.orgs]);
  const clients = useMemo(
    () => new Map(orgs.map((org) => [org.address, new SpacesClient({ baseUrl: `https://${org.address}`, token: account.getAccessToken })])),
    [orgs, account.getAccessToken],
  );
  const lists = useTaskLists();
  const version = useTaskStoreVersion();
  const directories = useDirectories();
  const [scope, setScope] = useState<TaskScope>('all');
  const [doneOpen, setDoneOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [taking, setTaking] = useState<string | null>(null);
  // The row a sheet is about. It outlives the sheet's closing, so the sheet keeps its content while it slides away.
  const [sheetRow, setSheetRow] = useState<Row | null>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const [prompt, setPrompt] = useState<TaskPrompt | null>(null);

  // --- reading ---------------------------------------------------------------------
  const load = useCallback(async () => {
    const reads = await Promise.allSettled(
      orgs.flatMap((org) => {
        const client = clients.get(org.address)!;
        // The spaces and their rosters: what each row's space is called, who has it, and who it can be handed to.
        void loadDirectory(client, org.address);
        return [refreshAllTasks(client, org.address), refreshMyTasks(client, org.address)];
      }),
    );
    setError(reads.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason ?? null);
  }, [orgs, clients]);
  // On open, coming back from a task (it may have moved), and once a minute while this is the screen in front.
  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void load();
      }, REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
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

  const loaded = orgs.every((org) => taskList(lists, 'all', org.address).loaded && taskList(lists, 'mine', org.address).loaded);
  const rows = useMemo((): Row[] => {
    const out: Row[] = [];
    for (const org of orgs) {
      const listed = listedTasks(taskList(lists, 'all', org.address).tasks, taskList(lists, 'mine', org.address).tasks);
      const directory = directories.get(org.address);
      for (const task of latestTasks(org.address, listed)) {
        if (scope === 'mine' && !isMine(task, org.memberId)) continue;
        const space = directory?.spaces?.find((s) => s.id === task.spaceId);
        const where = whereOf(space, directory?.rosters.get(task.spaceId), org.memberId, memberLabel);
        // Several servers on one phone: a row says which, as a space's name alone may be on both.
        const label = orgs.length > 1 ? `${where.label} · ${org.name}` : where.label;
        out.push({ org, task, where: { ...where, label }, writable: !where.archived });
      }
    }
    // Newest first across servers, as each one lists its own.
    return out.sort((a, b) => (a.task.createdAt === b.task.createdAt ? (a.task.id < b.task.id ? 1 : -1) : a.task.createdAt < b.task.createdAt ? 1 : -1));
    // `version`: the store moved, so `latestTasks` has newer copies to give.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgs, lists, directories, scope, version]);

  const sections = useMemo((): Section[] => {
    const rowOf = new Map(rows.map((r) => [r.task, r]));
    const groups = groupTasks(rows.map((r) => r.task));
    return TASK_GROUPS.map((g): Section => {
      const data = groups[g.id].map((t) => rowOf.get(t)!);
      // Done folds away under its heading, as the desktop's List folds it: it is what is over.
      return { id: g.id, label: g.id === 'done' ? `Done · last ${FINISHED_DAYS} days` : g.label, data: g.id === 'done' && !doneOpen ? [] : data, count: data.length };
    }).filter((s) => s.count > 0);
  }, [rows, doneOpen]);

  // --- doing -------------------------------------------------------------------------
  const clientOf = (row: Row) => clients.get(row.org.address)!;
  const open = (row: Row) => router.push({ pathname: '/spaces/task', params: { ...spaceParams(row.org.address, row.org.memberId, row.task.spaceId, row.where), task: row.task.id } });
  const take = (row: Row) => {
    if (taking) return;
    setTaking(row.task.id);
    takeTask(clientOf(row), row.org.address, row.task)
      .then((answer) => {
        if (answer.taken) return;
        const has = answer.task.assignee ? membersByOrg.get(row.org.address)?.get(answer.task.assignee) : undefined;
        Alert.alert(`${has ? memberLabel(has) : 'Someone else'} already has this task`);
      })
      .catch((err) => Alert.alert("Couldn't take the task", friendlyError(err, OFFLINE)))
      .finally(() => setTaking(null));
  };
  const askStatus = (row: Row) => {
    setSheetRow(row);
    setStatusOpen(true);
  };
  // The status menu's pick, as the task screen takes it: a move that needs words opens its sheet, the rest is written at once.
  const pickStatus = (status: TaskStatus) => {
    const row = sheetRow;
    if (!row) return;
    const move = moveTo(row.task, status, row.org.memberId);
    if (!move) return;
    if ('prompt' in move) {
      setPrompt({ kind: move.prompt, task: row.task });
      return;
    }
    changeTask(clientOf(row), row.org.address, row.task, move.change)
      .then(() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      })
      .catch((err) => Alert.alert('Couldn’t change the task', friendlyError(err, OFFLINE)));
  };
  const pickScope = (next: TaskScope) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setScope(next);
  };
  const refresh = () => {
    setRefreshing(true);
    void load().finally(() => setRefreshing(false));
  };

  const promptOrg = sheetRow?.org ?? orgs[0];
  const promptMembers = sheetRow ? directories.get(sheetRow.org.address)?.rosters.get(sheetRow.task.spaceId) ?? [] : [];

  return (
    <>
      <SectionList
        sections={sections}
        keyExtractor={(row) => `${row.org.address}/${row.task.id}`}
        stickySectionHeadersEnabled={false}
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            {header}
            <SegmentedControl
              values={['Everyone', 'Mine']}
              selectedIndex={scope === 'all' ? 0 : 1}
              onChange={(e) => pickScope(e.nativeEvent.selectedSegmentIndex === 0 ? 'all' : 'mine')}
              style={{ marginHorizontal: 16 }}
            />
            <StatusBanner error={error} offlineText={rows.length > 0 ? "You're offline. Showing tasks as last loaded." : "You're offline. Tasks will load when you're back online."} onRetry={() => void load()} />
            {!loaded && !error ? <SkeletonRows count={6} subtitle style={{ marginHorizontal: 16 }} /> : null}
          </View>
        }
        renderSectionHeader={({ section }) =>
          section.id === 'done' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: doneOpen }}
              accessibilityLabel={`${section.label}, ${section.count}`}
              onPress={() => {
                if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                setDoneOpen((now) => !now);
              }}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 32, paddingTop: 16, paddingBottom: 6, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ ...type.section, color: colors.secondaryLabel }}>{section.label}</Text>
              <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{section.count}</Text>
              <View style={{ flex: 1 }} />
              <Image source={doneOpen ? 'sf:chevron.down' : 'sf:chevron.right'} style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
            </Pressable>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 32, paddingTop: 16, paddingBottom: 6 }}>
              <Text style={{ ...type.section, color: colors.secondaryLabel }}>{section.label}</Text>
              <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{section.count}</Text>
            </View>
          )
        }
        renderItem={({ item: row, index, section }) => {
          const last = index === section.data.length - 1;
          const members = membersByOrg.get(row.org.address) ?? new Map<string, Member>();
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
                <TaskDoneRow task={row.task} members={members} first={index === 0} where={row.where.label} onOpen={() => open(row)} />
              ) : (
                <RowWithRefs
                  row={row}
                  members={members}
                  first={index === 0}
                  taking={taking === row.task.id}
                  onOpen={() => open(row)}
                  {...(row.writable ? { onTake: () => take(row), onStatus: () => askStatus(row) } : {})}
                />
              )}
            </View>
          );
        }}
        ListEmptyComponent={
          loaded && !error ? (
            <View style={{ alignItems: 'center', marginTop: 48, gap: 6, paddingHorizontal: 32 }}>
              <Image source="sf:checklist" style={{ width: 30, height: 30, marginBottom: 6 }} tintColor={colors.tertiaryLabel} />
              <Text style={{ ...type.bodyStrong, color: colors.label, textAlign: 'center' }}>{EMPTY[scope].title}</Text>
              <Text style={{ ...type.caption, lineHeight: 18, textAlign: 'center', color: colors.tertiaryLabel }}>{EMPTY[scope].body}</Text>
            </View>
          ) : null
        }
      />
      <TaskStatusSheet visible={statusOpen} status={sheetRow?.task.status ?? 'open'} onPick={pickStatus} onClose={() => setStatusOpen(false)} />
      {promptOrg ? (
        <TaskPromptSheet
          prompt={prompt}
          client={clients.get(promptOrg.address)!}
          org={promptOrg.address}
          members={promptMembers}
          me={promptOrg.memberId}
          onClose={() => setPrompt(null)}
        />
      ) : null}
    </>
  );
}

/** A live row, with what its own org's reads say of the tasks it waits on. */
function RowWithRefs({ row, ...rest }: {
  row: Row;
  members: ReadonlyMap<string, Member>;
  first: boolean;
  taking: boolean;
  onOpen: () => void;
  onTake?: () => void;
  onStatus?: () => void;
}) {
  const refs = useTaskRefs(row.org.address);
  return <TaskRow task={row.task} refs={refs} where={row.where.label} {...rest} />;
}
