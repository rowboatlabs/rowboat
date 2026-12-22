import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, Text, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import Animated, { Extrapolation, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ActionVisual, VoiceVisual } from '@/components/huddle/intro-visuals';
import { useReduceMotion } from '@/components/huddle/reduce-motion';
import { markHuddleOnboardingSeen } from '@/lib/huddle/intro';
import { useColors } from '@/theme/colors';

// A first huddle's intro (2026-12-14, huddle onboarding): two steps in a sheet before the start
// screen, shown once (lib/huddle/intro.ts). More picture than words. The copy is v1's truth
// (docs/huddles.md): one person talking live with one agent, which answers and looks things up
// while they talk; a thread or a task asked for in the call is started in the space right away
// (2026-12-19: nothing is approved after the call any more). Finishing or skipping goes on to the start screen, which makes its call
// ahead when it appears (#1658), so nothing connects while this shows.

const STEPS = [
  { title: 'Talk it through in real time', caption: 'Talk live with an agent. It listens, answers, and looks things up while you talk.' },
  { title: 'From conversation to action', caption: 'Ask for a thread or a task as you talk. It’s started in the space right away.' },
] as const;

export default function HuddleIntroScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ org: string; space: string; me: string; title?: string }>();
  const reduce = useReduceMotion();
  const window = useWindowDimensions();
  const [width, setWidth] = useState(window.width);
  // A small phone (an SE's sheet) or large text keeps the picture smaller, so the words have the
  // room; past that the step scrolls.
  const big = window.fontScale > 1.3;
  const compact = window.height < 760 || big;
  const [page, setPage] = useState(0);
  const scrollRef = useRef<Animated.ScrollView>(null);
  const titles = useRef<(Text | null)[]>([]);
  const x = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    x.value = e.contentOffset.x;
  });
  const last = page === STEPS.length - 1;
  const leaving = useRef(false);

  const settle = (next: number) => {
    if (next === page) return;
    void Haptics.selectionAsync();
    setPage(next);
    // VoiceOver goes on to the new step's title, as a page change in a system sheet does.
    const node = titles.current[next];
    if (node) setTimeout(() => AccessibilityInfo.sendAccessibilityEvent(node, 'focus'), 350);
  };

  /** Finished or skipped: seen, and on to the start screen in this sheet's place. */
  const goOn = () => {
    if (leaving.current) return;
    leaving.current = true;
    void markHuddleOnboardingSeen();
    router.replace({ pathname: '/spaces/huddle', params: { org: params.org, space: params.space, me: params.me, ...(params.title ? { title: params.title } : {}) } });
  };

  const go = (to: number) => {
    scrollRef.current?.scrollTo({ x: to * width, animated: !reduce });
    settle(to);
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 20, paddingTop: 14, minHeight: 48 }}>
        <Pressable accessibilityRole="button" accessibilityHint="Goes to the huddle" onPress={goOn} hitSlop={12} style={({ pressed }) => ({ paddingVertical: 4, paddingHorizontal: 2, opacity: pressed ? 0.5 : 1 })}>
          <Text maxFontSizeMultiplier={1.6} style={{ fontSize: 17, color: colors.secondaryLabel }}>Skip</Text>
        </Pressable>
      </View>

      <Animated.ScrollView
        ref={scrollRef}
        horizontal
        pagingEnabled
        bounces={false}
        showsHorizontalScrollIndicator={false}
        onScroll={onScroll}
        scrollEventThrottle={16}
        onMomentumScrollEnd={(e: NativeSyntheticEvent<NativeScrollEvent>) => settle(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={{ flex: 1 }}
      >
        {STEPS.map((step, i) => (
          <ScrollView
            key={i}
            style={{ width }}
            contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 12 }}
            showsVerticalScrollIndicator={false}
            // Only the step on screen is read, so VoiceOver doesn't wander into the next one.
            accessibilityElementsHidden={i !== page}
            importantForAccessibility={i === page ? 'auto' : 'no-hide-descendants'}
          >
            <View style={{ minHeight: big ? 0 : compact ? 250 : 300, alignItems: 'center', justifyContent: 'center' }}>
              {i === 0 ? (
                <VoiceVisual size={big ? 112 : compact ? 136 : 168} active={page === 0} reduce={reduce} />
              ) : (
                // The card's own type doesn't grow (it is a picture, hidden from VoiceOver); with large text it is drawn smaller.
                <View style={big ? { transform: [{ scale: 0.78 }], marginVertical: -32 } : undefined}>
                  <ActionVisual width={Math.min(330, width - 56)} active={page === 1} reduce={reduce} />
                </View>
              )}
            </View>
            <Text
              ref={(r) => {
                titles.current[i] = r;
              }}
              accessibilityRole="header"
              maxFontSizeMultiplier={1.8}
              // No lone last word ("…to / action"), as the system's own titles wrap.
              lineBreakStrategyIOS="push-out"
              style={{ marginTop: big ? 16 : 28, fontSize: 28, lineHeight: 34, fontWeight: '700', letterSpacing: -0.5, color: colors.label, textAlign: 'center' }}
            >
              {step.title}
            </Text>
            <Text maxFontSizeMultiplier={2} lineBreakStrategyIOS="push-out" style={{ marginTop: 10, maxWidth: 330, fontSize: 17, lineHeight: 23, color: colors.secondaryLabel, textAlign: 'center' }}>{step.caption}</Text>
          </ScrollView>
        ))}
      </Animated.ScrollView>

      <View style={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 16) + 8, gap: 18, alignItems: 'center' }}>
        <Dots x={x} width={width} page={page} onGo={go} />
        <Pressable
          accessibilityRole="button"
          onPress={() => (last ? goOn() : go(page + 1))}
          style={({ pressed }) => ({ alignSelf: 'stretch', maxWidth: 380, width: '100%', alignItems: 'center', justifyContent: 'center', minHeight: 54, paddingVertical: 14, borderRadius: 27, borderCurve: 'continuous', backgroundColor: colors.accent, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] })}
        >
          <Text maxFontSizeMultiplier={1.6} style={{ fontSize: 17, fontWeight: '600', color: colors.onAccent }}>{last ? 'Start huddle' : 'Continue'}</Text>
        </Pressable>
      </View>
    </View>
  );
}

/** The page dots: the current one a pill that slides with the swipe. */
function Dots({ x, width, page, onGo }: { x: SharedValue<number>; width: number; page: number; onGo: (to: number) => void }) {
  const colors = useColors();
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Step"
      accessibilityValue={{ text: `${page + 1} of ${STEPS.length}` }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'increment' && page < STEPS.length - 1) onGo(page + 1);
        if (e.nativeEvent.actionName === 'decrement' && page > 0) onGo(page - 1);
      }}
      style={{ flexDirection: 'row', gap: 7, height: 8, alignItems: 'center' }}
    >
      {STEPS.map((_, i) => (
        <Dot key={i} i={i} x={x} width={width} color={colors.label} />
      ))}
    </View>
  );
}

function Dot({ i, x, width, color }: { i: number; x: SharedValue<number>; width: number; color: string }) {
  const style = useAnimatedStyle(() => {
    const near = interpolate(Math.abs(x.value / Math.max(1, width) - i), [0, 1], [1, 0], Extrapolation.CLAMP);
    return { width: 7 + near * 13, opacity: 0.22 + near * 0.78 };
  });
  return <Animated.View style={[{ height: 7, borderRadius: 3.5, backgroundColor: color }, style]} />;
}
