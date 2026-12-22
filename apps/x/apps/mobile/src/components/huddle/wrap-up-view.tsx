import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HuddleSummary } from '@x/shared/dist/huddle.js';

import { HuddleStartedList } from '@/components/huddle/started-list';
import type { StartedItem } from '@/lib/huddle/started';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The wrap-up after the call (2026-12-21, Gagan: "bring back the wrap up screen we had before, this
// time just show a brief summary, whats tasks were handed off(no task approval or stuff, since we are
// doing it incall)"), the desktop's huddle-wrap-up.tsx. The recap is posted and the work is under way
// before it shows, so it only reads; Done closes the huddle.

export function HuddleWrapUpView({ agentName, minutes, summary, items, onDone }: { agentName: string; minutes: number; summary: HuddleSummary | null; items: StartedItem[]; onDone: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const parts: Array<[string, string[]]> = summary ? [['Done', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]] : [];
  const shown = parts.filter(([, lines]) => lines.length > 0);
  return (
    <View style={{ flex: 1, paddingTop: insets.top + 16 }}>
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}>
        <Text style={{ ...type.caption, color: colors.secondaryLabel }}>Huddle with {agentName} · {minutes} {minutes === 1 ? 'minute' : 'minutes'}</Text>
        <Text accessibilityRole="header" style={{ fontSize: 34, fontWeight: '700', letterSpacing: -0.6, marginTop: 4, color: colors.label }}>
          {items.length === 0 ? 'Wrapped up' : `${items.length} handed off`}
        </Text>
        {shown.length > 0 ? (
          <View style={{ marginTop: 20, gap: 14 }}>
            {shown.map(([title, lines]) => (
              <View key={title} style={{ gap: 4 }}>
                <Text style={{ ...type.section, color: colors.secondaryLabel }}>{title}</Text>
                {lines.map((l, i) => <Text key={i} style={{ ...type.body, color: colors.label }}>{l}</Text>)}
              </View>
            ))}
          </View>
        ) : (
          <Text style={{ ...type.body, marginTop: 20, color: colors.secondaryLabel }}>{summary ? 'Nothing to recap.' : 'Couldn’t write the summary.'}</Text>
        )}
        {items.length > 0 ? (
          <View style={{ marginTop: 28, gap: 8 }}>
            <Text style={{ ...type.section, color: colors.secondaryLabel, marginLeft: 4 }}>Handed off</Text>
            <HuddleStartedList items={items} />
          </View>
        ) : null}
      </ScrollView>
      <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: insets.bottom + 16, alignItems: 'center' }}>
        <Pressable
          accessibilityRole="button"
          onPress={onDone}
          style={({ pressed }) => ({ height: 56, alignSelf: 'stretch', maxWidth: 340, width: '100%', borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1 })}
        >
          <Text style={{ fontSize: 17, fontWeight: '600', color: colors.onAccent }}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}
