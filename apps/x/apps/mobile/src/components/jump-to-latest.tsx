import { BlurView } from 'expo-blur';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import * as Haptics from 'expo-haptics';
import { Pressable, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { Image } from '@/components/sf-image';
import { useColors } from '@/theme/colors';

// Away from the newest message, a round down-arrow floats above the composer
// and takes you back, as in Messages and Slack (2026-12-16, Gagan: in threads
// as well as spaces). Liquid Glass on iOS 26 and later, a blurred circle
// before it; a blue dot when something new arrived while you were up.
// Renders at the bottom of the list, just above the composer: give it no room
// of its own.

const SIZE = 40;

export function JumpToLatest({ visible, unseen, onPress }: { visible: boolean; unseen: boolean; onPress: () => void }) {
  const colors = useColors();
  if (!visible) return null;
  const press = () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    onPress();
  };
  const arrow = <Image source="sf:arrow.down" style={{ width: 16, height: 16 }} tintColor={colors.label} />;
  const round = { width: SIZE, height: SIZE, borderRadius: SIZE / 2, alignItems: 'center', justifyContent: 'center' } as const;
  return (
    <View pointerEvents="box-none" style={{ height: 0, zIndex: 3 }}>
      <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)} style={{ position: 'absolute', right: 16, bottom: 10 }}>
        <Pressable
          onPress={press}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={unseen ? 'Jump to latest, new messages' : 'Jump to latest'}
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}
        >
          {isLiquidGlassAvailable() ? (
            <GlassView glassEffectStyle="regular" isInteractive style={round}>{arrow}</GlassView>
          ) : (
            <BlurView
              intensity={60}
              tint={colors.isDark ? 'dark' : 'light'}
              style={{
                ...round,
                overflow: 'hidden',
                borderWidth: 0.5,
                borderColor: colors.separator,
                backgroundColor: colors.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(255,255,255,0.6)',
              }}
            >
              {arrow}
            </BlurView>
          )}
          {unseen ? (
            <View style={{ position: 'absolute', top: 0, right: 0, width: 11, height: 11, borderRadius: 5.5, backgroundColor: '#0a84ff', borderWidth: 1.5, borderColor: colors.background }} />
          ) : null}
        </Pressable>
      </Animated.View>
    </View>
  );
}
