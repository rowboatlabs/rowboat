import { useEffect } from 'react';
import { NativeTabs } from 'expo-router/unstable-native-tabs';

import { useSpacesAccount } from '@/lib/spaces/account';
import { useColors } from '@/theme/colors';

// The Spaces section's bottom bar (2026-10-05): the system tab bar — on iOS 26
// the liquid-glass pill with a separate search button, the same control Slack
// uses. Channels, threads and settings are pushed on the stack ABOVE this
// (spaces/_layout.tsx), so they cover the bar.
export default function SpacesTabsLayout() {
  const account = useSpacesAccount();
  const colors = useColors();
  // A screen's code is loaded when it first opens, which held the first chat of
  // a launch (2026-12-14). Once Home is up and idle, load the two you go to next.
  useEffect(() => {
    if (account.status !== 'signedIn') return;
    let idle: number | undefined;
    const timer = setTimeout(() => {
      /* eslint-disable @typescript-eslint/no-require-imports */
      idle = requestIdleCallback(() => {
        require('@/app/spaces/chat');
        idle = requestIdleCallback(() => {
          require('@/app/spaces/thread');
        });
      });
      /* eslint-enable @typescript-eslint/no-require-imports */
    }, 500);
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) cancelIdleCallback(idle);
    };
  }, [account.status]);
  return (
    <NativeTabs
      hidden={account.status !== 'signedIn'}
      // Always full size: the bar stays put while you scroll.
      minimizeBehavior="never"
      // A touch smaller than the system's default label.
      labelStyle={{ fontSize: 10, fontWeight: '500' }}
      // Monochrome, like the rest of the app: the glass capsule and the filled
      // icon say which tab you're on, not a blue tint.
      tintColor={colors.label}
      // Android's Material bar defaulted to a lavender ground, a dark slate
      // pill and a label on the selected tab only (2026-10-28). Match the
      // page instead, a faint pill, and every tab labelled.
      {...(process.env.EXPO_OS === 'android'
        ? {
            backgroundColor: colors.background,
            indicatorColor: colors.separator,
            iconColor: colors.secondaryLabel,
            labelVisibilityMode: 'labeled' as const,
          }
        : null)}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} md="home" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="dms">
        <NativeTabs.Trigger.Label>DMs</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'paperplane', selected: 'paperplane.fill' }} md="send" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="activity">
        <NativeTabs.Trigger.Label>Activity</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{ default: 'bell', selected: 'bell.fill' }} md="notifications" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="more">
        <NativeTabs.Trigger.Label>More</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="ellipsis" md="more_horiz" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="jump" role="search">
        <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
        {/* iOS draws the search role's own icon; Android needs one (2026-10-28). */}
        {process.env.EXPO_OS === 'android' ? <NativeTabs.Trigger.Icon md="search" /> : null}
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
