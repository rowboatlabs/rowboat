import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { isConnectionMember, taskIsLive, type Member, type Space, type Task, type TaskRef, type TaskRefInfo, type TaskStatus } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { ChatMarkdown } from '@/components/markdown';
import { Image } from '@/components/sf-image';
import { SpaceComposer } from '@/components/space-composer';
import { TaskAssignee, TaskDue, TaskHolds, TaskStatusDot, TaskStatusPill, useTakeTask } from '@/components/task-parts';
import { DueField, MemberPickSheet, TaskEditSheet, TaskMenuSheet, TaskOutputSheet, TaskPromptSheet, TaskStatusSheet, type TaskPrompt } from '@/components/task-sheets';
import { useSpacesAccount } from '@/lib/spaces/account';
import { refreshChart, useChart } from '@/lib/spaces/chart';
import { loadRoster, peekRoster, peekValue, saveRoster } from '@/lib/spaces/cache';
import { friendlyError, isNetworkError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { isDeparted, isOthersPersonalAgent, memberLabel, useProfiles } from '@/lib/spaces/profiles';
import { postMessageReliably } from '@/lib/spaces/send';
import {
  TASK_STATUS_LABEL,
  changeTask,
  loadTask,
  maySetReviewer,
  moveTo,
  noteTasks,
  refsCover,
  reopenedStatus,
  taskActions,
  taskRefKey,
  useKnownTask,
  useTaskRefs,
  waitsOnLine,
  type TaskChange,
  type TaskPromptKind,
} from '@/lib/spaces/tasks';
import { useKeyboardVisible } from '@/lib/use-keyboard-visible';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail } from '@/components/skeleton';

// One task (2026-12-01, "pods, org charts and tasks"; harbor spec §7 Tasks;
// the desktop's task-view.tsx): what is wanted, who has it, who checks it,
// what it is part of and waits on, what it produced, and what came of it,
// and a link to the task's one thread. Any member changes any field, as
// Harbor allows; the buttons are the moves Harbor has rules for, each shown
// only to a member it will accept from, and each that needs words opens a
// sheet. When Harbor refuses anyway (two members acting at once), what it
// said is shown as it came back.
//
// The thread is a link to the thread screen, not a copy under the task
// (2026-12-17, Arjun: "it seems to replicate the thread in the task … make it
// point to the thread"; the desktop's task view did the same). A task's thread
// is often the conversation it came out of, so drawing it here repeated that
// conversation inside the task. The task's status notes are posted there. A
// task with no thread yet shows the message box, and the first message,
// addressed to the task, starts the thread with the task's card.

const OFFLINE = "You're offline. Try again when you're back online.";
const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export default function SpaceTaskScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; task: string; me: string; title?: string; kind?: string }>();
  const { org, space, me } = params;
  const taskId = params.task;
  const client = useOrgClient(org);
  // Android's header is solid (spaces/_layout.tsx), so content already starts below it.
  const headerHeight = useHeaderHeight() * (process.env.EXPO_OS === 'android' ? 0 : 1);

  const task = useKnownTask(org, space, taskId);
  const refs = useTaskRefs(org);
  const [children, setChildren] = useState<TaskRefInfo[]>([]);
  const [missing, setMissing] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [prompt, setPrompt] = useState<TaskPrompt | null>(null);
  const [sheet, setSheet] = useState<'status' | 'menu' | 'edit' | 'output' | 'assignee' | 'reviewer' | null>(null);
  const [sending, setSending] = useState(false);

  const [roster, setRoster] = useState<Member[] | null>(() => peekRoster(org, space) ?? null);
  const members = useMemo(() => new Map((roster ?? []).map((m) => [m.id, m])), [roster]);
  // Whoever asked for a task may since have left the space: names reach the whole org, as in the stream.
  const profiles = useProfiles(client, org, members);
  const self = members.get(me);
  // The roster is held as Member; listMembers' rows carry the space role.
  const isAdmin = !!self && 'role' in self && self.role === 'admin';
  // Reading follows reading the space; changing a task takes membership.
  const writable = roster === null || members.has(me);
  const { take, taking } = useTakeTask(client, org, profiles);

  // The position this task follows (2026-12-01, pods): looked up on the org chart, read once if nothing has read it yet.
  const { chart, loaded: chartLoaded } = useChart(org);
  const follows = task?.position;
  useEffect(() => {
    if (follows && !chartLoaded) void refreshChart(client, org).catch(() => {});
  }, [follows, chartLoaded, client, org]);
  const heldAs = follows ? chart.positions.find((p) => p.id === follows)?.title : undefined;

  // The space's name for the header: the one whoever opened the task knew, or Home's list. A DM is left unnamed.
  const cachedSpace = peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space);
  const direct = params.kind === 'direct' || cachedSpace?.kind === 'direct';
  const spaceName = direct ? undefined : params.title ?? cachedSpace?.name;

  // --- reading -----------------------------------------------------------------
  const load = useCallback(() => {
    loadTask(client, org, space, taskId).then(
      (read) => {
        setChildren(read.children);
        setMissing(null);
      },
      (err: unknown) => setMissing(err instanceof Error ? err.message : String(err)),
    );
  }, [client, org, space, taskId]);
  // On open, and coming back from a task this one names.
  useFocusEffect(load);

  useEffect(() => {
    let cancelled = false;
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
  }, [client, org, space]);

  // Live: the task follows every change to it. The tasks that are part of this one are known only from its
  // own read, so that is asked again when one of them changes, or when a task newly names this one.
  const parts = useRef(children);
  useEffect(() => {
    parts.current = children;
  }, [children]);
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    let subscribedOnce = false;
    const off = live.subscribe(space, (frame) => {
      if (frame.kind === 'subscribed') {
        // A socket that came back missed whatever changed meanwhile.
        if (subscribedOnce) load();
        subscribedOnce = true;
        return;
      }
      if (frame.kind !== 'event' || frame.event.type !== 'task') return;
      const changed = frame.event.task;
      noteTasks(org, [changed]);
      if (changed.parent?.taskId === taskId || parts.current.some((c) => c.taskId === changed.id)) load();
    });
    return () => {
      off();
      live.close();
    };
  }, [org, space, taskId, account, load]);

  // --- changing ------------------------------------------------------------------
  /** One change written at once, with Harbor's refusal shown above the fields when it has one. */
  const write = async (change: TaskChange): Promise<boolean> => {
    if (!task) return false;
    setSaving(true);
    setRefused(null);
    try {
      await changeTask(client, org, task, change);
      return true;
    } catch (err) {
      setRefused(friendlyError(err, OFFLINE));
      return false;
    } finally {
      setSaving(false);
    }
  };
  /** The same change from a sheet, which shows the refusal itself and stays open. */
  const save = async (change: TaskChange): Promise<void> => {
    if (task) await changeTask(client, org, task, change);
  };
  const ask = (kind: TaskPromptKind) => {
    if (!task) return;
    setRefused(null);
    setPrompt({ kind, task });
  };
  const pickStatus = (status: TaskStatus) => {
    if (!task) return;
    const move = moveTo(task, status, me);
    if (!move) return;
    if ('prompt' in move) ask(move.prompt);
    else void write(move.change);
  };

  const openRef = (ref: TaskRef) => router.push({ pathname: '/spaces/task', params: { org, space: ref.spaceId, task: ref.taskId, me, ...(ref.spaceId === space && params.title ? { title: params.title } : {}), ...(ref.spaceId === space && params.kind ? { kind: params.kind } : {}) } });

  /** The first message about a task with no thread: addressed to the task, so Harbor starts its thread with the card. */
  const postFirst = async (body: string): Promise<boolean> => {
    if (!task || sending) return false;
    setSending(true);
    try {
      const { message } = await postMessageReliably(client, space, { body, taskId: task.id }, me);
      // The `task` event brings the thread too; this draws it without waiting.
      if (message.threadRoot) noteTasks(org, [{ ...task, threadRoot: message.threadRoot }]);
      return true;
    } catch (err) {
      // The composer brings the text back as "Not sent"; anything but offline is Harbor's words.
      if (!isNetworkError(err)) setRefused(friendlyError(err));
      return false;
    } finally {
      setSending(false);
    }
  };

  const headerTitle = () => (
    <View style={{ alignItems: 'center', maxWidth: 220 }}>
      <Text numberOfLines={1} style={{ fontSize: 17, fontWeight: '600', color: colors.label }}>Task</Text>
      {spaceName ? <Text numberOfLines={1} style={{ fontSize: 12, color: colors.tertiaryLabel }}>#{spaceName}</Text> : null}
    </View>
  );

  if (!task) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: colors.background }}>
        <Stack.Screen options={{ headerTitle }} />
        {missing ? (
          <Text accessibilityRole="alert" style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>
            {missing === 'no such task' ? 'This task is not here, or you cannot read it.' : friendlyError(missing, "You're offline. This task will load when you're back online.")}
          </Text>
        ) : (
          <SkeletonDetail style={{ alignSelf: 'stretch', flex: 1 }} />
        )}
      </View>
    );
  }

  const can = taskActions(task, me);
  const menuRows = [
    { key: 'edit', icon: 'sf:pencil', label: 'Edit title and description', run: () => setSheet('edit') },
    { key: 'output', icon: 'sf:link', label: 'Add a link', run: () => setSheet('output') },
    // A task is cancelled, never deleted.
    ...(can.cancel ? [{ key: 'cancel', icon: 'sf:xmark.circle', label: 'Cancel task…', destructive: true, run: () => ask('cancel') }] : []),
  ];

  const details = (
    <TaskDetails
      task={task}
      refs={refs}
      parts={children}
      members={profiles}
      me={me}
      writable={writable}
      mayReview={maySetReviewer(task, me, isAdmin)}
      heldAs={heldAs}
      saving={saving}
      taking={taking === task.id}
      refused={refused}
      onDismissRefusal={() => setRefused(null)}
      onTake={() => take(task)}
      onAsk={ask}
      onReopen={() => void write({ status: reopenedStatus(task) })}
      onStatus={() => setSheet('status')}
      onPick={(which) => setSheet(which)}
      onDue={(due) => void write({ due })}
      onEdit={() => setSheet('edit')}
      onAddOutput={() => setSheet('output')}
      onRemoveOutput={(at) => void write({ outputs: task.outputs.filter((_, i) => i !== at) })}
      onOpenRef={openRef}
    />
  );

  const sheets = (
    <>
      <TaskPromptSheet prompt={prompt} client={client} org={org} members={roster ?? []} me={me} onClose={() => setPrompt(null)} />
      <TaskStatusSheet visible={sheet === 'status'} status={task.status} onPick={pickStatus} onClose={() => setSheet(null)} />
      <TaskMenuSheet visible={sheet === 'menu'} rows={menuRows} onClose={() => setSheet(null)} />
      <TaskEditSheet visible={sheet === 'edit'} task={task} onSave={save} onClose={() => setSheet(null)} />
      <TaskOutputSheet visible={sheet === 'output'} onAdd={(output) => save({ outputs: [...task.outputs, output] })} onClose={() => setSheet(null)} />
      <MemberPickSheet visible={sheet === 'assignee'} title="Assignee" members={roster ?? []} value={task.assignee} clearLabel="Unassigned" onPick={(id) => void write({ assignee: id ?? null })} onClose={() => setSheet(null)} />
      <MemberPickSheet visible={sheet === 'reviewer'} title="Reviewer" members={roster ?? []} value={task.reviewer} clearLabel="No reviewer" onPick={(id) => void write({ reviewer: id ?? null })} onClose={() => setSheet(null)} />
    </>
  );

  const threadRoot = task.threadRoot;
  const openThread = (root: string) => router.push({ pathname: '/spaces/thread', params: { org, space, root, me, ...(spaceName ? { title: spaceName } : {}) } });

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding" keyboardVerticalOffset={0}>
      <Stack.Screen
        options={{
          headerTitle,
          headerRight: () =>
            writable ? (
              <Pressable hitSlop={10} accessibilityLabel="Task options" onPress={() => setSheet('menu')}>
                <Image source="sf:ellipsis.circle" style={{ width: 21, height: 21 }} contentFit="contain" tintColor={colors.label} />
              </Pressable>
            ) : null,
        }}
      />
      <ScrollView
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical
        contentContainerStyle={{ paddingVertical: 12 }}
        scrollIndicatorInsets={{ top: headerHeight }}
      >
        {details}
        {threadRoot ? (
          <ThreadLink onOpen={() => openThread(threadRoot)} />
        ) : (
          <Text style={{ ...type.caption, lineHeight: 18, color: colors.tertiaryLabel, paddingHorizontal: 16, paddingTop: 12 }}>
            {writable ? 'No thread yet. The first message about this task starts it, with the task’s card.' : 'No thread yet.'}
          </Text>
        )}
      </ScrollView>
      {writable && !threadRoot ? (
        <View style={{ paddingTop: 8, paddingBottom: keyboardVisible ? 16 : insets.bottom + 10 }}>
          <SpaceComposer
            placeholder="Write about this task…"
            members={(roster ?? []).filter((m) => !isDeparted(m) && !isOthersPersonalAgent(m, me) && !isConnectionMember(m))}
            me={me}
            sending={sending}
            onSend={postFirst}
            draftKey={`${org}:${space}:task:${task.id}`}
          />
        </View>
      ) : null}
      {sheets}
    </KeyboardAvoidingView>
  );
}

/** A move's button: filled for the one a member most likely came to make, outlined for the rest. */
function ActionButton({ label, primary, disabled, onPress }: { label: string; primary?: boolean; disabled?: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={disabled}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        height: 34, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 17,
        borderWidth: 1, borderColor: primary ? colors.label : colors.separator,
        backgroundColor: primary ? colors.label : 'transparent', opacity: disabled || pressed ? 0.5 : 1,
      })}
    >
      <Text style={{ fontSize: 14, fontWeight: '600', color: primary ? colors.background : colors.label }}>{label}</Text>
    </Pressable>
  );
}

/** The task's thread, as a row that opens the thread screen (2026-12-17): replies and the task's status notes are there. */
function ThreadLink({ onOpen }: { onOpen: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Open thread"
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onOpen();
      }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 16, marginTop: 16, paddingHorizontal: 12, paddingVertical: 12,
        borderRadius: 12, borderWidth: 0.5, borderColor: colors.separator, backgroundColor: pressed ? colors.separator : 'transparent',
      })}
    >
      <Image source="sf:bubble.left.and.bubble.right" style={{ width: 20, height: 20 }} contentFit="contain" tintColor={colors.secondaryLabel} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Open thread</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel }}>The conversation about this task and its updates</Text>
      </View>
      <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} />
    </Pressable>
  );
}

function SectionTitle({ title, action }: { title: string; action?: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 24 }}>
      <Text style={{ flex: 1, ...type.section, fontSize: 12, fontWeight: '600', color: colors.secondaryLabel }}>{title}</Text>
      {action}
    </View>
  );
}

/** One line of the fields block: what it is, what it holds, and a chevron when a tap changes it. */
function Field({ label, first, onPress, children }: { label: string; first?: boolean; onPress?: () => void; children: ReactNode }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={!onPress}
      accessibilityLabel={onPress ? `Change ${label.toLowerCase()}` : undefined}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress?.();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed && onPress ? colors.separator : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 12, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 6 }}>
        <Text style={{ width: 76, ...type.caption, color: colors.secondaryLabel }}>{label}</Text>
        <View style={{ flex: 1, alignItems: 'flex-start' }}>{children}</View>
        {onPress ? <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} /> : null}
      </View>
    </Pressable>
  );
}

/** Another task this one names, as this reader may know it: its title and where it stands, or that they cannot see it. */
function RefLine({ info, onOpen }: { info: TaskRefInfo | undefined; onOpen: (ref: TaskRef) => void }) {
  const colors = useColors();
  // Nothing has been read of it yet: say nothing of it, least of all that it cannot be seen.
  if (!info) return <Text style={{ fontSize: 15, lineHeight: 30, color: colors.tertiaryLabel }}>…</Text>;
  // A task in a space the reader cannot read is its two ids and nothing else: there is nothing to open.
  const readable = info.title !== undefined;
  return (
    <Pressable disabled={!readable} hitSlop={4} onPress={() => onOpen(info)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 30, opacity: pressed ? 0.6 : 1 })}>
      {info.status ? <TaskStatusDot status={info.status} /> : null}
      <Text numberOfLines={2} style={{ flexShrink: 1, fontSize: 15, fontWeight: readable ? '500' : '400', color: readable ? colors.label : colors.tertiaryLabel }}>
        {info.title ?? 'A task you can’t see'}
      </Text>
      {info.status ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{TASK_STATUS_LABEL[info.status]}</Text> : null}
    </Pressable>
  );
}

function TaskDetails({ task, refs, parts, members, me, writable, mayReview, heldAs, saving, taking, refused, onDismissRefusal, onTake, onAsk, onReopen, onStatus, onPick, onDue, onEdit, onAddOutput, onRemoveOutput, onOpenRef }: {
  task: Task;
  refs: readonly TaskRefInfo[];
  /** The tasks that are part of this one. */
  parts: readonly TaskRefInfo[];
  members: ReadonlyMap<string, Member>;
  me: string;
  /** A member of the space: everyone else reads. */
  writable: boolean;
  mayReview: boolean;
  /** The title of the position the task follows, when it follows one this reader can see. */
  heldAs?: string;
  saving: boolean;
  taking: boolean;
  /** Harbor's words for a change it refused. */
  refused: string | null;
  onDismissRefusal: () => void;
  onTake: () => void;
  onAsk: (kind: TaskPromptKind) => void;
  onReopen: () => void;
  onStatus: () => void;
  onPick: (which: 'assignee' | 'reviewer') => void;
  onDue: (due: string | null) => void;
  onEdit: () => void;
  onAddOutput: () => void;
  onRemoveOutput: (at: number) => void;
  onOpenRef: (ref: TaskRef) => void;
}) {
  const colors = useColors();
  const live = taskIsLive(task.status);
  const can = taskActions(task, me);
  const byKey = useMemo(() => new Map(refs.map((ref) => [taskRefKey(ref), ref])), [refs]);
  /** What a read said of a task this one names; undefined until this task's own read lands. */
  const known = (ref: TaskRef): TaskRefInfo | undefined => byKey.get(taskRefKey(ref));
  const nameOf = (id: string) => {
    const m = members.get(id);
    return m ? memberLabel(m) : 'Unknown member';
  };
  const reviewer = task.reviewer ? members.get(task.reviewer) : undefined;
  const link = { fontSize: 14, fontWeight: '500', color: colors.secondaryLabel } as const;
  // What still holds it: a task it waits on that is not finished, or the reason it is blocked.
  const holds = (live && refsCover(task, refs) && waitsOnLine(task, refs) !== null) || (task.status === 'blocked' && !!task.blocked);

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 16, gap: 14 }}>
      <Text selectable style={{ fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3, color: live ? colors.label : colors.tertiaryLabel, textDecorationLine: task.status === 'cancelled' ? 'line-through' : 'none' }}>
        {task.title}
      </Text>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <TaskStatusPill status={task.status} {...(writable ? { onPress: onStatus } : {})} />
        <TaskDue task={task} />
        {saving ? <ActivityIndicator size="small" /> : null}
      </View>

      {/* The moves Harbor has rules for, each shown only to a member it will accept from. Cancel is in the ⋯ menu. */}
      {writable ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {can.take ? <ActionButton primary label="Take" disabled={taking} onPress={onTake} /> : null}
          {can.approve ? <ActionButton primary label="Approve" onPress={() => onAsk('done')} /> : null}
          {can.sendBack ? <ActionButton label="Send back" onPress={() => onAsk('send_back')} /> : null}
          {can.sendForReview ? <ActionButton label="Send for review" onPress={() => onAsk('review')} /> : null}
          {can.markDone ? <ActionButton label="Mark done" onPress={() => onAsk('done')} /> : null}
          {can.handOn ? <ActionButton label="Hand on" onPress={() => onAsk('hand_on')} /> : null}
          {can.block ? <ActionButton label="Mark blocked" onPress={() => onAsk('block')} /> : null}
          {can.reopen ? <ActionButton primary label="Reopen" disabled={saving} onPress={onReopen} /> : null}
        </View>
      ) : null}

      {refused ? (
        <View accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderCurve: 'continuous', borderWidth: 1, borderColor: colors.destructive, backgroundColor: colors.secondaryBackground }}>
          <Text selectable style={{ flex: 1, ...type.caption, lineHeight: 18, color: colors.destructive }}>{refused}</Text>
          <Pressable hitSlop={10} accessibilityLabel="Dismiss" onPress={onDismissRefusal}>
            <Image source="sf:xmark" style={{ width: 11, height: 11, marginTop: 3 }} tintColor={colors.destructive} />
          </Pressable>
        </View>
      ) : null}

      {holds ? (
        <View style={{ paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
          <TaskHolds task={task} refs={refs} />
        </View>
      ) : null}

      <View style={{ borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.secondaryBackground }}>
        <Field label="Assignee" first {...(writable ? { onPress: () => onPick('assignee') } : {})}>
          <TaskAssignee memberId={task.assignee} members={members} size={22} />
          {/* The position the task follows (2026-12-01, pods): it goes to whoever holds that position next. */}
          {heldAs ? (
            <View
              accessibilityLabel={task.assignee ? `Follows the position ${heldAs}: when its holder changes, the task goes to the new holder.` : `Waits for whoever holds ${heldAs} next.`}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 }}
            >
              <Image source="sf:briefcase" style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
              <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: colors.tertiaryLabel }}>{task.assignee ? heldAs : `Waits for the next ${heldAs}`}</Text>
            </View>
          ) : null}
        </Field>
        <Field label="Reviewer" {...(writable && mayReview ? { onPress: () => onPick('reviewer') } : {})}>
          {task.reviewer ? <TaskAssignee memberId={task.reviewer} members={members} size={22} /> : <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>No reviewer</Text>}
          {writable && !mayReview ? (
            <Text style={{ fontSize: 12, lineHeight: 16, color: colors.tertiaryLabel, marginTop: 3 }}>Changed by {reviewer ? memberLabel(reviewer) : 'the reviewer'}, the member who opened the task, or an admin.</Text>
          ) : null}
        </Field>
        <Field label="Due">
          <DueField value={task.due} onChange={onDue} disabled={!writable} />
        </Field>
        {task.parent ? (
          <Field label="Part of">
            <RefLine info={known(task.parent)} onOpen={onOpenRef} />
          </Field>
        ) : null}
        {task.waitsOn.length > 0 ? (
          <Field label="Waits on">
            {task.waitsOn.map((ref) => (
              <RefLine key={taskRefKey(ref)} info={known(ref)} onOpen={onOpenRef} />
            ))}
          </Field>
        ) : null}
      </View>

      <View style={{ gap: 4 }}>
        <SectionTitle
          title="Description"
          action={writable && task.description ? <Pressable hitSlop={10} onPress={onEdit}><Text style={link}>Edit</Text></Pressable> : undefined}
        />
        {task.description ? (
          <ChatMarkdown>{task.description}</ChatMarkdown>
        ) : writable ? (
          <Pressable hitSlop={6} onPress={onEdit}>
            <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>Add a description: what does done look like?</Text>
          </Pressable>
        ) : (
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>No description.</Text>
        )}
      </View>

      {task.result ? (
        <View style={{ gap: 4 }}>
          <SectionTitle title="What came of it" />
          <ChatMarkdown>{task.result}</ChatMarkdown>
        </View>
      ) : null}

      <View style={{ gap: 4 }}>
        <SectionTitle
          title="Outputs"
          action={writable ? <Pressable hitSlop={10} onPress={onAddOutput}><Text style={link}>Add a link</Text></Pressable> : undefined}
        />
        {task.outputs.length === 0 ? (
          <Text style={{ ...type.caption, lineHeight: 18, color: colors.tertiaryLabel }}>Nothing yet. Outputs are links to what the task produced: a pull request, a file, a page.</Text>
        ) : (
          task.outputs.map((output, at) => (
            <Pressable
              key={`${output.url}/${at}`}
              accessibilityRole="link"
              accessibilityHint={writable ? 'Opens the link. Hold to remove it.' : 'Opens the link.'}
              onPress={() => void Linking.openURL(output.url).catch(() => Alert.alert("Couldn't open the link", output.url))}
              onLongPress={
                writable
                  ? () => {
                      if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                      Alert.alert('Remove this link?', output.title, [
                        { text: 'Keep', style: 'cancel' },
                        { text: 'Remove', style: 'destructive', onPress: () => onRemoveOutput(at) },
                      ]);
                    }
                  : undefined
              }
              delayLongPress={300}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 34, opacity: pressed ? 0.6 : 1 })}
            >
              <Image source="sf:link" style={{ width: 14, height: 14 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
              <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, fontWeight: '500', color: '#0a84ff' }}>{output.title}</Text>
            </Pressable>
          ))
        )}
      </View>

      {parts.length > 0 ? (
        <View style={{ gap: 4 }}>
          <SectionTitle title="Tasks that are part of this" />
          {parts.map((part) => (
            <RefLine key={taskRefKey(part)} info={part} onOpen={onOpenRef} />
          ))}
        </View>
      ) : null}

      <Text style={{ fontSize: 12, lineHeight: 17, color: colors.tertiaryLabel }}>
        Asked by {nameOf(task.createdBy.memberId)} on {day(task.createdAt)}
        {task.updatedBy && task.updatedAt ? ` · last changed by ${nameOf(task.updatedBy.memberId)} on ${day(task.updatedAt)}` : ''}
      </Text>
    </View>
  );
}
