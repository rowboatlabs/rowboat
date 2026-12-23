import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Linking, Pressable, Text, View } from 'react-native';
import { taskIsLive, type Member, type Task, type TaskRefInfo, type TaskStatus } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { ChatMarkdown } from '@/components/markdown';
import { Image } from '@/components/sf-image';
import type { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { memberLabel } from '@/lib/spaces/profiles';
import { TASK_STATUS_LABEL, dueLabel, finishedByLine, finishedStamp, finishedWhen, noResultLine, readForCards, refsCover, takeTask, useTask, useTaskRefs, waitsOnLine } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// A task as people read it on the phone (2026-12-01, "pods, org charts and
// tasks"; harbor spec §7 Tasks; the desktop's task-card.tsx): what it is, who
// has it, where it stands, and what it waits on. The same parts are drawn in
// three places, a row on a space's Tasks screen, a row in My tasks, and the
// card on the message Harbor posts when a task is given to someone, so a task
// looks the same wherever it is met. The text Harbor wrote on that message is
// what agents and older clients read instead of the card.

// The stream's own colours (the reply row's link blue, the threads list's
// amber and green). A status is a dot and a word, never the dot alone.
const LINK_BLUE = '#0a84ff';
const AMBER = '#f59e0b';
const GREEN = '#10b981';

/** A status's dot: a ring while open, grey once cancelled. */
export function TaskStatusDot({ status }: { status: TaskStatus }) {
  const colors = useColors();
  const tint = status === 'in_progress' ? LINK_BLUE : status === 'blocked' ? colors.destructive : status === 'in_review' ? AMBER : status === 'done' ? GREEN : colors.tertiaryLabel;
  return (
    <View
      style={{
        width: 8, height: 8, borderRadius: 4,
        ...(status === 'open' ? { borderWidth: 1.5, borderColor: tint } : { backgroundColor: tint }),
      }}
    />
  );
}

/** Where a task stands, as a dot and a word. */
export function TaskStatusPill({ status, onPress }: { status: TaskStatus; onPress?: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      hitSlop={6}
      accessibilityLabel={onPress ? `Status: ${TASK_STATUS_LABEL[status]}. Change status` : TASK_STATUS_LABEL[status]}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', height: 24, paddingHorizontal: 9,
        borderRadius: 12, borderWidth: 1, borderColor: colors.separator, backgroundColor: colors.background, opacity: pressed ? 0.6 : 1,
      })}
    >
      <TaskStatusDot status={status} />
      <Text style={{ fontSize: 12, fontWeight: '500', color: colors.label }}>{TASK_STATUS_LABEL[status]}</Text>
      {onPress ? <Image source="sf:chevron.down" style={{ width: 8, height: 8 }} contentFit="contain" tintColor={colors.tertiaryLabel} /> : null}
    </Pressable>
  );
}

/**
 * Who has the task: their face and name. The avatar is the roster's. It does
 * not say who is an agent, so the word does, as the Add people list says it.
 * No one is "Unassigned".
 */
export function TaskAssignee({ memberId, members, size = 20 }: { memberId: string | undefined; members: ReadonlyMap<string, Member>; size?: number }) {
  const colors = useColors();
  if (!memberId) return <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>Unassigned</Text>;
  const member = members.get(memberId);
  const name = member ? memberLabel(member) : 'Unknown member';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
      <Avatar id={memberId} name={name} size={size} url={member?.avatarUrl} agent={isAgentFace(member)} />
      <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel, flexShrink: 1 }}>{name}</Text>
      {member?.kind === 'agent' ? <Text style={{ fontSize: 11, color: colors.tertiaryLabel }}>Agent</Text> : null}
    </View>
  );
}

/** The lines under a title that say why a task is not moving: what it waits on, and why it is blocked. */
export function TaskHolds({ task, refs }: { task: Task; refs: readonly TaskRefInfo[] }) {
  const colors = useColors();
  // Nothing is said of what it waits on until a read has covered the tasks it names.
  const waits = taskIsLive(task.status) && refsCover(task, refs) ? waitsOnLine(task, refs) : null;
  const blocked = task.status === 'blocked' ? task.blocked : undefined;
  if (!waits && !blocked) return null;
  return (
    <View style={{ gap: 4 }}>
      {waits ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          <Image source="sf:hourglass" style={{ width: 12, height: 12, marginTop: 3 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
          <Text style={{ flex: 1, ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>{waits}</Text>
        </View>
      ) : null}
      {blocked ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
          <Image source="sf:exclamationmark.octagon" style={{ width: 12, height: 12, marginTop: 3 }} contentFit="contain" tintColor={colors.destructive} />
          <Text style={{ flex: 1, ...type.caption, lineHeight: 18, color: colors.label }}>
            <Text style={{ fontWeight: '600' }}>Blocked:</Text> {blocked}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** The due date. Red once it has passed on a task still to be done. */
export function TaskDue({ task }: { task: Pick<Task, 'due' | 'status'> }) {
  const colors = useColors();
  const due = dueLabel(task);
  if (!due) return null;
  const tint = due.overdue ? colors.destructive : colors.tertiaryLabel;
  return (
    <View accessibilityLabel={due.overdue ? `${due.text}, past its due date` : due.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Image source="sf:calendar" style={{ width: 12, height: 12 }} contentFit="contain" tintColor={tint} />
      <Text style={{ ...type.caption, fontWeight: due.overdue ? '600' : '400', color: tint, fontVariant: ['tabular-nums'] }}>{due.text}</Text>
    </View>
  );
}

// The message body's line height (components/markdown.tsx), which an excerpt is cut by.
const EXCERPT_LINE = 24;

/**
 * A task's description, or what came of it, where there is room for a few
 * lines only: the same Markdown the task screen draws, so inline code and
 * links read as they do there, cut off after `lines` (2026-12-01, as the
 * desktop's card: source text showed its backticks).
 */
export function TaskExcerpt({ body, lines = 3 }: { body: string; lines?: number }) {
  return (
    // `scroll`, not `hidden`: both clip, but under `hidden` the height limit reaches the text itself, which then
    // runs its last line off the edge instead of wrapping it. A scroll container measures what is in it unbounded.
    <View style={{ maxHeight: lines * EXCERPT_LINE, overflow: 'scroll' }}>
      <ChatMarkdown>{body}</ChatMarkdown>
    </View>
  );
}

/** The small outlined button on a task no one has. */
function TakeButton({ onPress, busy }: { onPress: () => void; busy: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={busy}
      hitSlop={8}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({ paddingHorizontal: 10, height: 26, justifyContent: 'center', borderRadius: 13, borderWidth: 1, borderColor: colors.separator, opacity: busy || pressed ? 0.5 : 1 })}
    >
      <Text style={{ fontSize: 13, fontWeight: '600', color: colors.label }}>Take</Text>
    </Pressable>
  );
}

/**
 * Take: for a task no one has. Another member getting there first is said,
 * not thrown, since Harbor answers it as an outcome.
 */
export function useTakeTask(client: SpacesClient, org: string, members: ReadonlyMap<string, Member>): { take: (task: Task) => void; taking: string | null } {
  const [taking, setTaking] = useState<string | null>(null);
  // Stable while nothing it reads changes, so a chat's task cards stay memoized (2026-12-20, #1449).
  const take = useCallback((task: Task) => {
    if (taking) return;
    setTaking(task.id);
    takeTask(client, org, task)
      .then((answer) => {
        if (answer.taken) return;
        const has = answer.task.assignee ? members.get(answer.task.assignee) : undefined;
        Alert.alert(`${has ? memberLabel(has) : 'Someone else'} already has this task`);
      })
      .catch((err) => Alert.alert("Couldn't take the task", friendlyError(err, "You're offline. Try again when you're back online.")))
      .finally(() => setTaking(null));
  }, [client, org, members, taking]);
  return { take, taking };
}

/** The space a row across spaces is in (Activity's Tasks, 2026-12-22, #1786): a quiet line over its title, as Activity's own rows say where. */
function TaskWhere({ where }: { where: string }) {
  const colors = useColors();
  return <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{where}</Text>;
}

/** One task as a row: a space's Tasks screen, My tasks, and Activity's Tasks. `lead` is what the row says before its status (My tasks: "To review"). */
export function TaskRow({ task, refs, members, first, onOpen, onTake, taking = false, lead, showStatus = false, where, onStatus }: {
  task: Task;
  refs: readonly TaskRefInfo[];
  members: ReadonlyMap<string, Member>;
  first: boolean;
  onOpen: () => void;
  /** Present when the reader may take it. */
  onTake?: () => void;
  taking?: boolean;
  lead?: ReactNode;
  /** My tasks groups by space, so each row says where it stands; a space's Tasks screen groups by status already. */
  showStatus?: boolean;
  /** The space it is in, where rows from several are listed together. */
  where?: string;
  /** Present when the reader may change its status from the row: the pill opens the status menu (Activity's Tasks, #1786). */
  onStatus?: () => void;
}) {
  const colors = useColors();
  const over = !taskIsLive(task.status);
  return (
    <Pressable
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onOpen();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />}
      <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 6 }}>
        {where ? <TaskWhere where={where} /> : null}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <Text numberOfLines={2} style={{ flex: 1, ...type.body, fontWeight: '500', color: over ? colors.tertiaryLabel : colors.label, textDecorationLine: task.status === 'cancelled' ? 'line-through' : 'none' }}>
            {task.title}
          </Text>
          {/* "To review" already says where the task stands. */}
          {lead ?? (onStatus ? <TaskStatusPill status={task.status} onPress={onStatus} /> : showStatus ? <TaskStatusPill status={task.status} /> : null)}
        </View>
        <TaskHolds task={task} refs={refs} />
        {!showStatus && task.status === 'cancelled' ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Cancelled</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 26 }}>
          <TaskAssignee memberId={task.assignee} members={members} />
          {onTake && !task.assignee && !over ? <TakeButton onPress={onTake} busy={taking} /> : null}
          <View style={{ flex: 1 }} />
          <TaskDue task={task} />
        </View>
      </View>
    </Pressable>
  );
}

/**
 * One finished task in the Done list (2026-12-01, the desktop's Done view):
 * what it was, what came of it, the links it produced, who had it and who
 * brought it to its end, and when. The answer to "what got done here"
 * without opening each task. "When" and "who" are what Harbor recorded as
 * the task reached its end (`finishedAt`, `finishedBy`), so a later edit
 * does not move it or rename who finished it.
 */
export function TaskDoneRow({ task, members, first, onOpen, where }: {
  task: Task;
  members: ReadonlyMap<string, Member>;
  first: boolean;
  onOpen: () => void;
  /** The space it is in, where rows from several are listed together. */
  where?: string;
}) {
  const colors = useColors();
  const cancelled = task.status === 'cancelled';
  const nameOf = (id: string) => {
    const m = members.get(id);
    return m ? memberLabel(m) : 'Unknown member';
  };
  const by = finishedByLine(task, nameOf);
  return (
    <Pressable
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onOpen();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 12 }}>
        <Image
          source={cancelled ? 'sf:xmark.circle' : 'sf:checkmark.circle.fill'}
          accessibilityLabel={cancelled ? 'Cancelled' : 'Done'}
          style={{ width: 17, height: 17, marginTop: 2 }}
          contentFit="contain"
          tintColor={cancelled ? colors.tertiaryLabel : GREEN}
        />
        <View style={{ flex: 1, gap: 6 }}>
          {where ? <TaskWhere where={where} /> : null}
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
            <Text numberOfLines={2} style={{ flex: 1, ...type.body, fontWeight: '500', color: cancelled ? colors.tertiaryLabel : colors.label, textDecorationLine: cancelled ? 'line-through' : 'none' }}>{task.title}</Text>
            <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{finishedWhen(finishedStamp(task))}</Text>
          </View>
          {task.result ? <TaskExcerpt body={task.result} lines={4} /> : <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{noResultLine(task)}</Text>}
          {task.outputs.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
              {task.outputs.map((output, at) => (
                <Pressable
                  key={`${output.url}/${at}`}
                  accessibilityRole="link"
                  hitSlop={6}
                  onPress={() => void Linking.openURL(output.url).catch(() => Alert.alert("Couldn't open the link", output.url))}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%', opacity: pressed ? 0.6 : 1 })}
                >
                  <Image source="sf:link" style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
                  <Text numberOfLines={1} style={{ flexShrink: 1, ...type.caption, fontWeight: '500', color: LINK_BLUE }}>{output.title}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 }}>
            <TaskAssignee memberId={task.assignee} members={members} />
            {by ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel, flexShrink: 1 }}>{by}</Text> : null}
          </View>
        </View>
      </View>
    </Pressable>
  );
}

/**
 * The card on the message Harbor posted for a task. It replaces the body,
 * which is the card's text for agents and older clients. It shows the task
 * as it stands: the store's copy once a `task` event or a read has brought a
 * newer one than the message carries. Tapping it opens the task.
 */
export function TaskCard({ client, org, task: posted, members, onOpen, onTake, taking = false }: {
  client: SpacesClient;
  org: string;
  task: Task;
  members: ReadonlyMap<string, Member>;
  onOpen: (task: Task) => void;
  /** Present when the reader may take it: a member of the space. */
  onTake?: (task: Task) => void;
  taking?: boolean;
}) {
  const colors = useColors();
  const task = useTask(org, posted);
  const refs = useTaskRefs(org);
  const live = taskIsLive(task.status);
  // The message carries the task, not the tasks it names: ask once for the space's, so the card can say what it waits on.
  const uncovered = live && !refsCover(task, refs);
  useEffect(() => {
    if (uncovered) void readForCards(client, org, task.spaceId);
  }, [uncovered, client, org, task.spaceId]);
  const reviewer = task.reviewer ? members.get(task.reviewer) : undefined;
  const words = live ? task.description : task.status === 'done' ? task.result : undefined;
  return (
    <Pressable
      accessibilityLabel={`Task: ${task.title}. ${TASK_STATUS_LABEL[task.status]}. Open task`}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onOpen(task);
      }}
      style={({ pressed }) => ({
        alignSelf: 'stretch', marginTop: 4, marginBottom: 2, paddingHorizontal: 12, paddingVertical: 11, gap: 8,
        borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator,
        backgroundColor: pressed ? colors.separator : colors.secondaryBackground,
      })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '600', lineHeight: 21, color: live ? colors.label : colors.tertiaryLabel, textDecorationLine: task.status === 'cancelled' ? 'line-through' : 'none' }}>
          {task.title}
        </Text>
        <TaskStatusPill status={task.status} />
      </View>
      {words ? <TaskExcerpt body={words} /> : null}
      <TaskHolds task={task} refs={refs} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 6 }}>
        <TaskAssignee memberId={task.assignee} members={members} />
        {onTake && !task.assignee && live ? <TakeButton onPress={() => onTake(task)} busy={taking} /> : null}
        {task.reviewer ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel, flexShrink: 1 }}>Reviewer: {reviewer ? memberLabel(reviewer) : 'Unknown member'}</Text> : null}
        <TaskDue task={task} />
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
        <Image source="sf:checklist" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={LINK_BLUE} />
        <Text style={{ fontSize: 13, fontWeight: '500', color: LINK_BLUE }}>Open task</Text>
      </View>
    </Pressable>
  );
}
