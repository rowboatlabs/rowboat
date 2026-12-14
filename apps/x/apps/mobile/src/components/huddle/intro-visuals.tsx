import { useEffect, useState } from 'react';
import { AccessibilityInfo, Text, View } from 'react-native';
import Animated, {
  Easing,
  Extrapolation,
  cancelAnimation,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, RadialGradient, Stop } from 'react-native-svg';
import { ORB_TINTS } from '@x/spaces-client/dist/huddle-orb-tint.js';

import { ORB_PICTURES } from '@/components/orb-pictures';
import { Image } from '@/components/sf-image';
import { useColors, type Colors } from '@/theme/colors';

// The pictures of a first huddle's intro (2026-12-14, huddle onboarding). Everything moves on the UI
// thread: each loop is one Reanimated timing that the styles read, so no JS runs per frame and
// nothing is a live shader. The orb is the desktop shader's own still (assets/orbs, #1672), in
// Rowboat's metal (amethyst, orbTintIndex of the manager's id), so the intro's orb is the one the
// start screen shows when there is a team. Under Reduce Motion each is one still frame.

/** Reduce Motion, followed live: Reanimated's hook reads it once, at launch. */
export function useReduceMotion(): boolean {
  const initial = useReducedMotion();
  const [reduce, setReduce] = useState(initial);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

const METAL = 11; // amethyst
const tintRgb = (c: readonly [number, number, number], alpha: number) => `rgba(${c.map((v) => Math.round(v * 255)).join(', ')}, ${alpha})`;

// ---------------------------------------------------------------------------------------------
// Step 1: the voice. The orb breathes and sways a little, as if listening, while rings of sound
// leave its edge.

const RIPPLES = 3;
const RIPPLE_MS = 2700;

export function VoiceVisual({ size = 168, reduce }: { size?: number; reduce: boolean }) {
  const colors = useColors();
  const tint = ORB_TINTS[METAL]!;
  const ring = colors.isDark ? tintRgb(tint.silk, 0.55) : tintRgb(tint.drift, 0.45);
  const glow = colors.isDark ? tintRgb(tint.silk, 0.32) : tintRgb(tint.silk, 0.26);
  const picture = ORB_PICTURES[METAL]![colors.isDark ? 'dark' : 'light'].lg;

  const breath = useSharedValue(reduce ? 0.5 : 0);
  const sway = useSharedValue(0);
  useEffect(() => {
    if (reduce) {
      cancelAnimation(breath);
      cancelAnimation(sway);
      breath.value = 0.5;
      sway.value = 0;
      return;
    }
    // One breath every 1.8 s, as the call's orb breathes (components/huddle/orb.tsx).
    breath.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.sin) }), -1, true);
    sway.value = withRepeat(withSequence(withTiming(1, { duration: 3200, easing: Easing.inOut(Easing.sin) }), withTiming(-1, { duration: 6400, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: 3200, easing: Easing.inOut(Easing.sin) })), -1);
    return () => {
      cancelAnimation(breath);
      cancelAnimation(sway);
    };
  }, [reduce, breath, sway]);

  const orbStyle = useAnimatedStyle(() => ({ transform: [{ scale: 1 + breath.value * 0.03 }, { rotate: `${sway.value * 7}deg` }] }));
  const glowStyle = useAnimatedStyle(() => ({ opacity: 0.7 + breath.value * 0.3, transform: [{ scale: 1 + breath.value * 0.06 }] }));
  const box = size * 1.7;

  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[{ position: 'absolute', width: box, height: box }, glowStyle]}>
        <Svg width={box} height={box}>
          <Defs>
            <RadialGradient id="intro-glow" cx="50%" cy="50%" r="50%">
              <Stop offset="0.3" stopColor={glow} stopOpacity={1} />
              <Stop offset="1" stopColor={glow} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={box / 2} cy={box / 2} r={box / 2} fill="url(#intro-glow)" />
        </Svg>
      </Animated.View>
      {Array.from({ length: RIPPLES }, (_, i) => (
        <Ripple key={i} index={i} size={size} color={ring} reduce={reduce} />
      ))}
      <Animated.View style={[{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden' }, orbStyle]}>
        <Image source={picture} style={{ width: size, height: size }} contentFit="cover" accessibilityIgnoresInvertColors />
      </Animated.View>
    </View>
  );
}

function Ripple({ index, size, color, reduce }: { index: number; size: number; color: string; reduce: boolean }) {
  // A still frame spreads the rings out, as a moment of the loop would.
  const still = (index + 0.5) / RIPPLES;
  const p = useSharedValue(reduce ? still : 0);
  useEffect(() => {
    if (reduce) {
      cancelAnimation(p);
      p.value = still;
      return;
    }
    p.value = 0;
    p.value = withDelay((index * RIPPLE_MS) / RIPPLES, withRepeat(withTiming(1, { duration: RIPPLE_MS, easing: Easing.out(Easing.quad) }), -1));
    return () => cancelAnimation(p);
  }, [reduce, index, still, p]);
  const style = useAnimatedStyle(() => ({
    opacity: interpolate(p.value, [0, 0.12, 1], [0, 1, 0], Extrapolation.CLAMP),
    transform: [{ scale: 1 + p.value * 0.62 }],
  }));
  return <Animated.View style={[{ position: 'absolute', width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: color }, style]} />;
}

// ---------------------------------------------------------------------------------------------
// Step 2: action. A call in one card: you say a thing, it becomes a task on the list; you ask the
// agent, the question goes to it; then the list is approved and posted to the space. One timeline
// `t` (0 to 1) drives every piece; each piece reads its own stretch of it.

const LOOP_MS = 9500;
/** Where a still frame stops: everything shown, and posted. */
const STILL = 0.9;
const AGENT = 'Atlas';
const AGENT_METAL = 7; // sapphire: a coding agent beside Rowboat's amethyst

const LINE_1 = ['Let’s', 'fix', 'the', 'Safari', 'login', 'bug', 'today.'];
const LINE_2 = ['what', 'shipped', 'yesterday?'];

/** 0 before `a`, 1 after `b`, eased between. */
function seg(t: number, a: number, b: number) {
  'worklet';
  const x = interpolate(t, [a, b], [0, 1], Extrapolation.CLAMP);
  return x * x * (3 - 2 * x);
}

/** Everything but the frame fades out at the loop's end, so it starts again from nothing. */
function out(t: number) {
  'worklet';
  return 1 - seg(t, 0.94, 0.995);
}

export function ActionVisual({ width, active, reduce }: { width: number; active: boolean; reduce: boolean }) {
  const colors = useColors();
  const t = useSharedValue(reduce ? STILL : 0);
  const bars = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(t);
    cancelAnimation(bars);
    if (reduce) {
      t.value = STILL;
      bars.value = 0.5;
      return;
    }
    if (!active) {
      t.value = 0;
      return;
    }
    t.value = 0;
    t.value = withRepeat(withTiming(1, { duration: LOOP_MS, easing: Easing.linear }), -1);
    bars.value = withRepeat(withTiming(1, { duration: 420, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => {
      cancelAnimation(t);
      cancelAnimation(bars);
    };
  }, [active, reduce, t, bars]);

  const tiny = ORB_PICTURES[AGENT_METAL]![colors.isDark ? 'dark' : 'light'].sm;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width, padding: 16, gap: 12, borderRadius: 24, borderCurve: 'continuous',
        backgroundColor: colors.isDark ? colors.secondaryBackground : '#ffffff',
        borderWidth: colors.isDark ? 0 : 0.5, borderColor: colors.separator,
        shadowColor: '#000', shadowOpacity: colors.isDark ? 0 : 0.08, shadowRadius: 18, shadowOffset: { width: 0, height: 8 },
      }}
    >
      {/* The call: the agent, and that it is live. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Image source={tiny} style={{ width: 24, height: 24, borderRadius: 12 }} contentFit="cover" />
        <Text allowFontScaling={false} style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>{AGENT}</Text>
        <View style={{ flex: 1 }} />
        <LiveBars bars={bars} colors={colors} />
        <Text allowFontScaling={false} style={{ fontSize: 13, fontWeight: '600', color: colors.success, fontVariant: ['tabular-nums'] }}>Live</Text>
      </View>

      <Words t={t} words={LINE_1} from={0.03} to={0.15} colors={colors} />
      <TaskRow t={t} colors={colors} />
      <Words t={t} words={LINE_2} from={0.33} to={0.41} colors={colors} badge={`@${AGENT}`} />
      <AskRow t={t} colors={colors} />
      <PostButton t={t} colors={colors} />
    </View>
  );
}

function LiveBars({ bars, colors }: { bars: SharedValue<number>; colors: Colors }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 14, marginRight: 2 }}>
      {[0.55, 1, 0.7].map((h, i) => (
        <Bar key={i} bars={bars} weight={h} flip={i === 1} color={colors.success} />
      ))}
    </View>
  );
}

function Bar({ bars, weight, flip, color }: { bars: SharedValue<number>; weight: number; flip: boolean; color: string }) {
  const style = useAnimatedStyle(() => {
    const v = flip ? 1 - bars.value : bars.value;
    return { height: 4 + 10 * weight * (0.35 + 0.65 * v) };
  });
  return <Animated.View style={[{ width: 3, borderRadius: 1.5, backgroundColor: color }, style]} />;
}

/** A line of the live transcript, as you say it: word by word. */
function Words({ t, words, from, to, colors, badge }: { t: SharedValue<number>; words: string[]; from: number; to: number; colors: Colors; badge?: string }) {
  const n = words.length + (badge ? 1 : 0);
  const step = (to - from) / n;
  const all = badge ? [badge, ...words] : words;
  // Who is talking shows as they start to.
  const who = useAnimatedStyle(() => ({ opacity: seg(t.value, from - step, from + step) * out(t.value) }));
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
      <Animated.Text allowFontScaling={false} style={[{ fontSize: 12, fontWeight: '600', color: colors.tertiaryLabel, width: 28, marginTop: 3 }, who]}>You</Animated.Text>
      <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, rowGap: 2 }}>
        {all.map((w, i) => (
          <Word key={i} t={t} a={from + i * step} b={from + (i + 1.6) * step} colors={colors} badge={!!badge && i === 0}>
            {w}
          </Word>
        ))}
      </View>
    </View>
  );
}

function Word({ t, a, b, colors, badge, children }: { t: SharedValue<number>; a: number; b: number; colors: Colors; badge: boolean; children: string }) {
  const style = useAnimatedStyle(() => {
    const v = seg(t.value, a, b) * out(t.value);
    return { opacity: v, transform: [{ translateY: (1 - seg(t.value, a, b)) * 4 }] };
  });
  return (
    <Animated.View style={[badge ? { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.isDark ? 'rgba(90,140,255,0.22)' : 'rgba(40,90,220,0.10)' } : null, style]}>
      <Text allowFontScaling={false} style={{ fontSize: 16, lineHeight: 21, color: badge ? (colors.isDark ? '#9cb8ff' : '#2b5bd7') : colors.label, fontWeight: badge ? '600' : '400' }}>{children}</Text>
    </Animated.View>
  );
}

/** What you said, on the call's list: a task, ticked as it lands. */
function TaskRow({ t, colors }: { t: SharedValue<number>; colors: Colors }) {
  const row = useAnimatedStyle(() => {
    const v = seg(t.value, 0.17, 0.23);
    return { opacity: v * out(t.value), transform: [{ translateY: (1 - v) * 10 }, { scale: 0.96 + v * 0.04 }] };
  });
  const tick = useAnimatedStyle(() => {
    const v = seg(t.value, 0.22, 0.27);
    return { transform: [{ scale: interpolate(v, [0, 0.6, 1], [0.2, 1.18, 1]) }], opacity: v };
  });
  const label = useAnimatedStyle(() => ({ opacity: seg(t.value, 0.24, 0.29) }));
  return (
    <Animated.View style={[{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.isDark ? '#2e2c28' : colors.secondaryBackground }, row]}>
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.success, alignItems: 'center', justifyContent: 'center' }}>
        <Animated.View style={[{ position: 'absolute', width: 22, height: 22, borderRadius: 11, backgroundColor: colors.success, alignItems: 'center', justifyContent: 'center' }, tick]}>
          <Image source="sf:checkmark" style={{ width: 11, height: 11 }} tintColor="#ffffff" />
        </Animated.View>
      </View>
      <View style={{ flex: 1 }}>
        <Animated.Text allowFontScaling={false} style={[{ fontSize: 11, fontWeight: '600', color: colors.success, letterSpacing: 0.2 }, label]}>Task added</Animated.Text>
        <Text allowFontScaling={false} numberOfLines={1} style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Fix the Safari login bug</Text>
      </View>
      <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: colors.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)' }}>
        <Text allowFontScaling={false} style={{ fontSize: 11, fontWeight: '700', color: colors.secondaryLabel }}>PR</Text>
      </View>
    </Animated.View>
  );
}

/** A question for the agent, sent to it while the talk goes on. */
function AskRow({ t, colors }: { t: SharedValue<number>; colors: Colors }) {
  const row = useAnimatedStyle(() => {
    const v = seg(t.value, 0.44, 0.5);
    return { opacity: v * out(t.value), transform: [{ translateY: (1 - v) * 10 }] };
  });
  return (
    <Animated.View style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 }, row]}>
      <Image source="sf:arrow.up.forward.circle.fill" style={{ width: 18, height: 18 }} tintColor={colors.isDark ? '#9cb8ff' : '#2b5bd7'} />
      <Text allowFontScaling={false} style={{ fontSize: 14, color: colors.secondaryLabel }}>Asked {AGENT}</Text>
      {[0, 1, 2].map((i) => (
        <Dot key={i} t={t} i={i} color={colors.tertiaryLabel} />
      ))}
    </Animated.View>
  );
}

function Dot({ t, i, color }: { t: SharedValue<number>; i: number; color: string }) {
  // Working on it: three dots that pulse in turn, read off the same timeline.
  const style = useAnimatedStyle(() => {
    const phase = (t.value * LOOP_MS) / 900 - i / 3;
    return { opacity: 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(phase * Math.PI * 2)) };
  });
  return <Animated.View style={[{ width: 4, height: 4, borderRadius: 2, backgroundColor: color }, style]} />;
}

/** The review, in one button: approved, then posted to the space. */
function PostButton({ t, colors }: { t: SharedValue<number>; colors: Colors }) {
  const wrap = useAnimatedStyle(() => {
    const v = seg(t.value, 0.58, 0.64);
    const press = seg(t.value, 0.68, 0.7) - seg(t.value, 0.7, 0.73);
    return {
      opacity: v * out(t.value),
      transform: [{ translateY: (1 - v) * 10 }, { scale: 1 - press * 0.05 }],
      backgroundColor: interpolateColor(seg(t.value, 0.71, 0.76), [0, 1], [colors.accent, colors.success]),
    };
  });
  const before = useAnimatedStyle(() => {
    const v = seg(t.value, 0.71, 0.74);
    return { opacity: 1 - v, transform: [{ translateY: -v * 8 }] };
  });
  const after = useAnimatedStyle(() => {
    const v = seg(t.value, 0.73, 0.78);
    return { opacity: v, transform: [{ translateY: (1 - v) * 8 }] };
  });
  return (
    <Animated.View style={[{ height: 42, marginTop: 2, borderRadius: 21, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }, wrap]}>
      <Animated.Text allowFontScaling={false} style={[{ position: 'absolute', fontSize: 15, fontWeight: '600', color: colors.onAccent }, before]}>Approve 1 task</Animated.Text>
      <Animated.View style={[{ position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 6 }, after]}>
        <Image source="sf:checkmark.circle.fill" style={{ width: 16, height: 16 }} tintColor="#ffffff" />
        <Text allowFontScaling={false} style={{ fontSize: 15, fontWeight: '600', color: '#ffffff' }}>Posted to the space</Text>
      </Animated.View>
    </Animated.View>
  );
}
