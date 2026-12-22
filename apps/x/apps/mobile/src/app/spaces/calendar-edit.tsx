import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { AttendeeSheet, MenuPicker, WhenPicker, confirmCancel } from '@/components/calendar-parts';
import { Glyph, Group, Row } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { MemberLine } from '@/components/task-sheets';
import { loadRoster, peekRoster, saveRoster } from '@/lib/spaces/cache';
import { noteCalendarEntries, useCalendarEntryById } from '@/lib/spaces/calendar';
import {
  draftChanged,
  draftFromEntry,
  draftTimes,
  newDraft,
  nextHour,
  phoneTimeZone,
  repeatOptions,
  tellLine,
  withAllDay,
  withEnd,
  withStart,
  type EventDraft,
  type RepeatChoice,
} from '@/lib/spaces/calendar-draft';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Adding or changing an event (2026-12-12, #1446; the desktop's
// calendar-event-dialog.tsx from #1437), as iOS Calendar's New Event sheet:
// a title, then when (All-day, Starts, Ends, Repeat), who it is for, and
// notes. The dates and times are iOS's own compact pickers. A new event only
// starts at a time until Add end time, as on the desktop: most of what goes
// here is work that begins at a time. Tagging anyone but yourself is what
// makes Harbor post the event in the space, so the footer under For says who
// will be told before saving. The same Harbor calls as the desktop, and the
// same rule: any member may add, change or cancel any event.

const OFFLINE = "You're offline. Try again when you're back online.";

export default function CalendarEditScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; me: string; title?: string; kind?: string; entry?: string; day?: string }>();
  const { org, space, me } = params;
  const client = useOrgClient(org);
  const editing = useCalendarEntryById(org, params.entry ?? '');
  const spaceLabel = params.title ? (params.kind === 'direct' ? params.title : `#${params.title}`) : 'this space';

  const [initial] = useState<EventDraft>(() => (editing ? draftFromEntry(editing) : newDraft(nextHour(new Date(), params.day), me)));
  const [draft, setDraft] = useState<EventDraft>(initial);
  const [busy, setBusy] = useState<'save' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const set = (next: EventDraft) => {
    setDraft(next);
    setError(null);
  };

  const [roster, setRoster] = useState<Member[]>(() => peekRoster(org, space) ?? []);
  useEffect(() => {
    let cancelled = false;
    void loadRoster(org, space).then((saved) => {
      if (!cancelled && saved) setRoster((prev) => (prev.length ? prev : saved));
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
  const members = useMemo(() => new Map(roster.map((m) => [m.id, m])), [roster]);

  const times = draftTimes(draft, editing);
  const dirty = draftChanged(draft, initial);
  const canSave = draft.title.trim().length > 0 && times.ok && busy === null && (!editing || dirty);
  const told = draft.attendees.filter((id) => id !== me).map((id) => (members.has(id) ? memberLabel(members.get(id)!) : 'Someone'));
  const tell = tellLine(told, spaceLabel, editing !== undefined);
  const problem = error ?? (!times.ok && draft.title.trim() ? times.problem : null);

  const save = async () => {
    if (!canSave || !times.ok) return;
    setBusy('save');
    setError(null);
    const description = draft.description.trim();
    try {
      const written = editing
        ? await client.updateCalendarEntry(space, editing.id, {
            title: draft.title.trim(),
            description: description || null,
            allDay: times.allDay,
            start: times.start,
            end: times.end,
            recurrence: times.recurrence,
            attendees: draft.attendees,
          })
        : await client.createCalendarEntry(space, {
            title: draft.title.trim(),
            ...(description ? { description } : {}),
            allDay: times.allDay,
            start: times.start,
            ...(times.end ? { end: times.end } : {}),
            timeZone: phoneTimeZone(),
            ...(times.recurrence ? { recurrence: times.recurrence } : {}),
            attendees: draft.attendees,
          });
      noteCalendarEntries(org, [written.entry]);
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.back();
    } catch (err) {
      // What was typed stays for another try, under Harbor's words.
      setError(friendlyError(err, OFFLINE));
      setBusy(null);
    }
  };

  const close = () => {
    if (!dirty || busy !== null) return router.back();
    const discard = () => router.back();
    if (process.env.EXPO_OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: ['Discard Changes', 'Keep Editing'], destructiveButtonIndex: 0, cancelButtonIndex: 1 }, (i) => {
        if (i === 0) discard();
      });
    } else {
      Alert.alert('Discard changes?', undefined, [
        { text: 'Keep Editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: discard },
      ]);
    }
  };

  const cancelEvent = () => {
    if (!editing) return;
    confirmCancel(editing, me, () => {
      setBusy('cancel');
      client
        .deleteCalendarEntry(space, editing.id)
        .then((written) => {
          noteCalendarEntries(org, [written.entry]);
          router.back();
        })
        .catch((err) => {
          setError(friendlyError(err, OFFLINE));
          setBusy(null);
        });
    });
  };

  const field = { paddingVertical: 13, ...type.body, color: colors.label } as const;
  const label = (text: string) => <Text style={{ ...type.body, color: colors.label }}>{text}</Text>;
  const hairline = <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />;
  const timeRow = { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingHorizontal: 14 } as const;
  const showEnd = draft.allDay || draft.hasEnd;
  const zone = phoneTimeZone().replace(/_/g, ' ');

  return (
    <>
      <Stack.Screen options={{ title: editing ? 'Edit Event' : 'New Event', gestureEnabled: !dirty }} />
      {process.env.EXPO_OS === 'ios' ? (
        <>
          <Stack.Toolbar placement="left">
            <Stack.Toolbar.Button icon="xmark" accessibilityLabel="Cancel" onPress={close} />
          </Stack.Toolbar>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button icon="checkmark" variant="done" tintColor={colors.label} accessibilityLabel={editing ? 'Done' : 'Add'} disabled={!canSave} onPress={() => void save()} />
          </Stack.Toolbar>
        </>
      ) : (
        <Stack.Screen
          options={{
            headerLeft: () => (
              <Pressable hitSlop={10} onPress={close}>
                <Text style={{ ...type.body, color: colors.label }}>Cancel</Text>
              </Pressable>
            ),
            headerRight: () => (
              <Pressable hitSlop={10} disabled={!canSave} onPress={() => void save()}>
                <Text style={{ ...type.bodyStrong, color: colors.label, opacity: canSave ? 1 : 0.4 }}>{editing ? 'Done' : 'Add'}</Text>
              </Pressable>
            ),
          }}
        />
      )}
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
      >
        <Group>
          <View style={{ paddingHorizontal: 14 }}>
            <TextInput
              autoFocus={!editing}
              accessibilityLabel="Title"
              value={draft.title}
              onChangeText={(title) => set({ ...draft, title })}
              placeholder="Title"
              placeholderTextColor={colors.tertiaryLabel}
              maxLength={200}
              returnKeyType="done"
              style={{ ...field, fontWeight: '600' }}
            />
          </View>
        </Group>

        <Group footer={draft.allDay ? undefined : `Times are in your time zone, ${zone}.`}>
          <View style={timeRow}>
            <View style={{ flex: 1 }}>{label('All-day')}</View>
            <Switch accessibilityLabel="All-day" value={draft.allDay} onValueChange={(on) => set(withAllDay(draft, on))} />
          </View>
          {hairline}
          <View style={timeRow}>
            {label('Starts')}
            <WhenPicker label="Starts" value={draft.start} dateOnly={draft.allDay} onChange={(start) => set(withStart(draft, start))} />
          </View>
          {hairline}
          {showEnd ? (
            <View style={timeRow}>
              {label('Ends')}
              <WhenPicker label="Ends" value={draft.end} dateOnly={draft.allDay} minimumDate={draft.allDay ? draft.start : undefined} onChange={(end) => set({ ...draft, end })} />
              {draft.allDay ? null : (
                <Pressable hitSlop={10} accessibilityLabel="Remove end time" onPress={() => set({ ...draft, hasEnd: false })}>
                  <Image source="sf:xmark.circle.fill" style={{ width: 18, height: 18 }} tintColor={colors.tertiaryLabel} />
                </Pressable>
              )}
            </View>
          ) : (
            <Pressable accessibilityRole="button" onPress={() => set(withEnd(draft))} style={({ pressed }) => [timeRow, { backgroundColor: pressed ? colors.secondaryBackground : 'transparent' }]}>
              <View style={{ flex: 1 }}>{label('Ends')}</View>
              <Text style={{ ...type.body, color: colors.secondaryLabel }}>Add end time</Text>
              <Image source="sf:plus.circle.fill" style={{ width: 18, height: 18 }} tintColor={colors.tertiaryLabel} />
            </Pressable>
          )}
        </Group>

        {/* Harbor edits a repeat as one series (#1436): saying so before the save, as Calendar asks "this event or all future events". */}
        <Group footer={editing?.recurrence ? 'Changes apply to every time this event happens.' : undefined}>
          <View style={timeRow}>
            {label('Repeat')}
            <MenuPicker<RepeatChoice> label="Repeat" value={draft.repeat} options={repeatOptions(draft.start)} onChange={(repeat) => set({ ...draft, repeat })} />
          </View>
          {draft.repeat !== 'none' ? (
            <>
              {hairline}
              <View style={timeRow}>
                {label('End Repeat')}
                <MenuPicker<'never' | 'on'>
                  label="End Repeat"
                  value={draft.until ? 'on' : 'never'}
                  options={[
                    { value: 'never', label: 'Never' },
                    { value: 'on', label: 'On Date' },
                  ]}
                  onChange={(how) => {
                    if (how === 'never') return set({ ...draft, until: null });
                    if (draft.until) return;
                    const until = new Date(draft.start);
                    until.setMonth(until.getMonth() + 1);
                    set({ ...draft, until });
                  }}
                />
              </View>
              {draft.until ? (
                <>
                  {hairline}
                  <View style={timeRow}>
                    {label('Last Day')}
                    <WhenPicker label="Repeat until" value={draft.until} dateOnly minimumDate={draft.start} onChange={(until) => set({ ...draft, until })} />
                  </View>
                </>
              ) : null}
            </>
          ) : null}
        </Group>

        <Group label="For" footer={tell}>
          {draft.attendees.map((id, i) => {
            const member = members.get(id);
            return (
              <Row key={id} first={i === 0}>
                {member ? <MemberLine member={member} trailing={id === me ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>You</Text> : null} /> : <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>Someone</Text>}
                <Pressable hitSlop={10} accessibilityLabel={`Remove ${member ? memberLabel(member) : 'them'}`} onPress={() => set({ ...draft, attendees: draft.attendees.filter((x) => x !== id) })}>
                  <Image source="sf:minus.circle.fill" style={{ width: 20, height: 20 }} tintColor={colors.destructive} />
                </Pressable>
              </Row>
            );
          })}
          <Row first={draft.attendees.length === 0} onPress={() => setPicking(true)}>
            <Glyph icon="sf:person.badge.plus" />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>Add People or Agents</Text>
          </Row>
        </Group>

        <Group>
          <View style={{ paddingHorizontal: 14 }}>
            <TextInput
              multiline
              accessibilityLabel="Notes"
              value={draft.description}
              onChangeText={(description) => set({ ...draft, description })}
              placeholder="Notes"
              placeholderTextColor={colors.tertiaryLabel}
              maxLength={4_000}
              textAlignVertical="top"
              style={{ ...field, minHeight: 96 }}
            />
          </View>
        </Group>

        {problem ? <Text accessibilityRole="alert" selectable style={{ ...type.caption, lineHeight: 18, color: colors.destructive, paddingHorizontal: 16 }}>{problem}</Text> : null}

        {editing && !editing.deletedAt ? (
          <Group>
            <Row first onPress={cancelEvent} disabled={busy !== null}>
              <Text style={{ flex: 1, ...type.body, color: colors.destructive, textAlign: 'center' }}>Cancel Event</Text>
              {busy === 'cancel' ? <ActivityIndicator size="small" /> : null}
            </Row>
          </Group>
        ) : null}
        {busy === 'save' ? <ActivityIndicator /> : null}
      </ScrollView>
      <AttendeeSheet visible={picking} members={roster} value={draft.attendees} onDone={(attendees) => set({ ...draft, attendees })} onClose={() => setPicking(false)} />
    </>
  );
}
