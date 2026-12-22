import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, View } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { confirmCancel } from '@/components/calendar-parts';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { ChatMarkdown } from '@/components/markdown';
import { Image } from '@/components/sf-image';
import { MemberLine } from '@/components/task-sheets';
import { loadRoster, peekRoster, saveRoster } from '@/lib/spaces/cache';
import { atOccurrence, eventRepeats, eventWhen, noteCalendarEntries, useCalendarEntryById } from '@/lib/spaces/calendar';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// One event (2026-12-12, #1446; the desktop's event popover from #1437), as
// iOS Calendar shows an event: what it is, when this turn of it is, how it
// repeats, who it is for and what it is about, then its thread and who added
// it. Edit opens the form; Cancel Event asks first, since it tells everyone
// the event is for at once and a repeat goes whole. The entry is the store's,
// so a change made anywhere while this is open shows here.
//
// Opened from Activity's calendar across spaces (`across`, 2026-12-22, #1777;
// the desktop's popover from #1776) it only reads: no space is implied there,
// so changing an event stays in its own space's calendar, one tap away
// ("Open in #launch").

const OFFLINE = "You're offline. Try again when you're back online.";

export default function CalendarEventScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; me: string; title?: string; kind?: string; entry: string; start?: string; end?: string; across?: string }>();
  const { org, space, me } = params;
  const client = useOrgClient(org);
  const entry = useCalendarEntryById(org, params.entry);

  const [roster, setRoster] = useState<Member[] | null>(() => peekRoster(org, space) ?? null);
  const members = useMemo(() => new Map((roster ?? []).map((m) => [m.id, m])), [roster]);
  const writable = roster === null || members.has(me);
  const [busy, setBusy] = useState(false);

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

  const base = { org, space, me, ...(params.title ? { title: params.title } : {}), ...(params.kind ? { kind: params.kind } : {}) };
  const cancelled = entry?.deletedAt !== undefined;
  const across = params.across === '1';
  const canChange = !across && writable && entry !== undefined && !cancelled;
  const spaceLabel = params.title ? (params.kind === 'direct' ? params.title : `#${params.title}`) : 'its space';
  const openInSpace = () => entry && router.push({ pathname: '/spaces/calendar', params: { ...base, entry: entry.id } });
  const edit = () => entry && router.push({ pathname: '/spaces/calendar-edit', params: { ...base, entry: entry.id } });

  const cancelEvent = () => {
    if (!entry) return;
    confirmCancel(entry, me, () => {
      setBusy(true);
      client
        .deleteCalendarEntry(space, entry.id)
        .then((written) => {
          noteCalendarEntries(org, [written.entry]);
          if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        })
        .catch((err) => Alert.alert('Couldn’t cancel the event', friendlyError(err, OFFLINE)))
        .finally(() => setBusy(false));
    });
  };

  if (!entry) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: colors.groupedBackground }}>
        <Stack.Screen options={{ title: '' }} />
        <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center' }}>This event isn’t on this phone. Open the space’s calendar to load it.</Text>
      </View>
    );
  }

  // This turn of a repeat, as the list showed it; the repeat itself has a line of its own.
  const when = eventWhen(params.start && entry.recurrence ? atOccurrence(entry, { start: params.start, ...(params.end ? { end: params.end } : {}) }) : entry);
  const repeats = eventRepeats(entry);
  const nameOf = (id: string) => {
    const m = members.get(id);
    return m ? memberLabel(m) : 'Someone';
  };
  const addedBy = entry.createdBy.memberId === me ? 'you' : nameOf(entry.createdBy.memberId);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}>
      <Stack.Screen options={{ title: '' }} />
      {process.env.EXPO_OS === 'ios' ? (
        canChange ? (
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button onPress={edit}>Edit</Stack.Toolbar.Button>
          </Stack.Toolbar>
        ) : null
      ) : (
        <Stack.Screen
          options={{
            headerRight: () =>
              canChange ? (
                <Pressable hitSlop={10} onPress={edit}>
                  <Text style={{ ...type.body, color: colors.label }}>Edit</Text>
                </Pressable>
              ) : null,
          }}
        />
      )}

      <View style={{ gap: 6, paddingHorizontal: 4 }}>
        <Text selectable style={{ fontSize: 26, fontWeight: '700', letterSpacing: -0.4, color: cancelled ? colors.secondaryLabel : colors.label, textDecorationLine: cancelled ? 'line-through' : 'none' }}>
          {entry.title}
        </Text>
        {cancelled ? <Text style={{ ...type.bodyStrong, color: colors.destructive }}>Cancelled</Text> : null}
        <Text selectable style={{ ...type.body, lineHeight: 22, color: colors.secondaryLabel }}>{when}</Text>
        {repeats ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Image source="sf:repeat" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
            <Text style={{ ...type.body, color: colors.secondaryLabel }}>Repeats {repeats}</Text>
          </View>
        ) : null}
        {entry.wakesSpaceAgent ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Image source="sf:alarm" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
            <Text style={{ ...type.body, color: colors.secondaryLabel }}>Wakes the space agent each time</Text>
          </View>
        ) : null}
      </View>

      {entry.attendees.length > 0 ? (
        <Group label="For">
          {entry.attendees.map((id, i) => {
            const member = members.get(id);
            return (
              <Row key={id} first={i === 0}>
                {member ? <MemberLine member={member} trailing={id === me ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>You</Text> : null} /> : <Text style={{ ...type.body, color: colors.secondaryLabel }}>Someone</Text>}
              </Row>
            );
          })}
        </Group>
      ) : null}

      {entry.description ? (
        <Group label="Notes">
          <View style={{ paddingHorizontal: 14, paddingVertical: 6 }}>
            <ChatMarkdown>{entry.description}</ChatMarkdown>
          </View>
        </Group>
      ) : null}

      {across ? (
        <Group>
          <Row first onPress={openInSpace}>
            <Glyph icon="sf:calendar" />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>Open in {spaceLabel}</Text>
            <Chevron />
          </Row>
        </Group>
      ) : null}

      {entry.threadRoot ? (
        <Group footer={`Added by ${addedBy}. Nothing is sent when the event starts.`}>
          <Row first onPress={() => router.push({ pathname: '/spaces/thread', params: { org, space, root: entry.threadRoot!, me, title: params.title ?? 'Thread' } })}>
            <Glyph icon="sf:bubble.left.and.bubble.right" />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>Open thread</Text>
            <Chevron />
          </Row>
        </Group>
      ) : (
        <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16 }}>Added by {addedBy}. Nothing is sent when the event starts.</Text>
      )}

      {canChange ? (
        <Group>
          <Row first onPress={cancelEvent} disabled={busy}>
            <Text style={{ flex: 1, ...type.body, color: colors.destructive, textAlign: 'center' }}>Cancel Event</Text>
            {busy ? <ActivityIndicator size="small" /> : null}
          </Row>
        </Group>
      ) : null}
    </ScrollView>
  );
}
