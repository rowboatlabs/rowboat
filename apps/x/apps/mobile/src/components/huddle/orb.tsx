import { useEffect } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';
import Svg, { Circle, Defs, RadialGradient, Stop } from 'react-native-svg';

import { hueOf } from '@/components/avatar';
import { useColors } from '@/theme/colors';

// The agent in a huddle on the phone (2026-12-12): the desktop's orb
// (lib/huddle-orb.ts, a WebGL shader) as layered glass in the agent's own hue
// from the avatar palette. It breathes while the call connects, swells with
// whoever is talking, and holds still under Reduce Motion.

export type OrbMode = 'still' | 'breathing' | 'live';

// One breath every 1.8 s, as on the desktop.
const BREATH_MS = 900;
const LEVEL_MS = 80;

export function HuddleOrb({ id, size, mode = 'still', level }: { id: string; size: number; mode?: OrbMode; level?: () => number }) {
  const colors = useColors();
  const hue = hueOf(id);
  const breath = useSharedValue(0);
  const loud = useSharedValue(0);

  useEffect(() => {
    let reduce = false;
    let cancelled = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((on) => {
      reduce = on;
      if (cancelled || on || mode !== 'breathing') return;
      breath.value = withRepeat(withSequence(withTiming(1, { duration: BREATH_MS, easing: Easing.inOut(Easing.sin) }), withTiming(0, { duration: BREATH_MS, easing: Easing.inOut(Easing.sin) })), -1);
    });
    if (mode !== 'breathing') {
      cancelAnimation(breath);
      breath.value = withTiming(0, { duration: 300 });
    }
    if (mode !== 'live' || !level) {
      loud.value = withTiming(0, { duration: 300 });
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => {
      if (reduce) return;
      // Eased, so the orb follows the voice rather than every syllable.
      loud.value = withSpring(Math.min(1, level()), { damping: 14, stiffness: 120 });
    }, LEVEL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [mode, level, breath, loud]);

  const body = useAnimatedStyle(() => ({ transform: [{ scale: 1 + breath.value * 0.035 + loud.value * 0.12 }] }));
  const glow = useAnimatedStyle(() => ({ opacity: 0.35 + breath.value * 0.25 + loud.value * 0.5, transform: [{ scale: 1.05 + breath.value * 0.08 + loud.value * 0.25 }] }));

  const deep = colors.isDark ? `hsl(${hue}, 55%, 22%)` : `hsl(${hue}, 60%, 46%)`;
  const mid = colors.isDark ? `hsl(${hue}, 70%, 48%)` : `hsl(${hue}, 75%, 66%)`;
  const light = colors.isDark ? `hsl(${hue}, 90%, 78%)` : `hsl(${hue}, 95%, 90%)`;
  const r = size / 2;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Animated.View style={[{ position: 'absolute', width: size, height: size }, glow]}>
        <Svg width={size} height={size}>
          <Defs>
            <RadialGradient id="glow" cx="50%" cy="50%" r="50%">
              <Stop offset="0.55" stopColor={mid} stopOpacity={0.55} />
              <Stop offset="1" stopColor={mid} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={r} cy={r} r={r} fill="url(#glow)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[{ width: size * 0.78, height: size * 0.78 }, body]}>
        <Svg width={size * 0.78} height={size * 0.78} viewBox="0 0 100 100">
          <Defs>
            <RadialGradient id="silk" cx="38%" cy="32%" r="75%">
              <Stop offset="0" stopColor={light} />
              <Stop offset="0.45" stopColor={mid} />
              <Stop offset="1" stopColor={deep} />
            </RadialGradient>
            <RadialGradient id="shine" cx="35%" cy="22%" r="35%">
              <Stop offset="0" stopColor="#ffffff" stopOpacity={0.55} />
              <Stop offset="1" stopColor="#ffffff" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={50} cy={50} r={50} fill="url(#silk)" />
          <Circle cx={50} cy={50} r={50} fill="url(#shine)" />
        </Svg>
      </Animated.View>
    </View>
  );
}
