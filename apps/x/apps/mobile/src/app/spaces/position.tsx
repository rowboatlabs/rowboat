import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { directReports, reportsTo, teamHeadedBy, teamOf, type Member, type Position, type Space, type Task } from '@rowboat/spaces-protocol';

import { ChartSection, ChartTag, Holder, PositionRow, PositionTitleSheet } from '@/components/chart-parts';
import { ChatMarkdown } from '@/components/markdown';
import { Image } from '@/components/sf-image';
import { TaskStatusDot } from '@/components/task-parts';
import { MemberPickSheet, TaskMenuSheet } from '@/components/task-sheets';
import { loadValue, peekValue } from '@/lib/spaces/cache';
import {
  addReport,
  applyChart,
  canAddReport,
  canChangePosition,
  canEmptyPosition,
  channelOf,
  emptyPosition,
  fillPosition,
  holderCandidates,
  holdsDri,
  positionTasks,
  refreshChart,
  renamePosition,
  useChart,
  type ChartSelf,
} from '@/lib/spaces/chart';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrg, useOrgClient } from '@/lib/spaces/invites';
import { documentToRenderable } from '@/lib/note-markdown';
import { memberLabel, useChartRoster } from '@/lib/spaces/profiles';
import { TASK_STATUS_LABEL, loadSpaceTasks, useSpaceTasks } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail, SkeletonLines } from '@/components/skeleton';

// One position, opened from its row on the chart (2026-12-01, "pods, org
// charts and tasks"; the desktop's chart-position-panel.tsx): the job, apart
// from whoever does it. Who holds it, whom it reports to, who reports to it,
// its team and channel, the manual that says what the job owns, and the live
// work that follows it.
//
// Since 2026-12-02 (one tree of positions with named teams) whom it reports
// to is stored, and an agent may report to an agent. Its team is the nearest
// named team at or above it; its channel (`position.spaceId`, worked out by
// Harbor) is that team's space, or the org's default space, and is where its
// tasks, its manual and its chat are.
//
// A person above it, or an admin, fills it, empties it or renames it from
// the ⋯ menu; whoever holds it or a position above it adds a report under
// it. Each is one change in a batch of one. Harbor decides; what it says
// when it refuses is shown here.

const OFFLINE = "You're offline. Try again when you're back online.";
const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

export default function PositionScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string; position: string }>();
  const { org, me } = params;
  const client = useOrgClient(org);
  const admin = useOrg(org)?.role === 'admin';
  const { chart, loaded } = useChart(org);
  const members = useChartRoster(client, org, chart);
  const position = chart.positions.find((p) => p.id === params.position);
  const team = position ? teamOf(chart, position.id) : undefined;
  const channel = position ? channelOf(chart, position) : undefined;

  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sheet, setSheet] = useState<'menu' | 'holder' | 'rename' | 'add' | null>(null);

  // On open, and coming back from a task or the manual's file.
  useFocusEffect(
    useCallback(() => {
      refreshChart(client, org).then(
        () => setError(null),
        (err: unknown) => setError(err instanceof Error ? err.message : String(err)),
      );
    }, [client, org]),
  );

  // The spaces this member is in: changing a position is an act in its channel.
  const [spaces, setSpaces] = useState<Space[]>(() => peekValue<Space[]>(`spaces:${org}`) ?? []);
  useEffect(() => {
    let cancelled = false;
    void loadValue<Space[]>(`spaces:${org}`).then((saved) => {
      if (!cancelled && saved) setSpaces((prev) => (prev.length ? prev : saved));
    });
    client
      .listSpaces({ includeDirect: true })
      .then((all) => !cancelled && setSpaces(all))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, org]);
  const self: ChartSelf = useMemo(() => ({ memberId: me, admin, memberOf: new Set(spaces.map((s) => s.id)) }), [me, admin, spaces]);
  const mayChange = !!position && canChangePosition(chart, position, self);
  const mayAdd = !!position && canAddReport(chart, position, self);

  // The tasks in its channel, for the ones that follow this position. Asked again when the chart says its work moved.
  const spaceId = channel?.spaceId;
  const tasks = useSpaceTasks(org, spaceId ?? '');
  const [tasksError, setTasksError] = useState<string | null>(null);
  useEffect(() => {
    if (!spaceId) return;
    let cancelled = false;
    loadSpaceTasks(client, org, spaceId).then(
      () => !cancelled && setTasksError(null),
      (err: unknown) => !cancelled && setTasksError(friendlyError(err, "You're offline. Its tasks will load when you're back online.")),
    );
    return () => {
      cancelled = true;
    };
  }, [client, org, spaceId, position?.liveTasks, position?.current?.taskId, position?.current?.status]);

  /** One change, as a batch of one. Harbor's refusal is shown above the fields. */
  const change = async (ops: Parameters<typeof applyChart>[2]): Promise<boolean> => {
    setSaving(true);
    setRefused(null);
    try {
      await applyChart(client, org, ops);
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return true;
    } catch (err) {
      setRefused(friendlyError(err, OFFLINE));
      return false;
    } finally {
      setSaving(false);
    }
  };

  if (!position) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: colors.background }}>
        <Stack.Screen options={{ title: 'Position' }} />
        {loaded || error ? (
          <Text accessibilityRole="alert" style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>
            {error && !loaded ? friendlyError(error, "You're offline. This position will load when you're back online.") : 'This position is not on the chart you can see.'}
          </Text>
        ) : (
          <SkeletonDetail style={{ alignSelf: 'stretch', flex: 1 }} />
        )}
      </View>
    );
  }

  const above = reportsTo(chart, position);
  const working = positionTasks(tasks, position.id);
  const candidates = holderCandidates(position, members.values());
  const reports = directReports(chart, position.id);
  const heads = teamHeadedBy(chart, position.id);
  const menuRows = [
    ...(mayChange ? [{ key: 'holder', icon: 'sf:person.badge.plus', label: position.holder ? 'Give it to someone else' : 'Fill this position', run: () => setSheet('holder') }] : []),
    ...(mayChange && canEmptyPosition(position)
      ? [{
          key: 'empty', icon: 'sf:person.badge.minus', label: 'Empty this position',
          run: () =>
            Alert.alert('Empty this position?', 'It stands open, and its live tasks wait, unassigned, for whoever holds it next. Its holder stays in its channel.', [
              { text: 'Keep', style: 'cancel' },
              { text: 'Empty it', style: 'destructive', onPress: () => void change(emptyPosition(position.id)) },
            ]),
        }]
      : []),
    ...(mayChange ? [{ key: 'rename', icon: 'sf:pencil', label: 'Rename', run: () => setSheet('rename') }] : []),
    ...(mayAdd ? [{ key: 'add', icon: 'sf:plus', label: 'Add a report', run: () => setSheet('add') }] : []),
  ];
  const openTask = (task: Task) => router.push({ pathname: '/spaces/task', params: { org, space: task.spaceId, task: task.id, me, ...(channel ? { title: channel.name } : {}) } });
  const openChannel = () => channel && router.push({ pathname: '/spaces/chat', params: { org, space: channel.spaceId, title: channel.name, me } });
  const openPosition = (id: string) => router.push({ pathname: '/spaces/position', params: { org, me, position: id } });

  return (
    <>
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 40, gap: 18 }}>
      <Stack.Screen
        options={{
          title: 'Position',
          headerRight: () =>
            menuRows.length > 0 ? (
              <Pressable hitSlop={10} accessibilityLabel="Position options" onPress={() => setSheet('menu')}>
                <Image source="sf:ellipsis.circle" style={{ width: 21, height: 21 }} contentFit="contain" tintColor={colors.label} />
              </Pressable>
            ) : null,
        }}
      />
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <Text selectable style={{ fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3, color: colors.label }}>{position.title}</Text>
          {holdsDri(team, position) ? <ChartTag>DRI</ChartTag> : null}
          {saving ? <ActivityIndicator size="small" /> : null}
        </View>
        {heads ? <Text style={{ ...type.caption, color: colors.secondaryLabel }}>Heads #{heads.name}</Text> : null}
      </View>

      {refused ? (
        <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderCurve: 'continuous', borderWidth: 1, borderColor: colors.destructive, backgroundColor: colors.secondaryBackground }}>
          <Text selectable style={{ flex: 1, ...type.caption, lineHeight: 18, color: colors.destructive }}>{refused}</Text>
          <Pressable hitSlop={10} accessibilityLabel="Dismiss" onPress={() => setRefused(null)}>
            <Image source="sf:xmark" style={{ width: 11, height: 11, marginTop: 3 }} tintColor={colors.destructive} />
          </Pressable>
        </View>
      ) : null}

      <View style={{ borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.secondaryBackground }}>
        <Field label="Holder" first {...(mayChange ? { onPress: () => setSheet('holder') } : {})}>
          {position.holder ? <Holder memberId={position.holder} members={members} me={me} size={22} /> : <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Open: no one holds it yet</Text>}
        </Field>
        <Field label="Reports to" {...(above && 'position' in above ? { onPress: () => openPosition(above.position.id) } : {})}>
          {above === undefined ? (
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>No one: it is at the top of the chart</Text>
          ) : 'hidden' in above ? (
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>a position you can’t see</Text>
          ) : (
            <Above position={above.position} teamName={teamOf(chart, above.position.id)?.name} members={members} me={me} />
          )}
        </Field>
        <Field label="Team">
          {team ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <Text style={{ fontSize: 15, fontWeight: '500', color: colors.label }}>{team.name}</Text>
              {team.autonomous ? <ChartTag>Autonomous</ChartTag> : null}
              {team.archived ? <ChartTag>Archived</ChartTag> : null}
            </View>
          ) : (
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>No named team</Text>
          )}
        </Field>
        {/* Its channel (2026-12-02): its team's space, which may be shared, or the org's default space. */}
        <Field label="Channel" {...(channel ? { onPress: () => void openChannel() } : {})}>
          {channel ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Image source={team?.visibility === 'private' ? 'sf:lock' : 'sf:number'} style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, color: colors.label }}>{channel.name}</Text>
            </View>
          ) : (
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>None: the org has no default space</Text>
          )}
        </Field>
      </View>

      <ChartSection
        title={reports.length > 0 ? `Direct reports · ${reports.length}` : 'Direct reports'}
        action={
          mayAdd ? (
            <Pressable hitSlop={8} onPress={() => setSheet('add')} style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}>
              <Text style={{ fontSize: 13, fontWeight: '500', color: '#0a84ff' }}>Add a report</Text>
            </Pressable>
          ) : undefined
        }
      >
        {reports.length === 0 ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>No one reports to this position.</Text> : null}
        {reports.map((report, i) => (
          <PositionRow key={report.id} position={report} members={members} me={me} filter="everyone" first={i === 0} dri={holdsDri(teamOf(chart, report.id), report)} onOpen={() => openPosition(report.id)} />
        ))}
      </ChartSection>

      <ChartSection title="Manual">
        {position.manual && channel ? (
          <Manual key={position.manual.assetId} client={client} org={org} spaceId={channel.spaceId} manual={position.manual} />
        ) : (
          <Text style={{ ...type.caption, lineHeight: 18, color: colors.tertiaryLabel }}>No manual. A manual is a file in the position’s channel that says what this job owns and how to do it.</Text>
        )}
      </ChartSection>

      <ChartSection title={working.length > 0 ? `Working on · ${working.length}` : 'Working on'}>
        {tasksError ? <Text accessibilityRole="alert" style={{ ...type.caption, color: colors.tertiaryLabel }}>{tasksError}</Text> : null}
        {!tasksError && working.length === 0 ? (
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{position.holder ? 'Nothing right now.' : 'No tasks are waiting for whoever holds this next.'}</Text>
        ) : null}
        {working.map((task) => (
          <Pressable
            key={task.id}
            onPress={() => {
              if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
              openTask(task);
            }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, opacity: pressed ? 0.6 : 1 })}
          >
            <TaskStatusDot status={task.status} />
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, fontWeight: '500', color: colors.label }}>{task.title}</Text>
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{TASK_STATUS_LABEL[task.status]}</Text>
          </Pressable>
        ))}
      </ChartSection>
    </ScrollView>

      {/* Beside the scroll view, not in it: a sheet's touches pass through the tree it is rendered in, and a scroll
          view takes the first tap to put the keyboard away. */}
      <TaskMenuSheet visible={sheet === 'menu'} rows={menuRows} onClose={() => setSheet(null)} />
      <MemberPickSheet
        visible={sheet === 'holder'}
        title={position.holder ? 'Give it to' : 'Fill with'}
        members={candidates}
        listed
        empty="No one else can hold this position."
        value={undefined}
        clearLabel={null}
        onPick={(id) => {
          if (id) void change(fillPosition(position.id, id));
        }}
        onClose={() => setSheet(null)}
      />
      <PositionTitleSheet
        visible={sheet === 'rename'}
        heading="Rename position"
        confirm="Save"
        initial={position.title}
        onSubmit={(title) => applyChart(client, org, renamePosition(position.id, title))}
        onClose={() => setSheet(null)}
      />
      <PositionTitleSheet
        visible={sheet === 'add'}
        heading="Add a report"
        confirm="Add"
        about={`A new, open position that reports to ${position.title}. Give it to a person or a team agent from its own screen.`}
        onSubmit={(title) => applyChart(client, org, addReport(position.id, title))}
        onClose={() => setSheet(null)}
      />
    </>
  );
}

/** One line of the fields block: what it is, what it holds, and a chevron when a tap goes somewhere. */
function Field({ label, first, onPress, children }: { label: string; first?: boolean; onPress?: () => void; children: ReactNode }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={!onPress}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress?.();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed && onPress ? colors.separator : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 12, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8 }}>
        <Text style={{ width: 76, ...type.caption, color: colors.secondaryLabel }}>{label}</Text>
        <View style={{ flex: 1, alignItems: 'flex-start' }}>{children}</View>
        {onPress ? <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} /> : null}
      </View>
    </Pressable>
  );
}

/** The position this one reports to: its title, who holds it, and its team. */
function Above({ position, teamName, members, me }: { position: Position; teamName: string | undefined; members: ReadonlyMap<string, Member>; me: string }) {
  const colors = useColors();
  const holder = position.holder ? members.get(position.holder) : undefined;
  const name = !position.holder ? 'open' : position.holder === me ? 'you' : holder ? memberLabel(holder) : 'Unknown member';
  return (
    <Text style={{ fontSize: 15, lineHeight: 20, color: colors.label }}>
      <Text style={{ fontWeight: '500' }}>{position.title}</Text>
      <Text style={{ color: colors.secondaryLabel }}> · {name}{teamName ? ` · #${teamName}` : ''}</Text>
    </Text>
  );
}

/** The manual, read from the position's channel as any file is: its path, the page as Markdown, and the way to the file. */
function Manual({ client, org, spaceId, manual }: { client: ReturnType<typeof useOrgClient>; org: string; spaceId: string; manual: NonNullable<Position['manual']> }) {
  const colors = useColors();
  const [read, setRead] = useState<{ content?: string; error?: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    client.readAsset(spaceId, manual.assetId).then(
      (asset) => !cancelled && setRead({ content: asset.content }),
      (err: unknown) => !cancelled && setRead({ error: friendlyError(err, "You're offline. The manual will load when you're back online.") }),
    );
    return () => {
      cancelled = true;
    };
  }, [client, spaceId, manual.assetId]);
  const markdown = /\.(md|markdown)$/i.test(manual.path) || !/\.[a-z0-9]+$/i.test(manual.path);
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Image source="sf:doc.text" style={{ width: 14, height: 14 }} contentFit="contain" tintColor={colors.secondaryLabel} />
        <Text numberOfLines={1} selectable style={{ flex: 1, fontFamily: mono, fontSize: 12, color: colors.secondaryLabel }}>{manual.path}</Text>
      </View>
      {!read ? <SkeletonLines lines={5} /> : null}
      {read?.error ? <Text accessibilityRole="alert" style={{ ...type.caption, color: colors.tertiaryLabel }}>{read.error}</Text> : null}
      {read?.content !== undefined ? (
        read.content.trim() ? (
          <View style={{ paddingHorizontal: 12, paddingTop: 10, borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator, backgroundColor: colors.secondaryBackground }}>
            {markdown ? (
              <ChatMarkdown variant="document">{documentToRenderable(read.content)}</ChatMarkdown>
            ) : (
              <Text selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 19, color: colors.label, paddingBottom: 10 }}>{read.content}</Text>
            )}
          </View>
        ) : (
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>The file is empty.</Text>
        )
      ) : null}
      <Pressable
        hitSlop={8}
        onPress={() => router.push({ pathname: '/spaces/file', params: { org, space: spaceId, assetId: manual.assetId, path: manual.path, title: manual.path.split('/').pop() ?? 'Manual', mime: '' } })}
        style={({ pressed }) => ({ alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 })}
      >
        <Text style={{ fontSize: 13, fontWeight: '500', color: '#0a84ff' }}>Open the file</Text>
      </Pressable>
    </View>
  );
}
