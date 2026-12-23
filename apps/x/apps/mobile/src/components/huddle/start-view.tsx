import { useState } from 'react';
import { ActionSheetIOS, Pressable, ScrollView, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { LIVE_VOICES, VOICE_NOTES, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import { MAX_ROOM } from '@x/spaces-client/dist/huddle-room.js';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { HuddleOrb } from '@/components/huddle/orb';
import { MANAGER_ID, type HuddlePick } from '@/lib/huddle/setup';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { Bone, Pulse } from '@/components/skeleton';

// A huddle's start screen on the phone (2026-12-12): the desktop's lobby
// (huddle-window.tsx). Pick who to talk to (Mine and Shared, as on the
// desktop) and the voice, then Start. Nothing on screen names the voice's
// model (2026-12-02).
// 2026-12-22 (#1798, the desktop's since #1724): with two or more agents, a One agent / Group switch.
// A group is two to five of them, the person's own and channel agents, not the manager, picked in
// order; its voices are each agent's own, so there is no voice to pick.

const title = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

/** A group of agents on the start screen: who is picked, and the switch's state. Absent when a group can't be made. */
export type HuddleGroupPick = { on: boolean; onSwitch: (on: boolean) => void; members: string[]; onToggle: (id: string) => void; ready: boolean };

export function HuddleStartView({ spaceName, mine, shared, agentId, onPick, voice, defaultVoice, onVoice, available, onStart, group }: {
  spaceName: string;
  mine: HuddlePick[];
  shared: HuddlePick[];
  agentId: string;
  onPick: (id: string) => void;
  voice: BuiltInVoice;
  defaultVoice: BuiltInVoice;
  onVoice: (voice: BuiltInVoice) => void;
  /** null while Rowboat is asked whether it offers the voice here; a reason when it doesn't. */
  available: true | null | string;
  onStart: () => void;
  group?: HuddleGroupPick;
}) {
  const colors = useColors();
  const [tab, setTab] = useState<'mine' | 'shared'>(() => (mine.some((a) => a.id === agentId) || shared.length === 0 ? 'mine' : 'shared'));
  const grouped = !!group?.on;
  // The manager has its own team: it isn't one of a group's agents.
  const shown = (tab === 'mine' ? mine : shared).filter((a) => !grouped || a.id !== MANAGER_ID);
  const agent = [...mine, ...shared].find((a) => a.id === agentId);
  const picked = grouped ? group.members.map((id) => [...mine, ...shared].find((a) => a.id === id)).filter((a): a is HuddlePick => !!a) : [];
  const canStart = !grouped || group.ready;

  const pickVoice = () => {
    const options = LIVE_VOICES.map((v) => `${title(v)}${v === defaultVoice ? ' (default)' : ''} · ${VOICE_NOTES[v]}`);
    ActionSheetIOS.showActionSheetWithOptions(
      { title: 'Voice', options: [...options, 'Cancel'], cancelButtonIndex: options.length },
      (i) => {
        const picked = LIVE_VOICES[i];
        if (picked) onVoice(picked);
      },
    );
  };

  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, paddingVertical: 24 }}>
      {grouped && picked.length > 0 ? (
        // The group's orbs, in the order picked, as the desktop's lobby shows them.
        <View style={{ height: 220, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', alignContent: 'center', gap: 10, maxWidth: 320 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {picked.map((a) => <Avatar key={a.id} id={a.id} name={a.name} size={picked.length > 3 ? 72 : 92} agent />)}
        </View>
      ) : (
        /* At rest, as the desktop's lobby shows it (huddle-window.tsx). */
        <HuddleOrb id={agentId} size={264} style={{ marginVertical: -22 }} />
      )}
      <Text style={{ marginTop: 8, fontSize: 30, fontWeight: '700', letterSpacing: -0.6, color: colors.label, textAlign: 'center' }} accessibilityRole="header">
        {grouped ? 'Group huddle' : `Huddle with ${agent?.name ?? 'your agent'}`}
      </Text>
      <Text style={{ ...type.body, marginTop: 8, maxWidth: 280, lineHeight: 22, color: colors.secondaryLabel, textAlign: 'center' }}>
        {/* 2026-12-19: nothing waits for approval any more (docs/huddles.md); the desktop's line. */}
        {grouped ? `Pick two to ${MAX_ROOM}. Just talk and the right one answers, or ask them to talk it over.` : `Talk through your day. Ask for a thread or a task and it’s started in ${spaceName}.`}
      </Text>
      {!grouped && agent?.owner ? <Text style={{ ...type.caption, marginTop: 6, color: colors.tertiaryLabel }}>{agent.owner}’s agent</Text> : null}

      {group ? (
        <Segmented
          style={{ marginTop: 24 }}
          label="Who’s on the call"
          options={[['one', 'One agent'], ['group', 'Group']]}
          value={grouped ? 'group' : 'one'}
          onChange={(v) => group.onSwitch(v === 'group')}
        />
      ) : null}

      {mine.length > 0 && shared.length > 0 ? (
        <View style={{ flexDirection: 'row', marginTop: group ? 12 : 24, padding: 3, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }} accessibilityRole="tablist">
          {(['mine', 'shared'] as const).map((t) => (
            <Pressable
              key={t}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === t }}
              onPress={() => {
                void Haptics.selectionAsync();
                setTab(t);
                if (grouped) return;
                const first = (t === 'mine' ? mine : shared)[0];
                if (first && !(t === 'mine' ? mine : shared).some((a) => a.id === agentId)) onPick(first.id);
              }}
              style={{ paddingHorizontal: 18, paddingVertical: 7, borderRadius: 9, borderCurve: 'continuous', backgroundColor: tab === t ? colors.card : 'transparent' }}
            >
              <Text style={{ ...type.caption, fontWeight: '600', color: tab === t ? colors.label : colors.secondaryLabel }}>{t === 'mine' ? 'Mine' : `Shared · ${shared.length}`}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}

      {grouped || shown.length > 1 || shared.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 16 }} accessibilityRole={grouped ? undefined : 'radiogroup'} accessibilityLabel={grouped ? 'Agents on the call' : undefined}>
          {shown.map((a) => {
            const on = grouped ? group.members.includes(a.id) : a.id === agentId;
            return (
              <Pressable
                key={a.id}
                accessibilityRole={grouped ? 'checkbox' : 'radio'}
                accessibilityState={grouped ? { checked: on } : { selected: on }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  if (grouped) group.onToggle(a.id);
                  else onPick(a.id);
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingLeft: 6, paddingRight: 14, paddingVertical: 6, borderRadius: 999, backgroundColor: on ? colors.accent : colors.secondaryBackground }}
              >
                {/* Each agent is its orb here too (2026-12-12, desktop #1609's huddle picker). */}
                <Avatar id={a.id} name={a.name} size={22} agent />
                <Text style={{ ...type.caption, fontSize: 15, fontWeight: '600', color: on ? colors.onAccent : colors.label }}>{a.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {grouped ? null : (
        <Pressable onPress={pickVoice} accessibilityRole="button" accessibilityLabel={`Voice: ${title(voice)}`} hitSlop={8} style={{ marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ ...type.body, color: colors.secondaryLabel }}>Voice</Text>
          <Text style={{ ...type.bodyStrong, color: colors.label }}>{title(voice)}</Text>
          <Text style={{ ...type.body, color: colors.tertiaryLabel }}>›</Text>
        </Pressable>
      )}

      <View style={{ alignSelf: 'stretch', marginTop: 28, alignItems: 'center', minHeight: 56 }}>
        {available === true ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canStart }}
            disabled={!canStart}
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onStart();
            }}
            // Ink, not green (2026-12-16, Gagan: "more premium"): the app's
            // own black pill (white in dark mode), headphones (2026-12-17, as the
            // header button), a soft lift.
            style={({ pressed }) => ({
              height: 56, alignSelf: 'stretch', maxWidth: 340, width: '100%', borderRadius: 28, borderCurve: 'continuous',
              flexDirection: 'row', gap: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.label,
              boxShadow: colors.isDark ? undefined : '0 8px 24px rgba(0, 0, 0, 0.18)',
              opacity: !canStart ? 0.4 : pressed ? 0.9 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
            })}
          >
            <Image source="sf:headphones" style={{ width: 18, height: 18 }} tintColor={colors.background} />
            <Text style={{ fontSize: 17, fontWeight: '600', letterSpacing: 0.2, color: colors.background }}>Start huddle</Text>
          </Pressable>
        ) : available === null ? (
          <Pulse style={{ alignSelf: 'stretch', alignItems: 'center' }}><Bone width="100%" height={56} radius={28} style={{ maxWidth: 340 }} /></Pulse>
        ) : (
          <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center', maxWidth: 300 }}>{available}</Text>
        )}
      </View>
    </ScrollView>
  );
}

/** A two-way switch in the start screen's own look, as the Mine / Shared tabs. */
function Segmented<T extends string>({ label, options, value, onChange, style }: { label: string; options: Array<[T, string]>; value: T; onChange: (v: T) => void; style?: object }) {
  const colors = useColors();
  return (
    <View style={[{ flexDirection: 'row', padding: 3, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }, style]} accessibilityRole="tablist" accessibilityLabel={label}>
      {options.map(([v, text]) => (
        <Pressable
          key={v}
          accessibilityRole="tab"
          accessibilityState={{ selected: value === v }}
          onPress={() => {
            if (value === v) return;
            void Haptics.selectionAsync();
            onChange(v);
          }}
          style={{ paddingHorizontal: 18, paddingVertical: 7, borderRadius: 9, borderCurve: 'continuous', backgroundColor: value === v ? colors.card : 'transparent' }}
        >
          <Text style={{ ...type.caption, fontWeight: '600', color: value === v ? colors.label : colors.secondaryLabel }}>{text}</Text>
        </Pressable>
      ))}
    </View>
  );
}
