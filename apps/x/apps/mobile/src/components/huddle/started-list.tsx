import { Text, View } from 'react-native';

import { startedWhat, type StartedItem } from '@/lib/huddle/started';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// 2026-12-20 (Gagan): the call lists what it started, read-only; the tasks and
// threads are real already, so nothing here edits, approves or removes one.
// 2026-12-20: a row does not open its thread on the phone. The huddle is a
// fullScreenModal and a thread is a pushed screen, which iOS puts under the
// modal; getting to it means closing the huddle, which hangs up.

export function HuddleStartedList({ items }: { items: StartedItem[] }) {
  const colors = useColors();
  if (items.length === 0) {
    return <Text style={{ ...type.body, color: colors.secondaryLabel, marginLeft: 4, marginBottom: 4 }}>Ask for a task or a thread, and it shows here as it is started.</Text>;
  }
  return (
    <View style={{ borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.card, paddingHorizontal: 14 }}>
      {items.map((item, i) => (
        <View key={item.id} accessible style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, borderTopWidth: i === 0 ? 0 : 0.5, borderTopColor: colors.separator }}>
          <Text style={{ ...type.body, width: 20, marginTop: 1, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{i + 1}.</Text>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...type.body, color: colors.label }} numberOfLines={2}>{item.title}</Text>
            <Text style={{ ...type.caption, color: colors.secondaryLabel }} numberOfLines={1}>{startedWhat(item)}</Text>
          </View>
        </View>
      ))}
    </View>
  );
}
