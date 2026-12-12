import { Pressable, Text, View } from 'react-native';
import type { CalendarEntry } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { eventRepeats, eventWhen, firstDay, useCalendarEntry } from '@/lib/spaces/calendar';
import { useColors } from '@/theme/colors';

// A calendar event's card on the message Harbor posted for it (2026-12-10,
// desktop calendar-card.tsx from #1437, on the phone): its day as a tile, its
// title, when on the reader's clock, how it repeats, what it is about and who
// it is for. It replaces the body, which is Harbor's text for agents and older
// clients, naming times in the event's own zone. "Open in calendar"
// (2026-12-12, #1446) lands on the event's day in the space's Calendar, as
// the desktop's does; a cancelled event has no day to land on.

export function CalendarCard({ org, entry: posted, members, onOpenCalendar }: {
  org: string;
  entry: CalendarEntry;
  /** Names and faces for the members it is for. */
  members: ReadonlyMap<string, { displayName?: string; avatarUrl?: string }>;
  onOpenCalendar?: (entry: CalendarEntry) => void;
}) {
  const colors = useColors();
  const entry = useCalendarEntry(org, posted);
  const cancelled = entry.deletedAt !== undefined;
  const repeats = eventRepeats(entry);
  const day = firstDay(entry);
  const nameOf = (id: string) => members.get(id)?.displayName ?? 'Someone';
  return (
    <View
      testID="calendar-card"
      style={{
        marginTop: 4, flexDirection: 'row', gap: 12, padding: 12, maxWidth: 420,
        borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 44, height: 44, borderRadius: 10, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center',
          backgroundColor: colors.background, borderWidth: 0.5, borderColor: colors.separator, opacity: cancelled ? 0.6 : 1,
        }}
      >
        <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 0.5, color: colors.destructive }}>{day.toLocaleDateString(undefined, { month: 'short' }).toUpperCase()}</Text>
        <Text style={{ fontSize: 18, fontWeight: '600', color: colors.label, fontVariant: ['tabular-nums'] }}>{day.getDate()}</Text>
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: cancelled ? colors.secondaryLabel : colors.label, textDecorationLine: cancelled ? 'line-through' : 'none' }}>
          {entry.title}
        </Text>
        <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>
          {cancelled ? <Text style={{ fontWeight: '600', color: colors.label }}>Cancelled · </Text> : null}
          {eventWhen(entry)}
        </Text>
        {repeats && !cancelled ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Image source="sf:repeat" style={{ width: 12, height: 12 }} contentFit="contain" tintColor={colors.secondaryLabel} />
            <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>Repeats {repeats}</Text>
          </View>
        ) : null}
        {entry.description && !cancelled ? (
          <Text style={{ marginTop: 6, fontSize: 14, lineHeight: 20, color: colors.label }}>{entry.description}</Text>
        ) : null}
        {entry.attendees.length > 0 ? (
          <View accessibilityLabel={`For ${entry.attendees.map(nameOf).join(', ')}`} style={{ marginTop: 8, flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 6 }}>
            {entry.attendees.map((id) => (
              <View key={id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Avatar id={id} name={nameOf(id)} url={members.get(id)?.avatarUrl} size={20} radius={5} />
                <Text numberOfLines={1} style={{ fontSize: 14, color: colors.label }}>{nameOf(id)}</Text>
              </View>
            ))}
          </View>
        ) : null}
        {onOpenCalendar && !cancelled ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => onOpenCalendar(entry)}
            style={({ pressed }) => ({
              alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10,
              paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.background, opacity: pressed ? 0.6 : 1,
            })}
          >
            <Image source="sf:calendar" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.label} />
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.label }}>Open in calendar</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}
