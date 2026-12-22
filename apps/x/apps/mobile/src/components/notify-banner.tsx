import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SpacesLive } from '@x/spaces-client';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { useSpacesAccount, type SpacesOrg } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { refreshUnread } from '@/lib/spaces/directory';
import { setQuietPush } from '@/lib/push';
import { isHuddleWarmReply, isReadyToHuddle } from '@/lib/spaces/huddle';
import { currentView, plainExcerpt, shouldBanner, type NotifyFrame } from '@/lib/spaces/notify-banner';
import { useColors } from '@/theme/colors';

// The in-app banner for a mention, @here, DM or reply in a thread you're
// notified of, while the app is open (2026-12-10, desktop #1590's phone
// follow-up; when to show it is lib/spaces/notify-banner.ts). One socket per
// signed-in org listens for the member's `notify` frames. One banner at a
// time, the newest; it goes after 8 s or on its ✕. A tap
// opens the message where a tapped push would.

const SHOWN_MS = 8_000;

type Shown = { org: SpacesOrg; frame: NotifyFrame };

export function NotifyBanners() {
  const { status, orgs, getAccessToken } = useSpacesAccount();
  const [shown, setShown] = useState<Shown | null>(null);
  const seen = useRef(new Set<string>());
  const addresses = status === 'signedIn' ? (orgs ?? []).map((o) => o.address).join('|') : '';

  useEffect(() => {
    if (!addresses || !orgs) return;
    const offs = orgs.map((org) => {
      const live = new SpacesLive({ baseUrl: `https://${org.address}`, token: () => getAccessToken() });
      const client = new SpacesClient({ baseUrl: `https://${org.address}`, token: () => getAccessToken() });
      const off = live.onMemberFrame((frame) => {
        if (frame.kind !== 'notify') return;
        // One banner per message, however many sockets relay it.
        const key = `${org.address}/${frame.messageId}`;
        if (seen.current.has(key)) return;
        seen.current.add(key);
        const show = () => {
          if (!shouldBanner(currentView(), org.address, frame, AppState.currentState === 'active')) return;
          if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setShown({ org, frame });
        };
        const { spaceId, threadRootId } = frame;
        if (!threadRootId || !isHuddleWarmReply(frame.body)) return show();
        // An agent's "Ready." to a huddle starting (2026-12-22, desktop #1806 on the phone): no banner, and read
        // as it lands, at the org, so every device and Activity agree. Best effort: opening the DM clears it too.
        void isReadyToHuddle(client, org.address, spaceId, threadRootId, frame.body).then(async (ready) => {
          if (!ready) return show();
          const { offset } = await client.getMessage(spaceId, frame.messageId);
          await client.markRead(spaceId, { threadRootId, offset });
          await refreshUnread(client, org.address);
        }).catch(() => {});
      });
      return () => {
        off();
        live.close();
      };
    });
    // The same "Ready." as a push while the app is open is kept quiet too; the push names the org by id.
    setQuietPush(async ({ orgId, spaceId, threadRootId }, body) => {
      const org = orgs.find((o) => o.id === orgId);
      if (!org || !spaceId || !threadRootId || !isHuddleWarmReply(body)) return false;
      const client = new SpacesClient({ baseUrl: `https://${org.address}`, token: () => getAccessToken() });
      return isReadyToHuddle(client, org.address, spaceId, threadRootId, body);
    });
    return () => {
      setQuietPush(null);
      offs.forEach((off) => off());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- addresses stands for orgs
  }, [addresses, getAccessToken]);

  if (!shown) return null;
  return <Banner key={shown.frame.messageId} shown={shown} onClose={() => setShown(null)} />;
}

function Banner({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const y = useRef(new Animated.Value(-160)).current;
  const { org, frame } = shown;

  const hide = () => Animated.timing(y, { toValue: -160, duration: 180, useNativeDriver: true }).start(onClose);
  useEffect(() => {
    Animated.spring(y, { toValue: 0, useNativeDriver: true, bounciness: 4 }).start();
    const timer = setTimeout(hide, SHOWN_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per banner
  }, []);

  const open = () => {
    onClose();
    const base = { org: org.address, space: frame.spaceId, me: org.memberId };
    // As a tapped push does (_layout.tsx): back to the tabs first, since pushing
    // a chat over a chat only changed its params and left the open one on screen.
    if (router.canDismiss()) router.dismissAll();
    router.push({ pathname: '/spaces/chat', params: base });
    if (frame.threadRootId) router.push({ pathname: '/spaces/thread', params: { ...base, root: frame.threadRootId, title: 'Thread' } });
  };
  const name = frame.title.split(' · ')[0]!.replace(/ (mentioned you|replied in a thread|sent you a message)$/, '');

  return (
    <Animated.View
      testID="notify-banner"
      style={{ position: 'absolute', top: insets.top + 6, left: 10, right: 10, zIndex: 100, transform: [{ translateY: y }] }}
    >
      <Pressable
        onPress={open}
        accessibilityRole="button"
        accessibilityLabel={`${frame.title}. ${plainExcerpt(frame.body)}`}
        accessibilityHint="Opens the message"
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, paddingRight: 36,
          borderRadius: 20, borderCurve: 'continuous', backgroundColor: pressed ? colors.secondaryBackground : colors.background,
          shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8,
          borderWidth: 0.5, borderColor: colors.separator,
        })}
      >
        <Avatar id={frame.author.memberId} name={name} size={36} radius={8} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>{frame.title}</Text>
          {frame.body ? <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 19, color: colors.secondaryLabel }}>{plainExcerpt(frame.body)}</Text> : null}
        </View>
      </Pressable>
      <Pressable hitSlop={10} onPress={hide} accessibilityRole="button" accessibilityLabel="Dismiss" style={{ position: 'absolute', top: 10, right: 12 }}>
        <Image source="sf:xmark" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
      </Pressable>
    </Animated.View>
  );
}
