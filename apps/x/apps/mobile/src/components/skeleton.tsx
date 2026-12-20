import { useEffect, type ReactNode } from 'react';
import { View, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { useColors } from '@/theme/colors';

// Skeleton loading states: a screen that is loading shows the shape of what is
// coming (rows, messages, lines) instead of a lone spinner, so the layout does
// not jump when the content lands. The bones are plain Views; one Pulse per
// skeleton breathes them together. Reduced Motion holds them still.

/** Breathes its children's opacity, all bones in step. Announced once as loading. */
export function Pulse({ children, style, still = false }: { children: ReactNode; style?: StyleProp<ViewStyle>; still?: boolean }) {
  const reduced = useReducedMotion();
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (reduced || still) return;
    opacity.value = withRepeat(withTiming(0.45, { duration: 800, easing: Easing.inOut(Easing.ease) }), -1, true);
  }, [reduced, still, opacity]);
  const animated = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      pointerEvents="none"
      style={[animated, style]}
    >
      {children}
    </Animated.View>
  );
}

/** One placeholder shape. Put it inside a Pulse. */
export function Bone({ width = '100%', height = 12, radius = 6, style }: { width?: DimensionValue; height?: number; radius?: number; style?: StyleProp<ViewStyle> }) {
  const colors = useColors();
  return <View style={[{ width, height, borderRadius: radius, borderCurve: 'continuous', backgroundColor: colors.isDark ? 'rgba(255,244,225,0.09)' : 'rgba(66,56,40,0.09)' }, style]} />;
}

// Widths cycle so a list of bones reads as text, not as a barcode.
const WIDTHS: DimensionValue[] = ['62%', '44%', '78%', '53%', '70%', '38%'];
const width = (i: number) => WIDTHS[i % WIDTHS.length];

/**
 * A grouped card of rows (the Group/Card shape): a leading glyph or avatar,
 * a title line, optionally a caption line.
 */
export function SkeletonRows({ count = 5, leading = 'glyph', subtitle = false, card = true, label = false, style }: {
  count?: number;
  /** 'avatar' for people and DMs, 'glyph' for spaces and files, 'none' for plain rows. */
  leading?: 'glyph' | 'avatar' | 'none';
  subtitle?: boolean;
  /** false: rows sit on the screen's ground (a plain list), not in a card. */
  card?: boolean;
  /** A section-label bone above the card. */
  label?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const colors = useColors();
  return (
    <Pulse style={[{ gap: 6 }, style]}>
      {label ? <Bone width={84} height={10} style={{ marginHorizontal: 16, marginBottom: 2 }} /> : null}
      <View style={card ? { borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card } : undefined}>
        {Array.from({ length: count }, (_, i) => (
          <View key={i}>
            {i === 0 || !card ? null : <View style={{ height: 0.5, marginLeft: leading === 'none' ? 14 : 54, backgroundColor: colors.separator }} />}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: subtitle ? 60 : 46, paddingHorizontal: 14 }}>
              {leading === 'avatar' ? <Bone width={28} height={28} radius={14} /> : leading === 'glyph' ? <Bone width={28} height={18} radius={5} /> : null}
              <View style={{ flex: 1, gap: 7 }}>
                <Bone width={width(i)} height={12} />
                {subtitle ? <Bone width={width(i + 3)} height={9} /> : null}
              </View>
            </View>
          </View>
        ))}
      </View>
    </Pulse>
  );
}

/** A conversation loading: avatar, name, a line or two of message — a space, DM or thread. */
/**
 * `still` for one that stays mounted off screen, as a list's "more above"
 * header: a pulse runs a frame callback on the UI thread for as long as it is
 * mounted, which was ~8% of the main thread while scrolling a channel
 * (2026-12-20, #1449, sampled on a simulator).
 */
export function SkeletonMessages({ count = 6, style, still = false }: { count?: number; style?: StyleProp<ViewStyle>; still?: boolean }) {
  return (
    <Pulse still={still} style={[{ paddingVertical: 8 }, style]}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 8 }}>
          <Bone width={34} height={34} radius={9} />
          <View style={{ flex: 1, gap: 8, paddingTop: 2 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Bone width={i % 2 ? 72 : 96} height={11} />
              <Bone width={36} height={11} />
            </View>
            <Bone width={width(i + 2)} height={11} />
            {i % 3 !== 1 ? <Bone width={width(i + 4)} height={11} /> : null}
          </View>
        </View>
      ))}
    </Pulse>
  );
}

/** A page of prose loading (a note, a file, a manual): a title bone and lines. */
export function SkeletonLines({ lines = 6, title = false, style }: { lines?: number; title?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Pulse style={[{ gap: 10 }, style]}>
      {title ? <Bone width="55%" height={20} radius={7} style={{ marginBottom: 6 }} /> : null}
      {Array.from({ length: lines }, (_, i) => (
        <Bone key={i} width={i === lines - 1 ? '40%' : i % 3 === 2 ? '84%' : '100%'} height={11} />
      ))}
    </Pulse>
  );
}

/** A detail screen loading (an agent, a task, a member): a header block over grouped rows. */
export function SkeletonDetail({ avatar = false, style }: { avatar?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ gap: 24 }, style]}>
      <Pulse style={{ alignItems: avatar ? 'center' : 'flex-start', gap: 10 }}>
        {avatar ? <Bone width={72} height={72} radius={36} style={{ marginBottom: 4 }} /> : null}
        <Bone width={avatar ? '50%' : '60%'} height={20} radius={7} />
        <Bone width={avatar ? '34%' : '42%'} height={11} />
      </Pulse>
      <SkeletonRows count={3} />
      <SkeletonRows count={2} leading="none" />
    </View>
  );
}

/** A whole screen waiting (auth, pairing, a link): rows on the ground, not a centred spinner. */
export function SkeletonScreen({ style }: { style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flex: 1, paddingHorizontal: 16, paddingTop: 16, gap: 24 }, style]}>
      <SkeletonRows count={1} subtitle />
      <SkeletonRows count={4} label />
      <SkeletonRows count={3} leading="avatar" label />
    </View>
  );
}
