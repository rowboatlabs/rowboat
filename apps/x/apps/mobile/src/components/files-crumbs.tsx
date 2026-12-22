import * as Haptics from 'expo-haptics';
import { router, useNavigation } from 'expo-router';
import { Fragment, useCallback } from 'react';
import { Pressable, ScrollView, Text } from 'react-native';

import { Image } from '@/components/sf-image';
import { folderCrumbs, popsToFolder } from '@/lib/spaces/files-browse';
import { useColors } from '@/theme/colors';

// The crumb above the Files list and above a file opened from it (2026-12-22,
// #1744's `Files › qa › code-block-copy`): parents are pills that go back up,
// the last part is where you are. It scrolls sideways when a path runs long.

/**
 * Go to the Files screen at `folder`: back down the stack when you came
 * through it (so Back keeps meaning "up"), otherwise push it.
 */
export function useOpenFilesFolder(base: { org: string; space: string; title?: string }) {
  const navigation = useNavigation();
  const { org, space, title } = base;
  return useCallback(
    (folder: string) => {
      const state = navigation.getState();
      const pops = state ? popsToFolder(state.routes, state.index, space, folder) : null;
      if (pops !== null) {
        if (pops > 0) router.dismiss(pops);
        return;
      }
      router.push({ pathname: '/spaces/files', params: { org, space, ...(title ? { title } : {}), ...(folder ? { folder } : {}) } });
    },
    [navigation, org, space, title],
  );
}

export function FilesCrumbs({ folder, onOpen, current = true }: {
  folder: string;
  onOpen: (folder: string) => void;
  /** False above a file: every part, the folder it sits in included, is a way back. */
  current?: boolean;
}) {
  const colors = useColors();
  const crumbs = folderCrumbs(folder);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ alignItems: 'center', paddingHorizontal: 12, gap: 2 }}
      style={{ flexGrow: 0 }}
    >
      {crumbs.map((crumb, i) => {
        const here = current && i === crumbs.length - 1;
        return (
          <Fragment key={crumb.folder || '/'}>
            {i > 0 ? <Image source="sf:chevron.right" style={{ width: 8, height: 12 }} contentFit="contain" tintColor={colors.tertiaryLabel} /> : null}
            <Pressable
              disabled={here}
              accessibilityRole="button"
              accessibilityLabel={here ? `${crumb.label}, current folder` : `Go to ${crumb.label}`}
              hitSlop={4}
              onPress={() => {
                if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                onOpen(crumb.folder);
              }}
              style={({ pressed }) => ({
                paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, borderCurve: 'continuous',
                backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
              })}
            >
              <Text numberOfLines={1} style={{ fontSize: 14, fontWeight: here ? '600' : '400', color: here ? colors.label : colors.secondaryLabel }}>
                {crumb.label}
              </Text>
            </Pressable>
          </Fragment>
        );
      })}
    </ScrollView>
  );
}
