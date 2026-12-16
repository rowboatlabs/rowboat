import { useState } from 'react';
import { ActionSheetIOS, Pressable, ScrollView, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { LIVE_VOICES, VOICE_NOTES, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { HuddleOrb } from '@/components/huddle/orb';
import type { HuddlePick } from '@/lib/huddle/setup';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { Bone, Pulse } from '@/components/skeleton';

// A huddle's start screen on the phone (2026-12-12): the desktop's lobby
// (huddle-window.tsx). Pick who to talk to (Mine and Shared, as on the
// desktop) and the voice, then Start. Nothing on screen names the voice's
// model (2026-12-02).

const title = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export function HuddleStartView({ mine, shared, agentId, onPick, voice, defaultVoice, onVoice, available, onStart }: {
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
}) {
  const colors = useColors();
  const [tab, setTab] = useState<'mine' | 'shared'>(() => (mine.some((a) => a.id === agentId) || shared.length === 0 ? 'mine' : 'shared'));
  const shown = tab === 'mine' ? mine : shared;
  const agent = [...mine, ...shared].find((a) => a.id === agentId);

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
      {/* At rest, as the desktop's lobby shows it (huddle-window.tsx). */}
      <HuddleOrb id={agentId} size={264} style={{ marginVertical: -22 }} />
      <Text style={{ marginTop: 8, fontSize: 30, fontWeight: '700', letterSpacing: -0.6, color: colors.label, textAlign: 'center' }} accessibilityRole="header">
        Huddle with {agent?.name ?? 'your agent'}
      </Text>
      <Text style={{ ...type.body, marginTop: 8, maxWidth: 280, lineHeight: 22, color: colors.secondaryLabel, textAlign: 'center' }}>
        Talk through your day. Nothing starts until you approve it.
      </Text>
      {agent?.owner ? <Text style={{ ...type.caption, marginTop: 6, color: colors.tertiaryLabel }}>{agent.owner}’s agent</Text> : null}

      {mine.length > 0 && shared.length > 0 ? (
        <View style={{ flexDirection: 'row', marginTop: 24, padding: 3, borderRadius: 12, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }} accessibilityRole="tablist">
          {(['mine', 'shared'] as const).map((t) => (
            <Pressable
              key={t}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === t }}
              onPress={() => {
                void Haptics.selectionAsync();
                setTab(t);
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

      {shown.length > 1 || shared.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 16 }} accessibilityRole="radiogroup">
          {shown.map((a) => {
            const on = a.id === agentId;
            return (
              <Pressable
                key={a.id}
                accessibilityRole="radio"
                accessibilityState={{ selected: on }}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onPick(a.id);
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

      <Pressable onPress={pickVoice} accessibilityRole="button" accessibilityLabel={`Voice: ${title(voice)}`} hitSlop={8} style={{ marginTop: 20, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={{ ...type.body, color: colors.secondaryLabel }}>Voice</Text>
        <Text style={{ ...type.bodyStrong, color: colors.label }}>{title(voice)}</Text>
        <Text style={{ ...type.body, color: colors.tertiaryLabel }}>›</Text>
      </Pressable>

      <View style={{ alignSelf: 'stretch', marginTop: 28, alignItems: 'center', minHeight: 56 }}>
        {available === true ? (
          <Pressable
            accessibilityRole="button"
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
              opacity: pressed ? 0.9 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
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
