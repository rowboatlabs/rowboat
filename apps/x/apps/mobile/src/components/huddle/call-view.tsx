import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BottomSheet } from '@/components/bottom-sheet';
import { HuddleOrb } from '@/components/huddle/orb';
import { HuddleRoom } from '@/components/huddle/room';
import { HuddleStartedList } from '@/components/huddle/started-list';
import { Image } from '@/components/sf-image';
import { startedCount } from '@/lib/huddle/started';
import type { HuddleSelf } from '@/lib/huddle/setup';
import type { HuddleStep, useHuddleCall } from '@/lib/huddle/use-huddle-call';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

import { RoutePickerView, currentAudioRoute, onAudioRouteChange, type AudioRoute } from '../../../modules/huddle-audio';

// A huddle's call on the phone (2026-12-12): the desktop's huddle-stage. The
// orb in the middle, what is being said now large under it with what came
// before fading above, what the agent is checking or did in the Space, and
// the controls a phone call has: mute, where the sound goes, hang up.
// 2026-12-19: the task list that opened over it went (docs/huddles.md); what
// is asked for is done in the Space during the call and shows as a note.
// 2026-12-20 (Gagan: "i still want whatever task was added to show within the
// call just like we had before"): the pill and its sheet are back, listing the
// tasks made and threads started in this call, read-only (started-list.tsx).
// 2026-12-22 (#1798, the desktop's since #1724): a group's call shows everyone as a tile in place of the
// orb (room.tsx), says who is speaking, and names whose each line is; their words show as they are heard.

/** What the screen needs of a call: a GPT-Live one (use-huddle-call.ts) or a group's (use-huddle-group-call.ts). */
type Call = Pick<ReturnType<typeof useHuddleCall>, 'started' | 'reconnecting' | 'status' | 'clock' | 'muted' | 'lines' | 'notes' | 'checks' | 'items' | 'getLevel' | 'toggleMute' | 'hangUp' | 'stopCheck'> & { step?: HuddleStep };
/** A group's call: who is on it, who is talking and who they are talking to, and their words so far. */
export type HuddleRoomView = {
  members: ReadonlyArray<{ id: string; name: string }>;
  focus: string | undefined;
  talking: string | null;
  onFocus: (id: string) => void;
  self: HuddleSelf | undefined;
  interim: string;
  micLevel: () => number;
};

const STEP_WORDS = { mic: 'Getting your mic…', calling: 'Calling', joining: 'Joining…', starting: 'Almost there…' } as const;
// Words that stay up at least this long, so a step that finishes at once is read rather than flickered past.
const MIN_WORDS_MS = 600;
// The orb's square: its sphere two thirds of it, as big as the drawn orb it replaced (2026-12-14), and its
// glow's room overlapping the words around it, so the layout keeps its 200 points.
const ORB = 240;
const ROUTE_ICON: Record<AudioRoute['kind'], string> = {
  speaker: 'speaker.wave.2.fill', phone: 'iphone', bluetooth: 'airpods', headphones: 'headphones', airplay: 'airplayaudio', other: 'speaker.wave.2.fill',
};

export function HuddleCallView({ call, agentId, agentName, group }: { call: Call; agentId: string; agentName: string; group?: HuddleRoomView }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [startedOpen, setStartedOpen] = useState(false);
  const [route, setRoute] = useState<AudioRoute>(() => currentAudioRoute());
  useEffect(() => onAudioRouteChange(setRoute), []);

  const live = call.started && call.status !== 'starting' && !call.reconnecting;
  const speaker = group?.members.find((m) => m.id === group.talking)?.name;
  const target = call.reconnecting ? 'Reconnecting…' : !live ? (!call.step ? 'Connecting…' : call.step === 'calling' ? `Calling ${agentName}…` : STEP_WORDS[call.step])
    : call.status === 'thinking' ? 'Thinking…' : call.status === 'speaking' ? (group ? `${speaker ?? 'Someone'} is speaking` : agentName)
    : call.muted ? 'Muted' : group ? 'Listening. Just talk, no names needed.' : 'Listening';
  const words = useHeldWords(target);

  const scroll = useRef<ScrollView>(null);
  // The words and what the agent did, in the order they happened.
  const rows: Array<{ key: string; kind: 'line'; who: string; text: string; name?: string } | { key: string; kind: 'note'; text: string }> = [];
  call.lines.forEach((l, i) => {
    for (const n of call.notes.filter((n) => n.at === i)) rows.push({ key: n.id, kind: 'note', text: n.text });
    rows.push({ key: `l${i}`, kind: 'line', who: l.who, text: l.text, ...(l.speaker ? { name: l.speaker.name } : {}) });
  });
  for (const n of call.notes.filter((n) => n.at >= call.lines.length)) rows.push({ key: n.id, kind: 'note', text: n.text });
  // A group's own loop hears their words as they come; GPT-Live's arrive with the line.
  if (group?.interim) rows.push({ key: 'heard', kind: 'line', who: 'you', text: group.interim });
  // The words being said now are large, even with a note after them.
  const lastLine = rows.findLastIndex((row) => row.kind === 'line');

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 12 }}>
      <View style={{ alignItems: 'center', gap: 2 }}>
        <Text style={{ ...type.bodyStrong, color: colors.label, paddingHorizontal: 20, textAlign: 'center' }} numberOfLines={1}>{group ? 'Group huddle' : `Huddle with ${agentName}`}</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }} accessibilityLabel={live ? `${call.clock} left` : undefined}>
          {live ? call.clock : ' '}
        </Text>
      </View>

      {group ? (
        <View style={{ marginTop: 12 }}>
          <HuddleRoom
            members={group.members} focus={group.focus} talking={group.talking} onFocus={group.onFocus} self={group.self}
            status={live ? call.status : 'starting'} started={live} muted={call.muted} interim={group.interim}
            checking={call.checks.map((c) => c.agentName ?? '')} level={call.getLevel} micLevel={group.micLevel}
          />
          <Text style={{ ...type.body, marginTop: 10, color: colors.secondaryLabel, textAlign: 'center', paddingHorizontal: 20 }} accessibilityLiveRegion="polite">{words}</Text>
        </View>
      ) : (
        <View style={{ alignItems: 'center', marginTop: 12 }}>
          {/* The desktop's stage (huddle-stage.tsx): it breathes while the call connects, then shows who is talking. */}
          <HuddleOrb id={agentId} size={ORB} mode={live && call.status !== 'starting' ? call.status : 'connecting'} muted={call.muted} level={call.getLevel} style={{ marginVertical: -20 }} />
          <Text style={{ ...type.body, marginTop: 4, color: colors.secondaryLabel }} accessibilityLiveRegion="polite">{words}</Text>
        </View>
      )}

      <ScrollView
        ref={scroll}
        style={{ flex: 1, marginTop: 12 }}
        contentContainerStyle={{ paddingHorizontal: 24, paddingBottom: 8, flexGrow: 1, justifyContent: 'flex-end', gap: 10 }}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
        showsVerticalScrollIndicator={false}
      >
        {rows.map((r, i) => {
          const back = rows.length - 1 - i;
          if (r.kind === 'note') {
            return (
              <View key={r.key} style={{ alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 0.5, borderColor: colors.separator, opacity: back > 4 ? 0.5 : 1 }}>
                <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{r.text}</Text>
              </View>
            );
          }
          const latest = i === lastLine;
          return (
            <Text
              key={r.key}
              // An answer from the agent can run long; the voice says its gist.
              numberOfLines={r.who === 'answer' ? 4 : latest ? undefined : 6}
              style={{
                fontSize: latest ? 22 : 17, lineHeight: latest ? 29 : 23, fontWeight: latest ? '500' : '400', letterSpacing: latest ? -0.3 : 0,
                color: r.who === 'you' ? colors.label : r.who === 'answer' ? colors.secondaryLabel : colors.label,
                opacity: latest ? 1 : Math.max(0.28, 0.7 - back * 0.12),
              }}
            >
              {r.who === 'you' ? (group ? 'You: ' : '') : r.who === 'answer' ? '↳ ' : `${r.name ?? agentName}: `}{r.text}
            </Text>
          );
        })}
      </ScrollView>

      {call.checks.length > 0 ? (
        <View style={{ paddingHorizontal: 20, gap: 6, marginBottom: 8 }}>
          {call.checks.map((c) => (
            <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 16, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
              <View style={{ flex: 1 }}>
                <Text style={{ ...type.caption, fontWeight: '600', color: colors.label }} numberOfLines={1}>{c.agentName ?? agentName} is checking</Text>
                <Text style={{ ...type.caption, color: colors.secondaryLabel }} numberOfLines={1}>{c.doing ?? c.question}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={`Stop checking: ${c.question}`} hitSlop={8} onPress={() => call.stopCheck(c.id)}>
                <Text style={{ ...type.caption, fontWeight: '600', color: colors.destructive }}>Stop</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ alignItems: 'center', marginBottom: 14 }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => setStartedOpen(true)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.secondaryBackground }}
        >
          <Image source="sf:checklist" style={{ width: 15, height: 15 }} tintColor={colors.label} />
          <Text style={{ ...type.caption, fontWeight: '600', color: colors.label }}>{startedCount(call.items.length)}</Text>
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start', paddingHorizontal: 16 }}>
        <Control label={call.muted ? 'Unmute' : 'Mute'} icon={call.muted ? 'mic.slash.fill' : 'mic.fill'} on={call.muted} onPress={call.toggleMute} />
        <View style={{ alignItems: 'center', gap: 8 }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
            <Image source={`sf:${ROUTE_ICON[route.kind]}`} style={{ width: 26, height: 26 }} tintColor={colors.label} />
            {RoutePickerView ? <RoutePickerView tint="transparent" style={{ position: 'absolute', top: 0, left: 0, width: 72, height: 72 }} accessibilityLabel={`Audio: ${route.name}`} /> : null}
          </View>
          <Text style={{ ...type.caption, color: colors.secondaryLabel }} numberOfLines={1}>{route.kind === 'phone' ? 'iPhone' : route.kind === 'speaker' ? 'Speaker' : route.name}</Text>
        </View>
        <Control label="End" icon="phone.down.fill" destructive onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          call.hangUp();
        }} />
      </View>

      <BottomSheet visible={startedOpen} onClose={() => setStartedOpen(false)} style={{ marginHorizontal: 10, marginBottom: insets.bottom + 10, padding: 14, borderRadius: 26, borderCurve: 'continuous', backgroundColor: colors.groupedBackground }}>
        <Text style={{ ...type.title, color: colors.label, marginBottom: 12, marginLeft: 4 }}>Started in this call</Text>
        <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} showsVerticalScrollIndicator={false}>
          <HuddleStartedList items={call.items} />
        </ScrollView>
      </BottomSheet>
    </View>
  );
}

function Control({ label, icon, on, destructive, onPress }: { label: string; icon: string; on?: boolean; destructive?: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={on !== undefined ? { selected: on } : undefined}
        onPress={() => {
          if (!destructive) void Haptics.selectionAsync();
          onPress();
        }}
        style={({ pressed }) => ({
          width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1,
          backgroundColor: destructive ? colors.destructive : on ? colors.label : colors.secondaryBackground,
        })}
      >
        <Image source={`sf:${icon}`} style={{ width: 26, height: 26 }} tintColor={destructive ? '#ffffff' : on ? colors.background : colors.label} />
      </Pressable>
      <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{label}</Text>
    </View>
  );
}

/** The latest words, each held at least MIN_WORDS_MS (the desktop's rule, 2026-12-07). */
function useHeldWords(target: string): string {
  const [shown, setShown] = useState(target);
  const since = useRef(Date.now());
  useEffect(() => {
    if (target === shown) return;
    const wait = Math.max(0, MIN_WORDS_MS - (Date.now() - since.current));
    const timer = setTimeout(() => {
      since.current = Date.now();
      setShown(target);
    }, wait);
    return () => clearTimeout(timer);
  }, [target, shown]);
  return shown;
}
