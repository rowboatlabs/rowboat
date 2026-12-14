import * as Haptics from 'expo-haptics';
import { Pressable, Text, View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { Image } from '@/components/sf-image';
import type { FollowState } from '@/lib/spaces/follow';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The thread's follow and bell (2026-12-07, desktop #1529), as one header
// button on the phone: the desktop's "Following" and bell side by side don't
// fit beside the title and ⋯, so the bell opens these three states, the way
// YouTube's bell offers All, Personalized and None.

const CHOICES: { state: FollowState; icon: string; label: string; detail: string }[] = [
  { state: 'notify', icon: 'sf:bell.fill', label: 'Every reply', detail: 'Get notified of every reply' },
  { state: 'followed', icon: 'sf:bell', label: 'Following', detail: 'In your stream; only mentions notify you' },
  { state: 'unfollowed', icon: 'sf:bell.slash', label: 'Unfollow', detail: 'Out of your stream; find it under Threads › Unfollowed' },
];

/** The header's icon for a state. */
export function followIcon(state: FollowState): string {
  return CHOICES.find((c) => c.state === state)!.icon;
}

export function FollowSheet({ visible, state, onClose, onPick }: {
  visible: boolean;
  state: FollowState;
  onClose: () => void;
  onPick: (state: FollowState) => void;
}) {
  const colors = useColors();
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={{ marginHorizontal: 12, marginBottom: 40, padding: 10, gap: 4, borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.background }}
    >
      <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6 }}>This thread</Text>
      {CHOICES.map((c) => {
        const chosen = c.state === state;
        return (
          <Pressable
            key={c.state}
            accessibilityRole="button"
            accessibilityState={{ selected: chosen }}
            onPress={() => {
              if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
              onClose();
              if (!chosen) onPick(c.state);
            }}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54,
              paddingHorizontal: 12, borderRadius: 12, borderCurve: 'continuous',
              backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
            })}
          >
            <Image source={c.icon} style={{ width: 20, height: 20 }} contentFit="contain" tintColor={chosen ? colors.label : colors.secondaryLabel} />
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={{ fontSize: 16, fontWeight: chosen ? '600' : '400', color: colors.label }}>{c.label}</Text>
              <Text numberOfLines={2} style={{ fontSize: 13, color: colors.secondaryLabel }}>{c.detail}</Text>
            </View>
            {chosen ? <Image source="sf:checkmark" style={{ width: 16, height: 16 }} contentFit="contain" tintColor={colors.label} /> : null}
          </Pressable>
        );
      })}
    </BottomSheet>
  );
}
