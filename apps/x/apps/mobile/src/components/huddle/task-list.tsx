import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import * as Haptics from 'expo-haptics';

import { Image } from '@/components/sf-image';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// A huddle's task list on the phone (2026-12-12): the desktop's huddle-panel
// during the call and huddle-review after it, as one list. Each task can be
// retitled, switched between PR and issue, given a note, removed, and in the
// review approved or not; a new one is added at the bottom.

export type TaskItem = {
  key: string;
  title: string;
  kind: 'pr' | 'issue';
  detail?: string;
  quote?: string;
  /** In the review: whether it goes to the agent. */
  approved?: boolean;
  /** Picked out after the call rather than agreed in it. */
  suggested?: boolean;
  /** With the manager: who does it. */
  agentName?: string;
};

export function HuddleTaskList({ items, onChange, onRemove, onAdd, onPickAgent, notes }: {
  items: TaskItem[];
  onChange: (key: string, patch: Partial<TaskItem>) => void;
  onRemove: (key: string) => void;
  onAdd: (title: string) => void;
  /** With the manager: hand a task to another agent. */
  onPickAgent?: (key: string) => void;
  /** Notes can be edited: the review. */
  notes?: boolean;
}) {
  const colors = useColors();
  const [draft, setDraft] = useState('');
  const add = () => {
    const title = draft.trim();
    if (!title) return;
    onAdd(title);
    setDraft('');
  };
  return (
    <View style={{ borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.card, paddingHorizontal: 14 }}>
      {items.map((t, i) => (
        <View key={t.key} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 0.5, borderTopColor: colors.separator }}>
          {t.approved !== undefined ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: t.approved }}
              accessibilityLabel={`Approve task ${i + 1}`}
              hitSlop={8}
              onPress={() => {
                void Haptics.selectionAsync();
                onChange(t.key, { approved: !t.approved });
              }}
              style={{ marginTop: 2, width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: t.approved ? 0 : 1.5, borderColor: colors.tertiaryLabel, backgroundColor: t.approved ? colors.accent : 'transparent' }}
            >
              {t.approved ? <Image source="sf:checkmark" style={{ width: 12, height: 12 }} tintColor={colors.onAccent} /> : null}
            </Pressable>
          ) : (
            <Text style={{ ...type.body, width: 20, marginTop: 1, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{i + 1}.</Text>
          )}
          <View style={{ flex: 1, gap: 2, opacity: t.approved === false ? 0.5 : 1 }}>
            <TextInput
              value={t.title}
              onChangeText={(title) => onChange(t.key, { title: title.replace(/\n/g, ' ') })}
              multiline
              submitBehavior="blurAndSubmit"
              returnKeyType="done"
              accessibilityLabel={`Task ${i + 1} title`}
              style={{ ...type.body, padding: 0, color: colors.label }}
            />
            {notes ? (
              <TextInput
                value={t.detail ?? ''}
                onChangeText={(detail) => onChange(t.key, { detail })}
                placeholder="Add a note"
                placeholderTextColor={colors.tertiaryLabel}
                multiline
                accessibilityLabel={`Task ${i + 1} note`}
                style={{ ...type.caption, fontSize: 14, padding: 0, color: colors.secondaryLabel }}
              />
            ) : null}
            {t.quote || t.suggested ? (
              <Text style={{ ...type.caption, color: colors.tertiaryLabel }} numberOfLines={2}>
                {t.quote ? `“${t.quote}”` : ''}{t.quote && t.suggested ? ' · ' : ''}{t.suggested ? 'Suggested, not agreed in the call' : ''}
              </Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 6, marginTop: 6 }}>
              <Pill label={t.kind === 'pr' ? 'PR' : 'Issue'} a11y={`Task ${i + 1} is ${t.kind === 'pr' ? 'a PR' : 'an issue'}; switch`} onPress={() => onChange(t.key, { kind: t.kind === 'pr' ? 'issue' : 'pr' })} />
              {t.agentName && onPickAgent ? <Pill label={`${t.agentName} ▾`} a11y={`Who does task ${i + 1}`} onPress={() => onPickAgent(t.key)} /> : null}
            </View>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove task ${i + 1}`} hitSlop={10} onPress={() => onRemove(t.key)} style={{ marginTop: 3 }}>
            <Image source="sf:xmark" style={{ width: 12, height: 12 }} tintColor={colors.tertiaryLabel} />
          </Pressable>
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, height: 50, borderTopWidth: items.length > 0 ? 0.5 : 0, borderTopColor: colors.separator }}>
        <Image source="sf:plus" style={{ width: 15, height: 15, marginLeft: 4 }} tintColor={colors.tertiaryLabel} />
        <TextInput
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={add}
          submitBehavior="submit"
          returnKeyType="done"
          placeholder="Add a task"
          placeholderTextColor={colors.tertiaryLabel}
          accessibilityLabel="Add a task"
          style={{ ...type.body, flex: 1, padding: 0, color: colors.label }}
        />
      </View>
    </View>
  );
}

function Pill({ label, a11y, onPress }: { label: string; a11y: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      onPress={() => {
        void Haptics.selectionAsync();
        onPress();
      }}
      style={{ paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.secondaryBackground }}
    >
      <Text style={{ ...type.caption, fontWeight: '600', color: colors.secondaryLabel }}>{label}</Text>
    </Pressable>
  );
}
