import { DateTimePicker } from '@expo/ui/community/datetime-picker';
import { DatePicker, HStack, Host, Picker, Spacer, Text as SwiftText } from '@expo/ui/swift-ui';
import { datePickerStyle, labelsHidden, pickerStyle, tag, tint } from '@expo/ui/swift-ui/modifiers';
import { useState } from 'react';
import { ActionSheetIOS, Alert, Pressable, ScrollView, Text, View } from 'react-native';
import type { CalendarEntry, Member } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { BottomSheet } from '@/components/bottom-sheet';
import { Tick } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { MemberLine, SHEET, SheetBar, SheetRow, TaskMenuSheet } from '@/components/task-sheets';
import { itemTimes, type AgendaItem } from '@/lib/spaces/calendar';
import { taskCandidates } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The pieces of a space's Calendar on the phone (2026-12-12, #1446): a row of
// the list, the native date and time fields of the event form, its Repeat
// menu, and the sheet that picks who an event is for. iOS gets SwiftUI's own
// controls through Expo UI; Android gets the dialog pickers and a sheet.

const ios = process.env.EXPO_OS === 'ios';

/**
 * One occurrence in the list, as iOS Calendar's list draws it: its times in a
 * narrow column, then the title, how it repeats, and the faces it is for. A
 * cancelled one is struck through; one that is over is quieter.
 */
export function AgendaRow({ item, members, past, highlighted, first, onPress, where }: {
  item: AgendaItem;
  members: ReadonlyMap<string, Member>;
  past: boolean;
  highlighted: boolean;
  first: boolean;
  onPress: () => void;
  /** The space it is in, on Activity's calendar across spaces (2026-12-22, #1777). */
  where?: string;
}) {
  const colors = useColors();
  const { entry, cancelled } = item;
  const times = itemTimes(item);
  const faded = cancelled || past;
  const faces = entry.attendees.slice(0, 3);
  const nameOf = (id: string) => members.get(id)?.displayName ?? 'Someone';
  const label = [entry.title, where, cancelled ? 'Cancelled' : undefined, times.top === 'all-day' ? 'All day' : `${times.top}${times.bottom ? ` to ${times.bottom}` : ''}`, entry.recurrence ? 'Repeats' : undefined]
    .filter(Boolean)
    .join(', ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => ({ backgroundColor: highlighted ? colors.separator : pressed ? colors.secondaryBackground : 'transparent' })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 82, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 9, paddingHorizontal: 14 }}>
        <View style={{ width: 58 }}>
          <Text style={{ ...type.caption, fontWeight: '500', color: faded ? colors.tertiaryLabel : colors.label, fontVariant: ['tabular-nums'] }}>{times.top}</Text>
          {times.bottom ? <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{times.bottom}</Text> : null}
        </View>
        {/* A quiet bar, not a colour per person: the design language keeps categorical colour for the graph. A no-end event's is an outline, as on the desktop's grid. */}
        <View
          style={{
            width: 3, alignSelf: 'stretch', borderRadius: 1.5,
            backgroundColor: item.occurrence.end || entry.allDay ? (faded ? colors.separator : colors.tertiaryLabel) : 'transparent',
            borderWidth: item.occurrence.end || entry.allDay ? 0 : 1, borderColor: colors.tertiaryLabel, opacity: faded ? 0.6 : 1,
          }}
        />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text
            numberOfLines={2}
            style={{ ...type.body, fontWeight: '500', color: faded ? colors.secondaryLabel : colors.label, textDecorationLine: cancelled ? 'line-through' : 'none' }}
          >
            {entry.title}
          </Text>
          {where ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{where}</Text> : null}
          {cancelled || entry.recurrence || entry.wakesSpaceAgent ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              {cancelled ? (
                <Text style={{ ...type.caption, fontWeight: '600', color: colors.destructive }}>Cancelled</Text>
              ) : (
                <>
                  {entry.recurrence ? <Image source="sf:repeat" style={{ width: 11, height: 11 }} contentFit="contain" tintColor={colors.tertiaryLabel} /> : null}
                  <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>
                    {[entry.recurrence ? 'Repeats' : undefined, entry.wakesSpaceAgent ? 'Wakes the space agent' : undefined].filter(Boolean).join(' · ')}
                  </Text>
                </>
              )}
            </View>
          ) : null}
        </View>
        {faces.length > 0 ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', opacity: faded ? 0.6 : 1 }}>
            {faces.map((id, i) => (
              <View key={id} style={{ marginLeft: i === 0 ? 0 : -6, borderRadius: 12, borderWidth: 1.5, borderColor: colors.card }}>
                <Avatar id={id} name={nameOf(id)} url={members.get(id)?.avatarUrl} agent={isAgentFace(members.get(id))} size={20} />
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * A date, or a date and time, as the form's trailing control: iOS's compact
 * picker (the two grey pills that open the calendar and the wheel), and on
 * Android the words that open its dialogs.
 */
export function WhenPicker({ value, onChange, dateOnly, minimumDate, label }: {
  value: Date;
  onChange: (next: Date) => void;
  dateOnly: boolean;
  minimumDate?: Date;
  label: string;
}) {
  const colors = useColors();
  const [dialog, setDialog] = useState<'date' | 'time' | null>(null);
  if (ios) {
    // SwiftUI's own compact DatePicker, pushed to the row's trailing edge as in Settings and Calendar: the drop-in picker centres in the width it is given.
    return (
      <Host matchContents={{ vertical: true, horizontal: false }} style={{ flex: 1 }}>
        <HStack>
          <Spacer />
          <DatePicker
            testID={label}
            selection={value}
            displayedComponents={dateOnly ? ['date'] : ['date', 'hourAndMinute']}
            {...(minimumDate ? { range: { start: minimumDate } } : {})}
            onDateChange={onChange}
            modifiers={[datePickerStyle('compact'), labelsHidden(), tint(colors.label)]}
          />
        </HStack>
      </Host>
    );
  }
  const date = value.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const time = value.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return (
    <View style={{ flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: 14 }}>
      <Pressable accessibilityLabel={`${label} date`} hitSlop={8} onPress={() => setDialog('date')}>
        <Text style={{ ...type.body, color: colors.label }}>{date}</Text>
      </Pressable>
      {dateOnly ? null : (
        <Pressable accessibilityLabel={`${label} time`} hitSlop={8} onPress={() => setDialog('time')}>
          <Text style={{ ...type.body, color: colors.label }}>{time}</Text>
        </Pressable>
      )}
      {dialog ? (
        <DateTimePicker
          mode={dialog}
          value={value}
          {...(minimumDate && dialog === 'date' ? { minimumDate } : {})}
          onValueChange={(_e, picked) => {
            setDialog(null);
            const next = new Date(value);
            if (dialog === 'date') next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
            else next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
            onChange(next);
          }}
          onDismiss={() => setDialog(null)}
        />
      ) : null}
    </View>
  );
}

/** A menu of choices as a form row's trailing control: SwiftUI's menu picker on iOS, a sheet on Android. */
export function MenuPicker<T extends string>({ value, options, label, onChange }: {
  value: T;
  options: readonly { value: T; label: string }[];
  label: string;
  onChange: (next: T) => void;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  if (ios) {
    return (
      <Host style={{ flex: 1, height: 36 }}>
        <HStack>
          <Spacer />
          <Picker<string> label={label} selection={value} onSelectionChange={(next) => onChange(next as T)} modifiers={[pickerStyle('menu'), tint(colors.secondaryLabel)]}>
            {options.map((o) => (
              <SwiftText key={o.value} modifiers={[tag(o.value)]}>
                {o.label}
              </SwiftText>
            ))}
          </Picker>
        </HStack>
      </Host>
    );
  }
  return (
    <>
      <Pressable style={{ flex: 1, alignItems: 'flex-end' }} accessibilityLabel={label} hitSlop={8} onPress={() => setOpen(true)}>
        <Text style={{ ...type.body, color: colors.secondaryLabel }}>{options.find((o) => o.value === value)?.label}</Text>
      </Pressable>
      <TaskMenuSheet
        visible={open}
        onClose={() => setOpen(false)}
        rows={options.map((o) => ({ key: o.value, icon: o.value === value ? 'sf:checkmark' : 'sf:circle', label: o.label, run: () => onChange(o.value) }))}
      />
    </>
  );
}

/**
 * Who an event is for: the space's people and agents, any number of them,
 * ticked in place. Done hands the list back; Cancel leaves it as it was.
 */
export function AttendeeSheet({ visible, members, value, onDone, onClose }: {
  visible: boolean;
  members: readonly Member[];
  value: readonly string[];
  onDone: (next: string[]) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const [picked, setPicked] = useState<string[]>([...value]);
  const [shownFor, setShownFor] = useState(visible);
  // Each opening starts from the event's list as it stands.
  if (visible !== shownFor) {
    setShownFor(visible);
    if (visible) setPicked([...value]);
  }
  // Someone who has left, or a retired agent, cannot be told of anything.
  const candidates = taskCandidates(members);
  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  return (
    <BottomSheet visible={visible} onClose={onClose} maxHeight={0.75} style={{ ...SHEET, gap: 6, backgroundColor: colors.background }}>
      <View style={{ padding: 6 }}>
        <SheetBar
          title="People and agents"
          left="Cancel"
          onLeft={onClose}
          right="Done"
          onRight={() => {
            onDone(picked);
            onClose();
          }}
        />
      </View>
      <ScrollView style={{ flexGrow: 0 }}>
        {candidates.map((m) => (
          <SheetRow key={m.id} onPress={() => toggle(m.id)}>
            <MemberLine member={m} trailing={<Tick on={picked.includes(m.id)} />} />
          </SheetRow>
        ))}
        {candidates.length === 0 ? <Text style={{ ...type.caption, color: colors.secondaryLabel, padding: 12 }}>No one else is in this space.</Text> : null}
      </ScrollView>
    </BottomSheet>
  );
}

/** Cancelling asks once more: everyone it is for is told, and a repeat is cancelled whole (Harbor deletes the series). */
export function confirmCancel(entry: CalendarEntry, me: string, run: () => void): void {
  const title = entry.recurrence ? 'This is a repeating event.' : `Cancel “${entry.title}”?`;
  const message = `${entry.recurrence ? 'Every time it happens is cancelled. ' : ''}${entry.attendees.some((id) => id !== me) ? 'Everyone else it’s for is told in its thread.' : 'No one else is told.'}`;
  const confirm = entry.recurrence ? 'Cancel All Events' : 'Cancel Event';
  if (process.env.EXPO_OS === 'ios') {
    ActionSheetIOS.showActionSheetWithOptions({ title, message, options: [confirm, 'Keep Event'], destructiveButtonIndex: 0, cancelButtonIndex: 1 }, (i) => {
      if (i === 0) run();
    });
    return;
  }
  Alert.alert(title, message, [
    { text: 'Keep Event', style: 'cancel' },
    { text: confirm, style: 'destructive', onPress: run },
  ]);
}
