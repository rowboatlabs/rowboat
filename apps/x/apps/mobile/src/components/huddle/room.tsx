import { useEffect, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { agentTint } from '@x/spaces-client/dist/huddle-orb-tint.js';

import { Avatar } from '@/components/avatar';
import { HuddleOrb, type OrbMode } from '@/components/huddle/orb';
import { Image } from '@/components/sf-image';
import type { HuddleSelf } from '@/lib/huddle/setup';
import type { HuddleStatus } from '@/lib/huddle/use-huddle-call';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Everyone on a group huddle as a tile (2026-12-22, #1798), the desktop's Room in huddle-stage.tsx since
// #1724 (Gagan: "a Google Meet kind of UI … I want to see each agent speaking with each other"): the
// agents and the person, two to a row. Whoever is talking is lit with their orb's colour; an agent with
// a question out says it is checking; tapping an agent makes it the one talked to next. Only the tile
// that is talking or thinking runs its orb live: five live orbs at once would cost the phone what one
// does on the call screen five times over (orb.tsx, 2026-12-14); the rest hold their last frame.

const silent = () => 0;
const tintOf = (id: string, alpha = 1) => `rgba(${agentTint(id).silk.map((c) => Math.round(c * 255)).join(', ')}, ${alpha})`;

export function HuddleRoom({ members, focus, talking, onFocus, self, status, started, muted, interim, checking, level, micLevel }: {
  members: ReadonlyArray<{ id: string; name: string }>;
  focus: string | undefined;
  talking: string | null;
  onFocus: (id: string) => void;
  self: HuddleSelf | undefined;
  status: HuddleStatus;
  started: boolean;
  muted: boolean;
  /** Their words as they are heard: their tile is lit while there are some. */
  interim: string;
  /** The names of the agents with a question out. */
  checking: readonly string[];
  level: () => number;
  micLevel: () => number;
}) {
  const colors = useColors();
  const tiles = members.length + 1;
  // Smaller tiles for a fuller room, so the words under it keep their room.
  const height = tiles > 4 ? 112 : 148;
  const orb = tiles > 4 ? 120 : 156;
  const face = tiles > 4 ? 60 : 80;
  const youTalk = interim !== '';
  return (
    <View accessibilityLabel="On the call" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16 }}>
      {members.map((m) => {
        const speaks = status === 'speaking' && talking === m.id;
        const looking = checking.includes(m.name);
        const mode: OrbMode = status === 'starting' ? 'connecting' : speaks ? 'speaking' : looking || (status === 'thinking' && focus === m.id) ? 'thinking' : 'listening';
        return (
          <Pressable
            key={m.id}
            accessibilityRole="button"
            accessibilityLabel={`${m.name}${speaks ? ', speaking' : looking ? ', checking something' : ''}`}
            accessibilityHint={`Talk to ${m.name} next`}
            accessibilityState={{ selected: focus === m.id, disabled: !started }}
            disabled={!started}
            onPress={() => {
              void Haptics.selectionAsync();
              onFocus(m.id);
            }}
            style={({ pressed }) => ({
              flexBasis: '48%', flexGrow: 1, height, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden',
              alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground,
              borderWidth: 2, borderColor: speaks ? tintOf(m.id) : 'transparent', opacity: pressed ? 0.85 : 1,
            })}
          >
            <HuddleOrb id={m.id} size={orb} mode={mode} level={speaks ? level : silent} active={speaks || mode === 'thinking' || mode === 'connecting'} style={{ marginTop: -14 }} />
            <View style={{ position: 'absolute', left: 12, right: 12, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <Text numberOfLines={1} style={{ ...type.caption, flexShrink: 1, fontWeight: speaks || focus === m.id ? '600' : '400', color: speaks || focus === m.id ? colors.label : colors.secondaryLabel }}>{m.name}</Text>
              {looking ? <Text style={{ ...type.caption, color: colors.secondaryLabel }}>· checking</Text> : null}
            </View>
          </Pressable>
        );
      })}
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`You${muted ? ', muted' : youTalk ? ', speaking' : ''}`}
        style={{
          flexBasis: '48%', flexGrow: 1, height, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden',
          alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground,
          borderWidth: 2, borderColor: youTalk ? colors.label : 'transparent',
        }}
      >
        <View style={{ width: face, height: face, marginTop: -14, alignItems: 'center', justifyContent: 'center' }}>
          {!muted && started && status !== 'speaking' ? <VoiceRing size={face} level={micLevel} /> : null}
          <View style={{ opacity: muted ? 0.6 : 1 }}>
            <Avatar id={self?.id ?? 'you'} name={self?.name ?? 'You'} size={face} agent={false} {...(self?.avatarUrl ? { url: self.avatarUrl } : {})} />
          </View>
        </View>
        <View style={{ position: 'absolute', left: 12, right: 12, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {muted ? <Image source="sf:mic.slash.fill" style={{ width: 12, height: 12 }} tintColor={colors.label} /> : null}
          <Text style={{ ...type.caption, fontWeight: youTalk ? '600' : '400', color: youTalk ? colors.label : colors.secondaryLabel }}>You</Text>
        </View>
      </View>
    </View>
  );
}

/** Moves with their voice, so they see they are heard before any words come back. */
function VoiceRing({ size, level }: { size: number; level: () => number }) {
  const colors = useColors();
  const [scale] = useState(() => new Animated.Value(1));
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    let shown = 0;
    const timer = setInterval(() => {
      shown += (level() - shown) * 0.35;
      scale.setValue(1 + Math.min(0.28, shown * 0.4));
      opacity.setValue(Math.min(0.3, shown * 1.5));
    }, 50);
    return () => clearInterval(timer);
  }, [level, scale, opacity]);
  return <Animated.View style={{ position: 'absolute', width: size, height: size, borderRadius: size / 2, backgroundColor: colors.label, opacity, transform: [{ scale }] }} />;
}
