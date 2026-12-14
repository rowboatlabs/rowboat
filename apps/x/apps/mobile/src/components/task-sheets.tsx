import { DateTimePicker } from '@expo/ui/community/datetime-picker';
import * as Haptics from 'expo-haptics';
import { useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { Member, Task, TaskStatus } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { BottomSheet } from '@/components/bottom-sheet';
import { Image } from '@/components/sf-image';
import { TaskStatusDot } from '@/components/task-parts';
import { useKeyboardHeight } from '@/components/thread-options';
import type { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { memberLabel } from '@/lib/spaces/profiles';
import {
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  changeTask,
  dateOf,
  dueAsDate,
  outputOf,
  promptChange,
  utcDateOf,
  promptPicksMember,
  promptReady,
  taskCandidates,
  taskPromptCopy,
  type TaskChange,
  type TaskPromptKind,
} from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The sheets a task is changed through on the phone (2026-12-01, "pods, org
// charts and tasks"; harbor spec §7 Tasks; the desktop's task-actions.tsx
// and task-pickers.tsx): picking a member, the changes that need words, the
// status menu, the title and description, a link to add, and the due date.
// Harbor decides every change. When it refuses one made from a sheet, the
// sheet stays open and shows what Harbor said.

const OFFLINE = "You're offline. Try again when you're back online.";
export const SHEET = { marginHorizontal: 12, marginBottom: 40, padding: 10, borderRadius: 20, borderCurve: 'continuous' } as const;

/** A sheet's heading row: a way back, what the sheet is, and its one action. */
export function SheetBar({ title, left, onLeft, right, onRight, rightDisabled, busy, destructive }: {
  title: string;
  left: string;
  onLeft: () => void;
  right?: string;
  onRight?: () => void;
  rightDisabled?: boolean;
  busy?: boolean;
  destructive?: boolean;
}) {
  const colors = useColors();
  const off = rightDisabled || busy;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 30 }}>
      <Pressable onPress={onLeft} disabled={busy} hitSlop={10} style={{ minWidth: 64 }}>
        <Text style={{ ...type.body, color: colors.secondaryLabel }}>{left}</Text>
      </Pressable>
      <Text numberOfLines={1} style={{ flex: 1, textAlign: 'center', ...type.bodyStrong, color: colors.label }}>{title}</Text>
      <View style={{ minWidth: 64, alignItems: 'flex-end' }}>
        {busy ? (
          <ActivityIndicator size="small" />
        ) : right && onRight ? (
          <Pressable
            onPress={() => {
              if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
              onRight();
            }}
            disabled={off}
            hitSlop={10}
          >
            <Text style={{ ...type.bodyStrong, color: destructive ? colors.destructive : colors.label, opacity: off ? 0.4 : 1 }}>{right}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function SheetRow({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={disabled}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 12,
        borderRadius: 12, borderCurve: 'continuous', backgroundColor: pressed ? colors.secondaryBackground : 'transparent', opacity: disabled ? 0.5 : 1,
      })}
    >
      {children}
    </Pressable>
  );
}

/** A member's row in a list: face, name, and the word that says an agent is one. */
export function MemberLine({ member, trailing }: { member: Member; trailing?: ReactNode }) {
  const colors = useColors();
  return (
    <>
      <Avatar id={member.id} name={member.displayName} size={28} url={member.avatarUrl} agent={isAgentFace(member)} />
      <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{memberLabel(member)}</Text>
      {member.kind === 'agent' ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Agent</Text> : null}
      {trailing}
    </>
  );
}

/** The members a task can name, one to pick. People and agents are one list: a task is asked of either. */
function MemberList({ members, value, clearLabel, exclude, listed = false, empty = 'No one else is in this space.', onPick }: {
  members: readonly Member[];
  value: string | undefined;
  /** The row that clears the choice; null leaves it out, for a pick that must name someone. */
  clearLabel: string | null;
  exclude?: string;
  /** `members` is already the list to offer, in order (the org chart's holders): nobody is left out of it. */
  listed?: boolean;
  /** What the list says when there is no one to offer. */
  empty?: string;
  onPick: (memberId: string | undefined) => void;
}) {
  const colors = useColors();
  const candidates = listed ? members : taskCandidates(members, exclude);
  const check = <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor={colors.label} />;
  return (
    <ScrollView style={{ flexGrow: 0 }} keyboardShouldPersistTaps="handled">
      {clearLabel !== null ? (
        <SheetRow onPress={() => onPick(undefined)}>
          <View style={{ width: 28, alignItems: 'center' }}>
            <Image source="sf:person" style={{ width: 17, height: 17 }} tintColor={colors.tertiaryLabel} />
          </View>
          <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>{clearLabel}</Text>
          {value === undefined ? check : null}
        </SheetRow>
      ) : null}
      {candidates.map((m) => (
        <SheetRow key={m.id} onPress={() => onPick(m.id)}>
          <MemberLine member={m} trailing={m.id === value ? check : null} />
        </SheetRow>
      ))}
      {candidates.length === 0 ? <Text style={{ ...type.caption, color: colors.secondaryLabel, padding: 12 }}>{empty}</Text> : null}
    </ScrollView>
  );
}

/** Pick the one member a field names (a task's assignee or reviewer), or no one. */
export function MemberPickSheet({ visible, title, members, value, clearLabel, listed, empty, onPick, onClose }: {
  visible: boolean;
  title: string;
  members: readonly Member[];
  value: string | undefined;
  clearLabel: string | null;
  /** As on the list: `members` is the list to offer as it is, and what to say when it is empty. */
  listed?: boolean;
  empty?: string;
  onPick: (memberId: string | undefined) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  return (
    <BottomSheet visible={visible} onClose={onClose} maxHeight={0.7} style={{ ...SHEET, gap: 6, backgroundColor: colors.background }}>
      <View style={{ padding: 6 }}>
        <SheetBar title={title} left="Cancel" onLeft={onClose} />
      </View>
      <MemberList
        members={members}
        value={value}
        clearLabel={clearLabel}
        {...(listed ? { listed } : {})}
        {...(empty ? { empty } : {})}
        onPick={(id) => {
          onClose();
          if (id !== value) onPick(id);
        }}
      />
    </BottomSheet>
  );
}

export interface TaskPrompt {
  kind: TaskPromptKind;
  task: Task;
}

/**
 * One change to a task that needs words: handing it on, blocking it, sending
 * it for review, finishing it, sending it back, cancelling it. The sheet
 * asks for the words (and the member, when the change names one), and
 * closes once Harbor has taken the change.
 */
export function TaskPromptSheet({ prompt, client, org, members, me, onClose }: {
  /** null = closed. */
  prompt: TaskPrompt | null;
  client: SpacesClient;
  org: string;
  members: readonly Member[];
  me: string;
  onClose: () => void;
}) {
  return (
    <BottomSheet visible={prompt !== null} onClose={onClose} maxHeight={0.86} style={{ ...SHEET, backgroundColor: useColors().background }}>
      {/* Keyed, so each prompt starts with empty words. */}
      {prompt ? <PromptForm key={`${prompt.kind}/${prompt.task.id}`} prompt={prompt} client={client} org={org} members={members} me={me} onClose={onClose} /> : null}
    </BottomSheet>
  );
}

function PromptForm({ prompt, client, org, members, me, onClose }: {
  prompt: TaskPrompt;
  client: SpacesClient;
  org: string;
  members: readonly Member[];
  me: string;
  onClose: () => void;
}) {
  const colors = useColors();
  const { kind, task } = prompt;
  const copy = taskPromptCopy(kind, task, me);
  const picksMember = promptPicksMember(kind, task);
  const [words, setWords] = useState('');
  const [member, setMember] = useState<string | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyboard = useKeyboardHeight();
  const ready = promptReady(kind, task, me, { words, member }) && !busy;
  const chosen = member ? members.find((m) => m.id === member) : undefined;
  const who = kind === 'hand_on' ? 'Hand on to' : 'Reviewer';

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await changeTask(client, org, task, promptChange(kind, task, { words, member }));
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
    } catch (err) {
      // Harbor's own words: "this task has a reviewer: only they can mark it done".
      setError(friendlyError(err, OFFLINE));
      setBusy(false);
    }
  };

  if (picking) {
    return (
      <View style={{ gap: 6 }}>
        <View style={{ padding: 6 }}>
          <SheetBar title={who} left="Back" onLeft={() => setPicking(false)} />
        </View>
        <MemberList
          members={members}
          value={member}
          clearLabel={null}
          exclude={kind === 'hand_on' ? task.assignee : undefined}
          onPick={(id) => {
            setMember(id);
            setError(null);
            setPicking(false);
          }}
        />
      </View>
    );
  }

  return (
    // The sheet is a modal, outside the screen's keyboard handling; it already sits 40pt above the foot.
    <View style={{ gap: 12, padding: 6, marginBottom: Math.max(0, keyboard - 30) }}>
      {/* The move's name is its button ("Send for review"), too long to share a line with a title: the title leads the sheet's body instead. */}
      <SheetBar
        title=""
        left={kind === 'cancel' ? 'Keep task' : 'Cancel'}
        onLeft={onClose}
        right={copy.confirm}
        onRight={() => void submit()}
        rightDisabled={!ready}
        busy={busy}
        destructive={kind === 'cancel'}
      />
      <View style={{ gap: 4 }}>
        <Text accessibilityRole="header" style={{ ...type.title, color: colors.label }}>{copy.title}</Text>
        <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>{copy.about}</Text>
      </View>
      <Text numberOfLines={1} style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.secondaryBackground, fontSize: 14, fontWeight: '600', color: colors.label }}>
        {task.title}
      </Text>
      {picksMember ? (
        <View style={{ gap: 6 }}>
          <Text style={{ ...type.caption, fontWeight: '500', color: colors.secondaryLabel }}>{who}</Text>
          <Pressable
            accessibilityLabel={who}
            onPress={() => setPicking(true)}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, paddingHorizontal: 12,
              borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground, opacity: pressed ? 0.6 : 1,
            })}
          >
            {chosen ? <MemberLine member={chosen} /> : <Text style={{ flex: 1, ...type.body, color: colors.tertiaryLabel }}>Pick a member</Text>}
            <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} />
          </Pressable>
        </View>
      ) : null}
      <View style={{ gap: 6 }}>
        <Text style={{ ...type.caption, fontWeight: '500', color: colors.secondaryLabel }}>{copy.field}</Text>
        <TextInput
          autoFocus={!picksMember}
          multiline
          value={words}
          onChangeText={(text) => {
            setWords(text);
            setError(null);
          }}
          placeholder={copy.placeholder}
          placeholderTextColor={colors.tertiaryLabel}
          maxLength={copy.maxLength}
          textAlignVertical="top"
          style={{ minHeight: 84, maxHeight: 160, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground, ...type.body, color: colors.label }}
        />
      </View>
      {error ? <Text accessibilityRole="alert" selectable style={{ ...type.caption, lineHeight: 18, color: colors.destructive }}>{error}</Text> : null}
    </View>
  );
}

/** The status menu: every status, the task's own ticked. Whoever opened it decides what a pick does. */
export function TaskStatusSheet({ visible, status, onPick, onClose }: {
  visible: boolean;
  status: TaskStatus;
  onPick: (status: TaskStatus) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  return (
    <BottomSheet visible={visible} onClose={onClose} style={{ ...SHEET, gap: 4, backgroundColor: colors.background }}>
      <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 12, paddingTop: 6, paddingBottom: 4 }}>Status</Text>
      {TASK_STATUSES.map((s) => (
        <SheetRow
          key={s}
          onPress={() => {
            onClose();
            // After the sheet's exit (2026-10-20): presenting a sheet over a dismissing modal can crash on iOS.
            if (s !== status) setTimeout(() => onPick(s), 350);
          }}
        >
          <View style={{ width: 20, alignItems: 'center' }}>
            <TaskStatusDot status={s} />
          </View>
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>{TASK_STATUS_LABEL[s]}</Text>
          {s === status ? <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor={colors.label} /> : null}
        </SheetRow>
      ))}
    </BottomSheet>
  );
}

/** A task's ⋯ menu: what is not a move between statuses. */
export function TaskMenuSheet({ visible, rows, onClose }: {
  visible: boolean;
  rows: { key: string; icon: string; label: string; destructive?: boolean; run: () => void }[];
  onClose: () => void;
}) {
  const colors = useColors();
  return (
    <BottomSheet visible={visible} onClose={onClose} style={{ ...SHEET, gap: 4, backgroundColor: colors.background }}>
      {rows.map((row) => (
        <SheetRow
          key={row.key}
          onPress={() => {
            onClose();
            setTimeout(row.run, 350);
          }}
        >
          <Image source={row.icon} style={{ width: 20, height: 20 }} contentFit="contain" tintColor={row.destructive ? colors.destructive : colors.secondaryLabel} />
          <Text style={{ flex: 1, ...type.body, color: row.destructive ? colors.destructive : colors.label }}>{row.label}</Text>
        </SheetRow>
      ))}
    </BottomSheet>
  );
}

/** A form in a sheet: its fields, and Harbor's words when it refuses what they hold. */
export function FormSheet({ visible, title, confirm, ready, onSubmit, onClose, children }: {
  visible: boolean;
  title: string;
  confirm: string;
  ready: boolean;
  /** Throws to keep the sheet open with what was typed. */
  onSubmit: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const colors = useColors();
  const keyboard = useKeyboardHeight();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A refusal belongs to the try it answered: the next open starts without it.
  const close = () => {
    setError(null);
    onClose();
  };
  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
      close();
    } catch (err) {
      setError(friendlyError(err, OFFLINE));
    } finally {
      setBusy(false);
    }
  };
  return (
    <BottomSheet visible={visible} onClose={close} maxHeight={0.86} style={{ ...SHEET, backgroundColor: colors.background }}>
      <View style={{ gap: 12, padding: 6, marginBottom: Math.max(0, keyboard - 30) }}>
        <SheetBar title={title} left="Cancel" onLeft={close} right={confirm} onRight={() => void submit()} rightDisabled={!ready} busy={busy} />
        {children}
        {error ? <Text accessibilityRole="alert" selectable style={{ ...type.caption, lineHeight: 18, color: colors.destructive }}>{error}</Text> : null}
      </View>
    </BottomSheet>
  );
}

export function useFieldStyle() {
  const colors = useColors();
  return { paddingHorizontal: 12, paddingVertical: 12, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground, ...type.body, color: colors.label } as const;
}

/** A task's title and what done looks like. Only what changed is sent. */
export function TaskEditSheet({ visible, task, onSave, onClose }: {
  visible: boolean;
  task: Task;
  onSave: (change: TaskChange) => Promise<void>;
  onClose: () => void;
}) {
  const colors = useColors();
  const field = useFieldStyle();
  // What is being typed, or null while a field is the task's own: a field no one touched follows the task.
  const [title, setTitle] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const next = { title: (title ?? task.title).trim(), description: (description ?? task.description ?? '').trim() };
  const change: TaskChange = {
    ...(next.title !== task.title ? { title: next.title } : {}),
    ...(next.description !== (task.description ?? '') ? { description: next.description || null } : {}),
  };
  const close = () => {
    setTitle(null);
    setDescription(null);
    onClose();
  };
  return (
    <FormSheet visible={visible} title="Edit task" confirm="Save" ready={next.title.length > 0} onClose={close} onSubmit={async () => { if (Object.keys(change).length > 0) await onSave(change); }}>
      <TextInput autoFocus accessibilityLabel="Title" value={title ?? task.title} onChangeText={setTitle} placeholder="What needs doing?" placeholderTextColor={colors.tertiaryLabel} maxLength={200} style={{ ...field, fontWeight: '600' }} />
      <TextInput
        multiline
        accessibilityLabel="Description"
        value={description ?? task.description ?? ''}
        onChangeText={setDescription}
        placeholder="What does done look like?"
        placeholderTextColor={colors.tertiaryLabel}
        maxLength={10_000}
        textAlignVertical="top"
        style={{ ...field, minHeight: 110, maxHeight: 200 }}
      />
    </FormSheet>
  );
}

/** A link to what the task produced: a pull request, a file, a page. */
export function TaskOutputSheet({ visible, onAdd, onClose }: {
  visible: boolean;
  onAdd: (output: { title: string; url: string }) => Promise<void>;
  onClose: () => void;
}) {
  const colors = useColors();
  const field = useFieldStyle();
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const close = () => {
    setTitle('');
    setUrl('');
    onClose();
  };
  return (
    <FormSheet
      visible={visible}
      title="Add a link"
      confirm="Add"
      ready={url.trim().length > 0}
      onClose={close}
      onSubmit={async () => {
        const output = outputOf({ title, url });
        if (!output) throw new Error('An output is a link: it starts with http:// or https://');
        await onAdd(output);
      }}
    >
      <TextInput autoFocus accessibilityLabel="Output title" value={title} onChangeText={setTitle} placeholder="Title" placeholderTextColor={colors.tertiaryLabel} maxLength={200} style={field} />
      <TextInput
        accessibilityLabel="Output link"
        value={url}
        onChangeText={setUrl}
        placeholder="https://…"
        placeholderTextColor={colors.tertiaryLabel}
        maxLength={2000}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        style={field}
      />
    </FormSheet>
  );
}

/**
 * A task's due date, as a field: none, or a day. A date and not a moment
 * (Harbor keeps YYYY-MM-DD), read on the phone's own calendar. iOS shows the
 * system's compact picker in place; Android opens its date dialog.
 */
/** The day a picker answered: iOS answers a moment on the phone's own calendar, Android's dialog the day's midnight in UTC. */
const pickedDay = (date: Date): string => (process.env.EXPO_OS === 'android' ? utcDateOf(date) : dateOf(date));

export function DueField({ value, onChange, disabled }: {
  value: string | undefined;
  /** null clears it. */
  onChange: (due: string | null) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  const [dialog, setDialog] = useState(false);
  const ios = process.env.EXPO_OS === 'ios';
  if (!value) {
    return (
      <>
        <Pressable disabled={disabled} hitSlop={8} onPress={() => (ios ? onChange(dateOf()) : setDialog(true))}>
          <Text style={{ ...type.body, color: disabled ? colors.tertiaryLabel : colors.secondaryLabel }}>{disabled ? 'No due date' : 'Add a date'}</Text>
        </Pressable>
        {dialog ? <DateTimePicker mode="date" value={new Date()} onValueChange={(_e, date) => { setDialog(false); onChange(pickedDay(date)); }} onDismiss={() => setDialog(false)} /> : null}
      </>
    );
  }
  const words = dueAsDate(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      {ios && !disabled ? (
        <DateTimePicker mode="date" display="compact" value={dueAsDate(value)} accentColor={colors.label} onValueChange={(_e, date) => onChange(pickedDay(date))} style={{ width: 132 }} />
      ) : (
        <Pressable disabled={disabled} hitSlop={8} onPress={() => setDialog(true)}>
          <Text style={{ ...type.body, color: colors.label }}>{words}</Text>
        </Pressable>
      )}
      {disabled ? null : (
        <Pressable hitSlop={10} accessibilityLabel="Clear the due date" onPress={() => onChange(null)}>
          <Image source="sf:xmark.circle.fill" style={{ width: 18, height: 18 }} tintColor={colors.tertiaryLabel} />
        </Pressable>
      )}
      {dialog ? <DateTimePicker mode="date" value={dueAsDate(value)} onValueChange={(_e, date) => { setDialog(false); onChange(pickedDay(date)); }} onDismiss={() => setDialog(false)} /> : null}
    </View>
  );
}
