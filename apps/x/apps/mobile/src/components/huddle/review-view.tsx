import { ActionSheetIOS, ActivityIndicator, Pressable, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HuddleExtract, HuddleTask, HuddleTeamMember } from '@x/shared/dist/huddle.js';

import { HuddleTaskList } from '@/components/huddle/task-list';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// A huddle's review on the phone (2026-12-12): the desktop's huddle-review.tsx.
// What came of the call and the tasks, each approved, edited or dropped before
// anything is posted. It opens at once on the call's own list; the summary and
// anything missed join it when the extractor is done.

/** `suggested`: picked out after the call, not agreed during it. */
export type HuddleDraft = HuddleTask & { key: number; approved: boolean; suggested?: boolean };

const thingsToDo = (n: number) => (n === 0 ? 'Nothing to do' : n === 1 ? '1 thing to do' : `${n} things to do`);

export function HuddleReviewView({ agentName, team, minutes, summary, drafts, reading, onRetry, posting, onChange, onPost, onDiscard }: {
  agentName: string;
  team?: readonly HuddleTeamMember[];
  minutes: number;
  summary: HuddleExtract['summary'];
  drafts: HuddleDraft[];
  reading: 'reading' | 'failed' | null;
  onRetry: () => void;
  posting: boolean;
  onChange: (drafts: HuddleDraft[]) => void;
  onPost: (withTasks: boolean) => void;
  onDiscard: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const update = (key: number, patch: Partial<HuddleDraft>) => onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const approved = drafts.filter((d) => d.approved && d.title.trim());
  const offered = drafts.filter((d) => d.suggested && !d.approved);
  const listed = drafts.filter((d) => !offered.includes(d));
  const nameOf = (id?: string) => team?.find((m) => m.id === id)?.name ?? team?.[0]?.name;
  const pickAgent = (key: number) => {
    if (!team || team.length === 0) return;
    ActionSheetIOS.showActionSheetWithOptions({ title: 'Who does it', options: [...team.map((m) => m.name), 'Cancel'], cancelButtonIndex: team.length }, (i) => {
      const member = team[i];
      if (member) update(key, { agentId: member.id });
    });
  };
  const sections: Array<[string, string[]]> = [['Done', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]];

  return (
    <View style={{ flex: 1 }}>
      <KeyboardAwareScrollView bottomOffset={24} contentContainerStyle={{ paddingTop: insets.top + 24, paddingHorizontal: 20, paddingBottom: 24, gap: 22 }} keyboardShouldPersistTaps="handled">
        <View style={{ paddingHorizontal: 4 }}>
          <Text style={{ ...type.caption, fontSize: 14, color: colors.secondaryLabel }}>Huddle with {agentName} · {minutes} {minutes === 1 ? 'minute' : 'minutes'}</Text>
          <Text style={{ marginTop: 4, fontSize: 34, fontWeight: '700', letterSpacing: -0.8, color: colors.label }} accessibilityRole="header">{thingsToDo(approved.length)}</Text>
          {reading === 'reading' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10 }} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" />
              <Text style={{ ...type.body, color: colors.secondaryLabel }}>Writing the summary and looking for anything missed…</Text>
            </View>
          ) : null}
          {reading === 'failed' ? (
            <View style={{ marginTop: 12, gap: 8 }} accessibilityLiveRegion="polite">
              <Text style={{ ...type.body, color: colors.secondaryLabel }}>
                {drafts.length > 0 ? 'Couldn’t write the summary. Your tasks are here, and can be approved without it.' : 'Couldn’t pick out the tasks. Nothing is lost; try again, or add them here.'}
              </Text>
              <Pressable accessibilityRole="button" onPress={onRetry} disabled={posting} style={{ alignSelf: 'flex-start', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, backgroundColor: colors.secondaryBackground }}>
                <Text style={{ ...type.bodyStrong, color: colors.label }}>Try again</Text>
              </Pressable>
            </View>
          ) : null}
          {sections.some(([, lines]) => lines.length > 0) ? (
            <View style={{ marginTop: 16, gap: 10 }}>
              {sections.filter(([, lines]) => lines.length > 0).map(([title, lines]) => (
                <View key={title} style={{ flexDirection: 'row', gap: 12 }}>
                  <Text style={{ ...type.section, width: 92, paddingTop: 2, color: colors.secondaryLabel }}>{title}</Text>
                  <View style={{ flex: 1, gap: 3 }}>
                    {lines.map((l, i) => <Text key={i} style={{ ...type.body, lineHeight: 21, color: colors.label }}>{l}</Text>)}
                  </View>
                </View>
              ))}
            </View>
          ) : null}
        </View>

        <HuddleTaskList
          notes
          items={listed.map((d) => ({
            key: String(d.key), title: d.title, kind: d.kind, detail: d.detail, quote: d.quote, approved: d.approved,
            ...(d.suggested ? { suggested: true } : {}),
            ...(team && team.length > 0 ? { agentName: nameOf(d.agentId) ?? '' } : {}),
          }))}
          onChange={(key, { title, kind, detail, approved }) => update(Number(key), {
            ...(title !== undefined ? { title } : {}), ...(kind ? { kind } : {}), ...(detail !== undefined ? { detail } : {}), ...(approved !== undefined ? { approved } : {}),
          })}
          onRemove={(key) => onChange(drafts.filter((d) => d.key !== Number(key)))}
          onAdd={(title) => {
            const key = drafts.reduce((max, d) => Math.max(max, d.key), -1) + 1;
            const doer = team ? (team.find((m) => m.mine) ?? team[0])?.id : undefined;
            onChange([...drafts, { key, kind: 'pr', title, detail: '', quote: '', asked: true, approved: true, ...(doer ? { agentId: doer } : {}) }]);
          }}
          {...(team && team.length > 0 ? { onPickAgent: (key: string) => pickAgent(Number(key)) } : {})}
        />

        {offered.length > 0 ? (
          <View style={{ paddingHorizontal: 4, gap: 4 }}>
            <Text style={{ ...type.caption, fontSize: 14, color: colors.secondaryLabel }}>You may also want</Text>
            {offered.map((d) => (
              <View key={d.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 40 }}>
                <Text style={{ ...type.body, flex: 1, color: colors.label }} numberOfLines={2}>{d.title}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={`Add: ${d.title}`} hitSlop={8} onPress={() => {
                  void Haptics.selectionAsync();
                  update(d.key, { approved: true });
                }}>
                  <Text style={{ ...type.bodyStrong, color: colors.label }}>Add</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
      </KeyboardAwareScrollView>

      <View style={{ paddingHorizontal: 20, paddingTop: 10, paddingBottom: insets.bottom + 10, gap: 8, borderTopWidth: 0.5, borderTopColor: colors.separator, backgroundColor: colors.groupedBackground }}>
        <Pressable
          accessibilityRole="button"
          disabled={posting || reading === 'reading' || approved.length === 0}
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            onPost(true);
          }}
          style={({ pressed }) => ({ height: 52, borderRadius: 26, flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent, opacity: posting || reading === 'reading' || approved.length === 0 ? 0.4 : pressed ? 0.85 : 1 })}
        >
          {posting ? <ActivityIndicator color={colors.onAccent} /> : null}
          <Text style={{ fontSize: 17, fontWeight: '600', color: colors.onAccent }}>Approve {approved.length} {approved.length === 1 ? 'task' : 'tasks'}</Text>
        </Pressable>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Pressable accessibilityRole="button" disabled={posting} onPress={onDiscard} hitSlop={8} style={{ paddingVertical: 8, paddingHorizontal: 4 }}>
            <Text style={{ ...type.body, color: colors.destructive }}>Discard</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={posting || reading !== null} onPress={() => onPost(false)} hitSlop={8} style={{ paddingVertical: 8, paddingHorizontal: 4, opacity: posting || reading !== null ? 0.4 : 1 }}>
            <Text style={{ ...type.body, color: colors.label }}>Post summary only</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
