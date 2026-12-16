import { useDrawerStatus, type DrawerContentComponentProps } from 'expo-router/drawer';
import { router, usePathname, type Href } from 'expo-router';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import type { ThreadListing } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { OrgLogo, UnreadBadge } from '@/components/spaces-home';
import { useSpacesAccount, type SpacesOrg } from '@/lib/spaces/account';
import { loadValue, peekValue, saveValue, seedThreadRoot } from '@/lib/spaces/cache';
import { loadDirectory, refreshUnread, useDirectory } from '@/lib/spaces/directory';
import { jumpList, type JumpItem } from '@/lib/spaces/jump-list';
import { useOrgClient } from '@/lib/spaces/invites';
import { useMyAvatar } from '@/lib/spaces/my-avatar';
import { needsYouThreads } from '@/lib/spaces/needs-you';
import { memberLabel } from '@/lib/spaces/profiles';
import { threadLabelOf } from '@/lib/spaces/threads';
import { orgBadge } from '@/lib/spaces/org-badge';
import { selectOrg, useSelectedOrgId } from '@/lib/spaces/selected-org';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The sidebar (2026-12-16, Gagan: "spaces are our main focus"): you, then your
// orgs — Slack's workspace switcher, each with what is waiting in it. It used
// to list Spaces, Activity and Settings, which the tab bar already has, and
// your Mac's chats and Brain, which Gagan dropped from it the same day. Below
// the orgs, the org on screen: what waits for you, then your spaces, so a
// conversation is one swipe away from anywhere.
export function DrawerContent(props: DrawerContentComponentProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const account = useSpacesAccount();
  const pathname = usePathname();
  const selectedOrg = useSelectedOrgId();
  const org = account.orgs?.find((o) => o.id === selectedOrg) ?? account.orgs?.[0];
  const myAvatar = useMyAvatar(org);
  const open = useDrawerStatus() === 'open';
  const go = (href: Href) => {
    router.push(href);
    props.navigation.closeDrawer();
  };
  const inSpaces = pathname.startsWith('/spaces');
  const pickOrg = (id: string) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    selectOrg(id);
    // To that org's Home, from wherever you were (a chat, a space, your Mac).
    router.navigate('/spaces');
    props.navigation.closeDrawer();
  };

  return (
    <View style={{ flex: 1, paddingTop: insets.top + 10, paddingBottom: insets.bottom + 8, backgroundColor: colors.background }}>
      {/* You — and the way to your account. */}
      {org ? (
        <Pressable
          onPress={() => go('/spaces/account')}
          style={({ pressed }) => ({
            flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 10,
            borderRadius: 16, borderCurve: 'continuous', backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
          })}
        >
          <Avatar id={org.memberId} name={org.displayName} size={40} url={myAvatar} />
          <View style={{ flex: 1, gap: 1 }}>
            <Text numberOfLines={1} style={{ ...type.body, fontWeight: '700', color: colors.label }}>{org.displayName}</Text>
            <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{org.name}</Text>
          </View>
        </Pressable>
      ) : (
        <Text style={{ ...type.title, color: colors.label, paddingHorizontal: 18, paddingVertical: 8 }}>Rowboat</Text>
      )}

      {/* Your orgs: the one on screen highlighted while you're in Spaces. */}
      {account.orgs?.length ? (
        <View style={{ paddingTop: 14 }}>
          <SectionLabel text="Organizations" />
          <View style={{ gap: 2 }}>
            {account.orgs.map((o) => (
              <OrgRow key={o.id} org={o} active={inSpaces && o.id === org?.id} open={open} onPress={() => pickOrg(o.id)} />
            ))}
            <NavRow icon="sf:plus" label="Join another org" active={false} onPress={() => go('/spaces/join')} />
          </View>
        </View>
      ) : null}

      {/* Where to go in the org on screen: what waits on you, then its spaces. */}
      {org ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 8 }} showsVerticalScrollIndicator={false}>
          <NeedsYou org={org} open={open} onGo={() => props.navigation.closeDrawer()} />
          <JumpTo org={org} onGo={() => props.navigation.closeDrawer()} />
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }} />
      )}

      {/* Slack's footer: settings at the bottom edge. */}
      <View style={{ height: 0.5, marginHorizontal: 18, backgroundColor: colors.separator }} />
      <View style={{ paddingTop: 6 }}>
        <NavRow icon="sf:gearshape" label="Settings" active={false} onPress={() => go('/spaces/settings')} />
      </View>
    </View>
  );
}

/** The org on screen: spaces and DMs with news first, then the rest of your spaces. */
function JumpTo({ org, onGo }: { org: SpacesOrg; onGo: () => void }) {
  const colors = useColors();
  const client = useOrgClient(org.address);
  const { spaces, unread, rosters } = useDirectory(org.address);
  useEffect(() => {
    void loadDirectory(client, org.address);
  }, [client, org.address]);
  const items = useMemo(() => jumpList(spaces, unread), [spaces, unread]);
  if (items.length === 0) return null;
  const titleOf = (i: JumpItem) => {
    if (!i.direct) return i.space.name;
    const other = (rosters.get(i.space.id) ?? []).find((m) => m.id !== org.memberId);
    return other?.displayName ?? i.space.name;
  };
  const openItem = (i: JumpItem) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    selectOrg(org.id);
    router.push({
      pathname: '/spaces/chat',
      params: { org: org.address, space: i.space.id, title: titleOf(i), me: org.memberId, ...(i.direct ? { kind: 'direct' } : {}) },
    });
    onGo();
  };
  const caughtUp = unread !== null && items.every((i) => i.unread === 0);
  return (
    <View style={{ paddingTop: 18 }}>
      <SectionLabel text={org.name} />
      <View style={{ gap: 2 }}>
        {caughtUp ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, paddingBottom: 6 }}>
            <Image source="sf:checkmark.circle" style={{ width: 15, height: 15 }} tintColor={colors.tertiaryLabel} />
            <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>You're all caught up</Text>
          </View>
        ) : null}
        {items.map((i) => {
          const other = i.direct ? (rosters.get(i.space.id) ?? []).find((m) => m.id !== org.memberId) : undefined;
          return (
            <Pressable
              key={i.space.id}
              onPress={() => openItem(i)}
              style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 10, minHeight: 44,
                borderRadius: 12, borderCurve: 'continuous', backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
              })}
            >
              {i.direct ? (
                <Avatar id={other?.id ?? i.space.id} name={titleOf(i)} size={24} />
              ) : (
                <View style={{ width: 24, alignItems: 'center' }}>
                  <Image source="sf:number" style={{ width: 16, height: 16 }} tintColor={colors.secondaryLabel} />
                </View>
              )}
              <Text numberOfLines={1} style={{ flex: 1, ...type.body, fontWeight: i.unread > 0 ? '600' : '400', color: colors.label }}>{titleOf(i)}</Text>
              <UnreadBadge badge={{ unread: i.unread, forYou: i.forYou }} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * Threads that need you in the org on screen (2026-12-16): an agent waiting on
 * you, or replies you haven't read. Read each time the sidebar opens; the last
 * answer shows at once. Hidden when there are none.
 */
function NeedsYou({ org, open, onGo }: { org: SpacesOrg; open: boolean; onGo: () => void }) {
  const colors = useColors();
  const client = useOrgClient(org.address);
  const { rosters } = useDirectory(org.address);
  const key = `needsYou:${org.address}`;
  const [threads, setThreads] = useState<ThreadListing[]>(() => peekValue<ThreadListing[]>(key) ?? []);
  useEffect(() => {
    let cancelled = false;
    setThreads(peekValue<ThreadListing[]>(key) ?? []);
    void loadValue<ThreadListing[]>(key).then((saved) => !cancelled && saved && setThreads(saved));
    return () => {
      cancelled = true;
    };
  }, [key]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    client
      .myThreads()
      .then((all) => {
        const shown = needsYouThreads(all);
        saveValue(key, shown);
        if (!cancelled) setThreads(shown);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, client, key]);
  const names = useMemo(() => {
    const out = new Map<string, string>();
    for (const list of rosters.values()) for (const m of list) out.set(m.id, memberLabel(m));
    return out;
  }, [rosters]);
  if (threads.length === 0) return null;
  const titleOf = (t: ThreadListing) => spaces.resolveMentions(t.topic?.title ?? t.root.session?.title ?? threadLabelOf(t.root.body), names);
  const openThread = (t: ThreadListing) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    selectOrg(org.id);
    seedThreadRoot(org.address, t.spaceId, t.root);
    router.push({
      pathname: '/spaces/thread',
      params: { org: org.address, space: t.spaceId, root: t.root.id, title: t.spaceKind === 'direct' ? 'Thread' : t.spaceName, me: org.memberId },
    });
    onGo();
  };
  return (
    <View style={{ paddingTop: 18 }}>
      <View style={{ flexDirection: 'row', alignItems: 'baseline', paddingRight: 18 }}>
        <View style={{ flex: 1 }}>
          <SectionLabel text="Needs you" />
        </View>
        <Pressable
          hitSlop={8}
          onPress={() => {
            selectOrg(org.id);
            router.push({ pathname: '/spaces/my-threads', params: { org: org.address, me: org.memberId } });
            onGo();
          }}
        >
          <Text style={{ ...type.caption, color: colors.secondaryLabel }}>See all</Text>
        </Pressable>
      </View>
      <View style={{ gap: 2 }}>
        {threads.map((t) => (
          <Pressable
            key={t.root.id}
            onPress={() => openThread(t)}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 10, paddingVertical: 8,
              borderRadius: 12, borderCurve: 'continuous', backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
            })}
          >
            <View style={{ width: 24, alignItems: 'center' }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#f59e0b' }} />
            </View>
            <View style={{ flex: 1, gap: 1 }}>
              <Text numberOfLines={1} style={{ ...type.body, fontWeight: '600', color: colors.label }}>{titleOf(t)}</Text>
              <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{t.spaceKind === 'direct' ? 'Direct message' : `#${t.spaceName}`}</Text>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function SectionLabel({ text }: { text: string }) {
  const colors = useColors();
  return <Text style={{ fontSize: 12, fontWeight: '600', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.tertiaryLabel, paddingHorizontal: 18, paddingBottom: 6 }}>{text}</Text>;
}

/** One of your orgs: its logo, its name, what is waiting in it. Its unread is read each time the sidebar opens. */
function OrgRow({ org, active, open, onPress }: { org: SpacesOrg; active: boolean; open: boolean; onPress: () => void }) {
  const colors = useColors();
  const client = useOrgClient(org.address);
  const { spaces, unread } = useDirectory(org.address);
  useEffect(() => {
    if (open) void refreshUnread(client, org.address);
  }, [open, client, org.address]);
  const badge = useMemo(() => orgBadge(unread, new Set((spaces ?? []).filter((s) => s.kind === 'direct').map((s) => s.id))), [unread, spaces]);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, marginHorizontal: 8, paddingHorizontal: 10, minHeight: 52,
        borderRadius: 12, borderCurve: 'continuous', backgroundColor: active || pressed ? colors.secondaryBackground : 'transparent',
      })}
    >
      <OrgLogo org={org} size={32} readOnly />
      <View style={{ flex: 1, gap: 1 }}>
        <Text numberOfLines={1} style={{ ...type.body, fontWeight: active || badge.unread > 0 ? '600' : '400', color: colors.label }}>{org.name}</Text>
        <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{org.address.split('.')[0]}</Text>
      </View>
      <UnreadBadge badge={badge} />
    </Pressable>
  );
}

/** A destination: glyph + label, tinted fill when it's where you are. */
function NavRow({ icon, label, detail, active, onPress }: { icon: string; label: string; detail?: string; active: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: detail ? 54 : 44,
        marginHorizontal: 8, paddingHorizontal: 10, borderRadius: 12, borderCurve: 'continuous',
        backgroundColor: active || pressed ? colors.secondaryBackground : 'transparent',
      })}
    >
      <View style={{ width: 24, alignItems: 'center' }}>
        <Image source={icon} style={{ width: 20, height: 20 }} contentFit="contain" tintColor={active ? colors.label : colors.secondaryLabel} />
      </View>
      <View style={{ flex: 1, gap: 1 }}>
        <Text numberOfLines={1} style={{ ...type.body, fontWeight: active ? '600' : '400', color: colors.label }}>{label}</Text>
        {detail ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{detail}</Text> : null}
      </View>
    </Pressable>
  );
}
