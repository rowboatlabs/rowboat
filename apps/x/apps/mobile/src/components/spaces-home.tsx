import { router, useFocusEffect } from 'expo-router';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View, TextInput, LayoutAnimation } from 'react-native';

import { useSpacesAccount, type SpacesOrg } from '@/lib/spaces/account';
import { loadDirectory, refreshUnread, useDirectory } from '@/lib/spaces/directory';
import { isConnectionMember, type Member, type Space } from '@rowboat/spaces-protocol';
import { Avatar, AuthedImage } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { StatusBanner } from '@/components/status-banner';
import { friendlyError } from '@/lib/spaces/errors';
import { isDeparted, isOthersPersonalAgent, memberLabel } from '@/lib/spaces/profiles';
import { useBlockedIds } from '@/lib/spaces/moderation';
import { useMyAvatar } from '@/lib/spaces/my-avatar';
import { useParentHeader } from '@/lib/use-parent-header';
import { pickProfileImage } from '@/lib/spaces/profile-image';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import { selectOrg, useSelectedOrgId } from '@/lib/spaces/selected-org';
import { deleteChat, restoreChats, useDeletedChats } from '@/lib/spaces/deleted-chats';
import { canInvite, takeSpacesChanged, useOrgClient, useOrgSettings } from '@/lib/spaces/invites';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomSheet } from '@/components/bottom-sheet';
import { SearchHits, SearchStatus, useOrgSearch } from '@/components/search-results';
import type { SearchPlace } from '@/lib/spaces/search';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows, SkeletonScreen } from '@/components/skeleton';

// Spaces home: signed out → one sign-in button; signed in → the user's orgs as
// inset-grouped cards (iOS Settings shape): org identity header, hairline-
// separated space rows, account footer.
export type SpacesTabKey = 'home' | 'dms' | 'more' | 'search';

export function SpacesTab({ tab }: { tab: SpacesTabKey }) {
  const account = useSpacesAccount();
  const colors = useColors();

  if (account.status === 'loading') {
    return (
      <SkeletonScreen style={{ backgroundColor: colors.groupedBackground }} />
    );
  }
  if (account.status === 'signedOut') return <SignIn />;
  return <OrgList tab={tab} />;
}

function SignIn() {
  const account = useSpacesAccount();
  const colors = useColors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setBusy(true);
    setError(null);
    try {
      await account.signIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, paddingHorizontal: 28, backgroundColor: colors.background }}>
      {/* Welcome (the one-screen onboarding, Apple's pattern): identity,
          three feature rows, one primary action. */}
      <View style={{ flex: 1, justifyContent: 'center', gap: 28 }}>
        <View style={{ alignItems: 'center', gap: 10 }}>
          <Image source="sf:sailboat" style={{ width: 48, height: 48 }} tintColor={colors.label} />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <Text style={{ fontSize: 26, fontWeight: '700', color: colors.label }}>Welcome to Spaces</Text>
            <Text style={{ fontSize: 14, color: colors.tertiaryLabel }}>by Rowboat</Text>
          </View>
        </View>

        <View style={{ gap: 20, marginTop: 8 }}>
          <FeatureRow
            icon="sf:bubble.left.and.bubble.right.fill"
            title="Talk with your team"
            detail="Every space has one stream — messages, threads, reactions."
          />
          <FeatureRow
            icon="sf:folder.fill"
            title="Files everyone can see"
            detail="Plans, notes, and decisions live next to the conversation."
          />
          <FeatureRow
            icon="sf:sparkles"
            title="Agents included"
            // Agents by name (2026-12-12): @rowboat is your Rowboat on your computer, which a phone has no copy of (desktop #1614).
            detail="Mention an agent by name and it picks it up — in a thread, or in a DM."
          />
        </View>
      </View>

      <View style={{ paddingBottom: 40, gap: 14 }}>
        <Pressable
          disabled={busy}
          onPress={() => void go()}
          style={({ pressed }) => ({
            paddingVertical: 14, borderRadius: 14, borderCurve: 'continuous', alignItems: 'center',
            backgroundColor: colors.label, opacity: pressed || busy ? 0.7 : 1,
          })}
        >
          {busy
            ? <ActivityIndicator color={colors.background} />
            : <Text style={{ fontSize: 16, fontWeight: '600', color: colors.background }}>Sign in with Rowboat</Text>}
        </Pressable>
        <Pressable onPress={() => router.push('/spaces/join')} style={{ alignItems: 'center', padding: 4 }}>
          <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>
            Have an invite link? <Text style={{ fontWeight: '600', color: colors.label }}>Join a space</Text>
          </Text>
        </Pressable>
        <Pressable onPress={() => router.push('/pairing')} style={{ alignItems: 'center', padding: 4 }}>
          <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>
            Use Rowboat on your Mac? <Text style={{ fontWeight: '600', color: colors.label }}>Connect your Mac</Text>
          </Text>
        </Pressable>
        {error ? <Text style={{ fontSize: 13, textAlign: 'center', color: colors.destructive }}>{error}</Text> : null}
      </View>
    </View>
  );
}

function FeatureRow({ icon, title, detail }: { icon: string; title: string; detail: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
      <Image source={icon} style={{ width: 30, height: 30 }} tintColor={colors.label} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>{title}</Text>
        <Text style={{ fontSize: 13, lineHeight: 18, color: colors.secondaryLabel }}>{detail}</Text>
      </View>
    </View>
  );
}

function OrgList({ tab }: { tab: SpacesTabKey }) {
  const account = useSpacesAccount();
  const colors = useColors();
  const [refreshing, setRefreshing] = useState(false);

  // One org on screen at a time (Slack's workspace model); the header and the
  // sidebar open the switcher. Remembered across launches (lib/spaces/selected-org.ts).
  const selectedId = useSelectedOrgId();
  const [switching, setSwitching] = useState(false);
  const current = account.orgs?.find((o) => o.id === selectedId) ?? account.orgs?.[0];
  const address = current?.address;
  const client = useOrgClient(address ?? '');
  const { refreshOrgs } = account;
  const refresh = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([refreshOrgs(), address ? loadDirectory(client, address, { changed: true }) : undefined]);
    setRefreshing(false);
  }, [refreshOrgs, client, address]);
  const who = current?.displayName ?? account.orgs?.[0]?.displayName;
  const myAvatar = useMyAvatar(current);


  // One screen per tab of the Spaces bar ((tabs)/_layout.tsx): Home, DMs,
  // More, and the search tab — spaces and people by name, then the org's
  // search below them: conversations and files across every space and DM you
  // are in (2026-12-12, #1606; the web's #1589, #1619 and #1625).
  const [query, setQuery] = useState('');
  const TITLES: Record<SpacesTabKey, string> = { home: 'Spaces', dms: 'Direct messages', more: 'More', search: 'Search' };
  useParentHeader(TITLES[tab]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.groupedBackground }}>
        <ScrollView
          style={{ flex: 1 }}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 24 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        >
          <StatusBanner error={account.orgsError} onRetry={() => void refresh()} />
          {account.orgs === null && !account.orgsError ? (
            <View style={{ gap: 24 }}>
              <SkeletonRows count={1} subtitle />
              <SkeletonRows count={4} label leading={tab === 'dms' ? 'avatar' : 'glyph'} />
              <SkeletonRows count={3} label leading="avatar" />
            </View>
          ) : null}

          {tab === 'search' ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.card }}>
              <Image source="sf:magnifyingglass" style={{ width: 16, height: 16 }} tintColor={colors.tertiaryLabel} />
              <TextInput
                autoFocus
                // Uncontrolled (2026-12-12): every keystroke re-renders the results, and a
                // controlled field then lost the last letters of fast typing.
                defaultValue=""
                onChangeText={setQuery}
                placeholder="Search messages, files, spaces, people"
                placeholderTextColor={colors.tertiaryLabel}
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="search"
                clearButtonMode="while-editing"
                style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}
              />
            </View>
          ) : null}

          {tab === 'more' ? (
            <>
              <Card>
                {who ? (
                  <CardRow first onPress={() => router.push('/spaces/account')}>
                    <Avatar id={current?.memberId ?? who} name={who} size={28} url={myAvatar} />
                    <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{who}</Text>
                    {/* One tap to your QR code (2026-11-11), for showing it to someone in person. */}
                    {current ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Show your QR code"
                        hitSlop={10}
                        onPress={() => router.push({ pathname: '/spaces/invite', params: { org: current.address, qr: '1' } })}
                        style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1, paddingHorizontal: 4 })}
                      >
                        <Image source="sf:qrcode" style={{ width: 20, height: 20 }} tintColor={colors.secondaryLabel} />
                      </Pressable>
                    ) : null}
                    <Chevron />
                  </CardRow>
                ) : null}
                {/* Your threads across every space (2026-11-13, the web's /threads page). */}
                {current ? (
                  <CardRow first={!who} onPress={() => router.push({ pathname: '/spaces/my-threads', params: { org: current.address, me: current.memberId } })}>
                    <Glyph icon="sf:bubble.left.and.bubble.right" />
                    <Text style={{ flex: 1, ...type.body, color: colors.label }}>Your threads</Text>
                    <Chevron />
                  </CardRow>
                ) : null}
                <CardRow first={!who && !current} onPress={() => router.push('/spaces/settings')}>
                  <Glyph icon="sf:gearshape" />
                  <Text style={{ flex: 1, ...type.body, color: colors.label }}>Settings</Text>
                  <Chevron />
                </CardRow>
                {/* Your agents (2026-11-13): list, create one Rowboat runs, and manage each. */}
                {current ? (
                  <CardRow onPress={() => router.push({ pathname: '/spaces/agents', params: { org: current.address, me: current.memberId } })}>
                    <Glyph icon="sf:cpu" />
                    <Text style={{ flex: 1, ...type.body, color: colors.label }}>Agents</Text>
                    <Chevron />
                  </CardRow>
                ) : null}
              </Card>
              <Card>
                <CardRow first onPress={() => router.push('/spaces/join')}>
                  <Glyph icon="sf:link" />
                  <Text style={{ flex: 1, ...type.body, color: colors.label }}>Join with an invite link</Text>
                  <Chevron />
                </CardRow>
                <CardRow onPress={() => router.push('/pairing')}>
                  <Glyph icon="sf:laptopcomputer" />
                  <Text style={{ flex: 1, ...type.body, color: colors.label }}>Connect your Mac</Text>
                  <Chevron />
                </CardRow>
              </Card>
            </>
          ) : current ? (
            <OrgCard
              key={current.id}
              org={current}
              onSwitch={() => setSwitching(true)}
              mode={tab === 'dms' ? 'dms' : tab === 'search' ? 'search' : 'home'}
              query={tab === 'search' ? query : ''}
            />
          ) : null}

          {account.orgs?.length === 0 && !account.orgsError && tab !== 'more' ? (
            <View style={{ alignItems: 'center', marginTop: 56, gap: 10 }}>
              <View style={{ width: 72, height: 72, borderRadius: 22, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background }}>
                <Image source="sf:person.2" style={{ width: 32, height: 32 }} tintColor={colors.secondaryLabel} />
              </View>
              <Text style={{ ...type.title, color: colors.label }}>No orgs yet</Text>
              <Text style={{ ...type.body, lineHeight: 22, textAlign: 'center', color: colors.secondaryLabel, paddingHorizontal: 24 }}>
                Ask a teammate for an invite link to join their space.
              </Text>
              <Pressable
                onPress={() => router.push('/spaces/join')}
                style={({ pressed }) => ({ marginTop: 8, paddingHorizontal: 22, paddingVertical: 13, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.label, opacity: pressed ? 0.7 : 1 })}
              >
                <Text style={{ ...type.bodyStrong, color: colors.background }}>Join with a link</Text>
              </Pressable>
            </View>
          ) : null}
        </ScrollView>
      <OrgSwitcher
        visible={switching}
        orgs={account.orgs ?? []}
        currentId={current?.id}
        onPick={(id) => {
          selectOrg(id);
          setSwitching(false);
        }}
        onClose={() => setSwitching(false)}
      />
    </View>
  );
}

/** Slack's workspace switcher: a bottom sheet of your orgs, a check on the current one. */
function OrgSwitcher({ visible, orgs, currentId, onPick, onClose }: {
  visible: boolean;
  orgs: SpacesOrg[];
  currentId?: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <BottomSheet visible={visible} onClose={onClose}
      style={{ paddingTop: 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 12, gap: 12, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: colors.groupedBackground }}
    >
          <View style={{ alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.separator }} />
          <Text style={{ ...type.title, color: colors.label, paddingHorizontal: 4 }}>Your orgs</Text>
          <Card>
            {orgs.map((o, i) => (
              <CardRow key={o.id} first={i === 0} onPress={() => onPick(o.id)}>
                <OrgLogo org={o} size={28} readOnly />
                <View style={{ flex: 1, paddingVertical: 8 }}>
                  <Text numberOfLines={1} style={{ ...type.bodyStrong, color: colors.label }}>{o.name}</Text>
                  <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{o.address}</Text>
                </View>
                {o.id === currentId ? <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor="#0a84ff" /> : null}
              </CardRow>
            ))}
          </Card>
          <Card>
            <CardRow
              first
              onPress={() => {
                onClose();
                router.push('/spaces/join');
              }}
            >
              <Glyph icon="sf:plus" />
              <Text style={{ flex: 1, ...type.body, color: colors.label }}>Join another org</Text>
            </CardRow>
          </Card>
    </BottomSheet>
  );
}

// Deterministic, muted org tile tint (same trick as message avatars).
const ORG_HUES = [211, 262, 174, 32, 340, 90];
function orgTint(id: string, dark: boolean): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${ORG_HUES[h % ORG_HUES.length]}, 50%, ${dark ? 34 : 40}%)`;
}

function OrgCard({ org, onSwitch, mode = 'home', query = '' }: { org: SpacesOrg; onSwitch: () => void; mode?: 'home' | 'dms' | 'search'; query?: string }) {
  const colors = useColors();
  const client = useOrgClient(org.address);
  // One read of the org for every tab (2026-12-14, lib/spaces/directory.ts):
  // the last-known list at once, and still there offline.
  const { spaces: all, rosters: members, unread, talkedWith, error } = useDirectory(org.address);
  const spaces = useMemo(() => all?.filter((s) => s.kind !== 'direct') ?? null, [all]);
  const directs = useMemo(() => all?.filter((s) => s.kind === 'direct') ?? [], [all]);

  useEffect(() => {
    void loadDirectory(client, org.address);
  }, [client, org.address]);

  // Coming back from a chat: the marks moved, so the badges must too.
  const listed = spaces !== null;
  useFocusEffect(
    useCallback(() => {
      // A new space, or one joined from Browse, reloads the list.
      if (takeSpacesChanged(org.address)) void loadDirectory(client, org.address, { changed: true });
      else if (listed) void refreshUnread(client, org.address);
    }, [client, org.address, listed]),
  );

  // The dot-and-count rule (desktop unread-badge.tsx): grey dot + unread count
  // when nothing is for you; red dot + for-you count when something is —
  // mentions, or every message in a DM.
  const badges = useMemo(
    () =>
      new Map(
        (unread?.spaces ?? []).map((u) => [
          u.spaceId,
          {
            unread: u.unreadRoots + u.threads.reduce((n, t) => n + t.unreadReplies, 0),
            mentions: u.unreadMentions + u.threads.reduce((n, t) => n + t.unreadMentions, 0),
          },
        ]),
      ),
    [unread],
  );
  const badgeFor = useCallback(
    (spaceId: string, direct: boolean): { unread: number; forYou: number } => {
      const u = badges.get(spaceId);
      return u ? { unread: u.unread, forYou: direct ? u.unread : u.mentions } : { unread: 0, forYou: 0 };
    },
    [badges],
  );
  /** The DM space with this member, if one exists yet. Your own id is the
      self-DM — one participant, so match on that instead of a pair. */
  const dms = useMemo(() => {
    const out = new Map<string, Space>();
    for (const d of directs) {
      const people = d.participants ?? [];
      if (people.length > 2 || !people.includes(org.memberId)) continue;
      const other = people.length === 1 ? org.memberId : people.find((p) => p !== org.memberId);
      if (other && !out.has(other)) out.set(other, d);
    }
    return out;
  }, [directs, org.memberId]);
  const dmWith = useCallback((memberId: string) => dms.get(memberId), [dms]);
  const deletedChats = useDeletedChats(org.address);

  // Under an admins-only invite policy a member's invite is refused, so Invite hides.
  const mayInvite = canInvite(useOrgSettings(client, org.address), org.role);

  const [openingDm, setOpeningDm] = useState<string | null>(null);
  const blockedIds = useBlockedIds(org.address);
  const blockedKey = [...blockedIds].join(',');

  const openSpace = useCallback(
    (space: Space) => router.push({ pathname: '/spaces/chat', params: { org: org.address, space: space.id, title: space.name, me: org.memberId } }),
    [org.address, org.memberId],
  );
  const openDm = useCallback(async (m: Member) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    const title = m.id === org.memberId ? `${m.displayName} (you)` : memberLabel(m);
    // An existing DM opens as is (2026-10-19): Harbor refuses to start one
    // with a deleted account, but the history you share stays readable.
    const existing = dmWith(m.id);
    if (existing) {
      router.push({ pathname: '/spaces/chat', params: { org: org.address, space: existing.id, title, me: org.memberId, kind: 'direct' } });
      return;
    }
    setOpeningDm(m.id);
    try {
      const { space } = await client.openDirect(m.id);
      router.push({ pathname: '/spaces/chat', params: { org: org.address, space: space.id, title, me: org.memberId, kind: 'direct' } });
    } catch (err) {
      // A one-off refusal, not the screen's state: an alert the user dismisses.
      Alert.alert("Couldn't open a conversation", friendlyError(err));
    } finally {
      setOpeningDm(null);
    }
  }, [client, dmWith, org.address, org.memberId]);

  const orgMembers = useMemo(() => {
    const seen = new Map<string, Member>();
    for (const list of members.values()) for (const m of list) if (!seen.has(m.id)) seen.set(m.id, m);
    // A deleted account (2026-10-19) stays only where you two actually talked:
    // a DM with messages in it. Otherwise there's nobody left to message.
    for (const m of seen.values()) if (m.deactivatedAt && !talkedWith.has(m.id)) seen.delete(m.id);
    // People you blocked (2026-10-20) leave the list; unblock from Account.
    for (const id of blockedIds) seen.delete(id);
    // Someone else's personal agent can't be messaged (2026-10-26).
    for (const m of [...seen.values()]) if (isOthersPersonalAgent(m, org.memberId)) seen.delete(m.id);
    // Nor a space connection's member (2026-12-12, #1465): Harbor refuses a DM with it.
    for (const m of [...seen.values()]) if (isConnectionMember(m)) seen.delete(m.id);
    // Nor anyone whose chat you deleted (2026-12-16, lib/spaces/deleted-chats.ts) — until they write again.
    for (const id of deletedChats) if (id !== org.memberId) seen.delete(id);
    // You first (the self-DM is your notes-to-self), then everyone by name.
    return [...seen.values()].sort((a, b) =>
      a.id === org.memberId ? -1 : b.id === org.memberId ? 1 : a.displayName.localeCompare(b.displayName),
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- blockedKey stands for blockedIds
  }, [members, org.memberId, talkedWith, blockedKey, deletedChats]);

  const people = orgMembers.filter((m) => !m.deactivatedAt).length;
  // Collapsible sections (Slack): remembered per org; only on Home. A
  // collapsed section still says how much is waiting inside it.
  const collapseKey = `collapsed:${org.id}`;
  type Collapsed = { spaces?: boolean; dms?: boolean; agents?: boolean };
  const [collapsed, setCollapsed] = useState<Collapsed>(() => peekValue<Collapsed>(collapseKey) ?? {});
  useEffect(() => {
    void loadValue<Collapsed>(collapseKey).then((v) => v && setCollapsed(v));
  }, [collapseKey]);
  const toggle = (section: 'spaces' | 'dms' | 'agents') => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setCollapsed((prev) => {
      const next = { ...prev, [section]: !prev[section] };
      saveValue(collapseKey, next);
      return next;
    });
  };
  const canCollapse = mode === 'home';
  const spacesClosed = canCollapse && Boolean(collapsed.spaces);
  const dmsClosed = canCollapse && Boolean(collapsed.dms);
  const agentsClosed = canCollapse && Boolean(collapsed.agents);
  // A deleted chat with a new message comes back.
  useEffect(() => {
    if (deletedChats.size === 0) return;
    restoreChats(org.address, (id) => {
      const dm = dmWith(id);
      return dm ? badgeFor(dm.id, true).unread : 0;
    });
  }, [deletedChats, dmWith, badgeFor, org.address]);

  const sum = (badges: { unread: number; forYou: number }[]) =>
    badges.reduce((t, b) => ({ unread: t.unread + b.unread, forYou: t.forYou + b.forYou }), { unread: 0, forYou: 0 });
  const spacesWaiting = sum((spaces ?? []).map((sp) => badgeFor(sp.id, false)));
  const waitingIn = (list: Member[]) => sum(list.map((m) => { const dm = dmWith(m.id); return dm ? badgeFor(dm.id, true) : { unread: 0, forYou: 0 }; }));

  const q = query.trim().toLowerCase();
  // The org's search (#1606): asked only on the Search tab, and only once the query is worth asking.
  const search = useOrgSearch(client, mode === 'search' ? query : '');
  const names = useMemo(() => {
    const out = new Map<string, string>();
    for (const list of members.values()) for (const m of list) if (!out.has(m.id)) out.set(m.id, m.displayName);
    return out;
  }, [members]);
  const avatarOf = useCallback((id: string) => {
    for (const list of members.values()) for (const m of list) if (m.id === id) return m.avatarUrl;
    return undefined;
  }, [members]);
  /** Each hit's space or DM, by id: a DM is named for the other person, your own for you. */
  const places = useMemo(() => {
    const out = new Map<string, SearchPlace>();
    for (const sp of spaces ?? []) out.set(sp.id, { id: sp.id, name: sp.name, direct: false, archived: Boolean(sp.archived) });
    for (const d of directs) {
      const other = d.participants?.find((p) => p !== org.memberId) ?? org.memberId;
      out.set(d.id, { id: d.id, name: names.get(other) ?? d.name, direct: true, other });
    }
    return out;
  }, [spaces, directs, names, org.memberId]);
  const shownSpaces = mode === 'dms' ? null : mode === 'search' && q ? (spaces?.filter((s) => s.name.toLowerCase().includes(q)) ?? null) : spaces;
  // Home leaves out deactivated and removed members (2026-12-16, Gagan); the DMs tab and search keep them, with your history.
  const listedMembers = mode === 'home' ? orgMembers.filter((m) => !isDeparted(m)) : orgMembers;
  const shownMembers = mode === 'search' && q ? listedMembers.filter((m) => m.displayName.toLowerCase().includes(q)) : listedMembers;
  const namesMatched = (shownSpaces?.length ?? 0) > 0 || shownMembers.length > 0;
  // People and your agents in their own sections (2026-11-09, as the desktop's sidebar has them).
  const shownPeople = shownMembers.filter((m) => m.kind !== 'agent');
  const shownAgents = shownMembers.filter((m) => m.kind === 'agent');
  // Home's Agents section (2026-11-13). The desktop lists the agents you have a
  // DM with; the phone has no per-DM activity time, so unread first, then those
  // DMs, then by name, capped at five so Home stays short. "View all agents"
  // reaches the rest.
  const HOME_AGENTS = 5;
  const agentRank = (m: Member) => {
    const dm = dmWith(m.id);
    return dm && badgeFor(dm.id, true).unread > 0 ? 0 : dm ? 1 : 2;
  };
  const homeAgents = [...shownAgents].sort((a, b) => agentRank(a) - agentRank(b) || a.displayName.localeCompare(b.displayName)).slice(0, HOME_AGENTS);
  // Others' agents after yours, filling the five (2026-11-13, Gagan: "I only see
  // my agents"): the ones in spaces you share, as the desktop Agents page finds
  // them. Harbor refuses a DM with an agent you don't own (the reach rule,
  // 2026-11-09), so they open their read-only page instead, under their owner's name.
  const othersAgents = useMemo(() => {
    const seen = new Map<string, Member>();
    for (const list of members.values()) for (const m of list) if (m.kind === 'agent' && !seen.has(m.id) && !isDeparted(m) && !isConnectionMember(m) && isOthersPersonalAgent(m, org.memberId)) seen.set(m.id, m);
    for (const id of blockedIds) seen.delete(id);
    return [...seen.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- blockedKey stands for blockedIds
  }, [members, org.memberId, blockedKey]);
  const ownerName = (m: Member) => {
    if (!m.ownerId) return 'Built in';
    const owner = names.get(m.ownerId);
    return owner ? `${owner}’s` : 'Someone else’s';
  };
  const homeOthers = othersAgents.slice(0, Math.max(0, HOME_AGENTS - homeAgents.length));
  const agentsLink = useMemo(() => ({ org: org.address, me: org.memberId }), [org.address, org.memberId]);

  // Delete chat (2026-12-16, Gagan): off your lists on this phone. Harbor
  // keeps a DM for both people and can't delete one, so the words say so.
  const confirmDeleteChat = useCallback((m: Member) => {
    Alert.alert(
      'Delete chat?',
      `Your chat with ${memberLabel(m)} leaves your lists on this phone. ${m.kind === 'agent' ? 'Its' : 'Their'} copy stays, and a new message brings it back.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            deleteChat(org.address, m.id);
          },
        },
      ],
    );
  }, [org.address]);

  // Long-press an agent on Home (2026-12-14, Gagan): Message where a tap would, View agent, and
  // Edit agent for its owner (Harbor lets only the owner change it; agent.tsx opens with the name in focus).
  const agentMenu = useCallback((m: Member, canMessage: boolean) => {
    const page = { pathname: '/spaces/agent' as const, params: { ...agentsLink, agent: m.id, title: m.displayName } };
    const acts = [
      ...(canMessage ? [{ label: 'Message', run: () => void openDm(m) }] : []),
      { label: 'View agent', run: () => router.push(page) },
      ...(m.ownerId === org.memberId && !isDeparted(m) ? [{ label: 'Edit agent', run: () => router.push({ ...page, params: { ...page.params, edit: '1' } }) }] : []),
      ...(dmWith(m.id) ? [{ label: 'Delete chat', destructive: true, run: () => confirmDeleteChat(m) }] : []),
    ];
    if (process.env.EXPO_OS === 'ios') {
      const del = acts.findIndex((a) => 'destructive' in a);
      ActionSheetIOS.showActionSheetWithOptions(
        { title: m.displayName, options: [...acts.map((a) => a.label), 'Cancel'], cancelButtonIndex: acts.length, ...(del >= 0 ? { destructiveButtonIndex: del } : {}) },
        (i) => acts[i]?.run(),
      );
      return;
    }
    Alert.alert(m.displayName, undefined, [{ text: 'Cancel', style: 'cancel' }, ...acts.map((a) => ({ text: a.label, onPress: a.run, ...('destructive' in a ? { style: 'destructive' as const } : {}) }))], { cancelable: true });
  }, [agentsLink, openDm, org.memberId, dmWith, confirmDeleteChat]);
  // Long-press a person (2026-12-16): Message, and Delete chat once you have one.
  const personMenu = useCallback((m: Member) => {
    if (m.id === org.memberId || !dmWith(m.id)) return;
    const label = memberLabel(m);
    if (process.env.EXPO_OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { title: label, options: ['Message', 'Delete chat', 'Cancel'], cancelButtonIndex: 2, destructiveButtonIndex: 1 },
        (i) => (i === 0 ? void openDm(m) : i === 1 ? confirmDeleteChat(m) : undefined),
      );
      return;
    }
    Alert.alert(label, undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Message', onPress: () => void openDm(m) }, { text: 'Delete chat', style: 'destructive', onPress: () => confirmDeleteChat(m) }], { cancelable: true });
  }, [dmWith, openDm, confirmDeleteChat, org.memberId]);
  const ownAgentMenu = useCallback((m: Member) => agentMenu(m, true), [agentMenu]);

  const memberRow = (m: Member, i: number, onLongPress?: (m: Member) => void) => {
    const dm = dmWith(m.id);
    const badge = dm ? badgeFor(dm.id, true) : { unread: 0, forYou: 0 };
    return (
      <MemberRow
        key={m.id}
        member={m}
        self={m.id === org.memberId}
        first={i === 0}
        unread={badge.unread}
        forYou={badge.forYou}
        opening={openingDm === m.id}
        disabled={openingDm !== null}
        onOpen={openDm}
        {...(onLongPress ? { onLongPress } : {})}
      />
    );
  };

  const otherAgentRow = (m: Member, i: number) => (
    <CardRow key={m.id} first={i === 0} onPress={() => router.push({ pathname: '/spaces/agent', params: { ...agentsLink, agent: m.id, title: m.displayName } })} onLongPress={() => agentMenu(m, false)}>
      <Avatar id={m.id} name={m.displayName} size={28} url={m.avatarUrl} agent={isAgentFace(m)} />
      <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{m.displayName}</Text>
      <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel, maxWidth: '40%' }}>{ownerName(m)}</Text>
      <Chevron />
    </CardRow>
  );

  // People, then your agents: every member is one tap from a DM (a DM is a
  // `direct` space — openDirect is get-or-create, idempotent). Your own row
  // opens the self-DM: notes to self, on the server, for every device and your agent.
  const memberSections = (sections: { key: 'dms' | 'agents'; text: string; list: Member[]; closed: boolean }[]) =>
    sections.map(({ key, text, list, closed }) => list.length > 0 ? (
      <View key={key} style={{ gap: 8 }}>
        <SectionLabel text={text} collapsed={closed} onToggle={canCollapse ? () => toggle(key) : undefined} waiting={waitingIn(list)} />
        {closed ? null : <Card>{list.map((m, i) => memberRow(m, i, key === 'agents' ? ownAgentMenu : personMenu))}</Card>}
      </View>
    ) : null);

  return (
    <View style={{ gap: 24 }}>
      {mode === 'home' ? (
        <>
      {/* Org identity: a plain card — tile, name, one quiet line of facts. */}
      <Card radius={32 /* near-concentric with the 44pt logo and its 14pt inset */}>
        <Pressable
          onPress={() => {
            if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
            onSwitch();
          }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
        >
          <OrgLogo org={org} />
          <View style={{ flex: 1, gap: 1 }}>
            <Text numberOfLines={1} style={{ ...type.title, color: colors.label }}>{org.name}</Text>
            <Text style={{ ...type.caption, color: colors.secondaryLabel }}>
              {[
                org.role === 'admin' ? 'Admin' : 'Member',
                people > 0 ? `${people} ${people === 1 ? 'person' : 'people'}` : null,
                spaces ? `${spaces.length} ${spaces.length === 1 ? 'space' : 'spaces'}` : null,
              ].filter(Boolean).join(' · ')}
            </Text>
          </View>
          <Image source="sf:chevron.up.chevron.down" style={{ width: 11, height: 15 }} tintColor={colors.tertiaryLabel} />
        </Pressable>
      </Card>
        </>
      ) : null}

      <StatusBanner error={error} />
      {/* Skeletons (2026-12-14): the sections' shape while the first list loads; on DMs, the people rows while rosters arrive. */}
      {spaces === null && !error ? (
        mode === 'dms' ? <SkeletonRows count={6} label leading="avatar" /> : (
          <>
            <SkeletonRows count={4} label />
            <SkeletonRows count={3} label leading="avatar" />
          </>
        )
      ) : mode === 'dms' && members.size === 0 && (all?.length ?? 0) > 0 && !error ? (
        <SkeletonRows count={6} label leading="avatar" />
      ) : null}

      {/* Spaces */}
      {shownSpaces !== null && (mode !== 'search' || shownSpaces.length > 0) ? (
        <View style={{ gap: 8 }}>
          <SectionLabel text="Spaces" collapsed={spacesClosed} onToggle={canCollapse ? () => toggle('spaces') : undefined} waiting={spacesWaiting} />
          {spacesClosed ? null : (
          <Card>
            {shownSpaces.map((space, i) => {
              const badge = badgeFor(space.id, false);
              return <SpaceRow key={space.id} space={space} first={i === 0} unread={badge.unread} forYou={badge.forYou} onOpen={openSpace} />;
            })}
            {shownSpaces.length === 0 && mode !== 'home' ? (
              <Text style={{ ...type.body, color: colors.tertiaryLabel, padding: 14 }}>No spaces in this org yet.</Text>
            ) : null}
            {/* New space and Browse (2026-11-02): last rows of the list, as Slack does. */}
            {mode === 'home' ? (
              <>
                <CardRow first={shownSpaces.length === 0} onPress={() => router.push({ pathname: '/spaces/new-space', params: { org: org.address, me: org.memberId } })}>
                  <Glyph icon="sf:plus" />
                  <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>New space</Text>
                </CardRow>
                <CardRow onPress={() => router.push({ pathname: '/spaces/browse', params: { org: org.address, me: org.memberId } })}>
                  <Glyph icon="sf:safari" />
                  <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>Browse spaces</Text>
                </CardRow>
              </>
            ) : null}
          </Card>
          )}
        </View>
      ) : null}

      {/* People before agents, on every tab (2026-11-30: the org restore in #1424
          dropped this call, so the phone listed only agents). */}
      {memberSections([
        { key: 'dms', text: 'People', list: shownPeople, closed: dmsClosed },
        ...(mode === 'home' ? [] : [{ key: 'agents' as const, text: 'Agents', list: shownAgents, closed: agentsClosed }]),
      ])}

      {/* Agents last on Home (2026-11-13, Gagan: Spaces, People, then Agents on
          the phone, not the desktop sidebar's Agents first): yours, then
          others', then Add agent and View all agents. Shown even with none
          yet, so Add agent is always one tap away. */}
      {mode === 'home' && spaces !== null ? (
        <View style={{ gap: 8 }}>
          <SectionLabel text="Agents" collapsed={agentsClosed} onToggle={() => toggle('agents')} waiting={waitingIn(shownAgents)} />
          {agentsClosed ? null : (
          <Card>
            {homeAgents.map((m, i) => memberRow(m, i, ownAgentMenu))}
            {homeOthers.map((m, i) => otherAgentRow(m, homeAgents.length + i))}
            <CardRow first={homeAgents.length + homeOthers.length === 0} onPress={() => router.push({ pathname: '/spaces/new-agent', params: agentsLink })}>
              <Glyph icon="sf:plus" />
              <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>Add agent</Text>
            </CardRow>
            <CardRow onPress={() => router.push({ pathname: '/spaces/agents', params: agentsLink })}>
              <Glyph icon="sf:cpu" />
              <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>View all agents</Text>
              <Chevron />
            </CardRow>
          </Card>
          )}
        </View>
      ) : null}
      {/* An invite is to the org (harbor, 2026-10-19), so it sits with the org, under everything. */}
      {mode === 'home' && mayInvite ? (
        <Card>
          <CardRow first onPress={() => router.push({ pathname: '/spaces/invite', params: { org: org.address } })}>
            <Glyph icon="sf:person.badge.plus" />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>Invite people to {org.name}</Text>
            <Chevron />
          </CardRow>
        </Card>
      ) : null}
      {mode === 'search' && q ? (
        <>
          <SearchHits search={search} org={org.address} me={org.memberId} places={places} names={names} avatarOf={avatarOf} />
          {/* A name match is a result: "No results" only when nothing matched at all. */}
          {namesMatched ? (
            search.error || search.searching ? <SearchStatus search={search} query={query} /> : null
          ) : search.asked ? (
            <SearchStatus search={search} query={query} />
          ) : (
            <Text style={{ ...type.body, textAlign: 'center', color: colors.tertiaryLabel, paddingTop: 24 }}>No results for “{query.trim()}”</Text>
          )}
        </>
      ) : null}
    </View>
  );
}

/**
 * The org's logo: a circle — the org's picture when it has one (GET
 * /v1/org/logo, shown to every member), else its initial on the org tint.
 * Admins tap it to choose or remove one; the org refuses anyone else.
 */
export function OrgLogo({ org, size = 44, readOnly }: { org: SpacesOrg; size?: number; readOnly?: boolean }) {
  const colors = useColors();
  const key = `orgLogoUrl:${org.id}`;
  const [logo, setLogo] = useState<string | null>(() => peekValue<string | null>(key) ?? null);
  const [busy, setBusy] = useState(false);
  const client = useOrgClient(org.address);
  const apply = useCallback(
    (url: string | null) => {
      setLogo(url);
      saveValue<string | null>(key, url);
    },
    [key],
  );
  useEffect(() => {
    let cancelled = false;
    void loadValue<string | null>(key).then((v) => !cancelled && v && setLogo((prev) => prev ?? v));
    // 404 on an org without the route: keep the initial, say nothing.
    client.getOrgLogo().then((url) => !cancelled && apply(url ?? null)).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, key, apply]);

  const run = (work: () => Promise<void>) => {
    setBusy(true);
    work()
      .catch((err) => Alert.alert("Couldn't update the logo", friendlyError(err)))
      .finally(() => setBusy(false));
  };
  const choose = () =>
    run(async () => {
      const image = await pickProfileImage();
      if (image) apply(await client.setOrgLogo(image));
    });
  const remove = () =>
    run(async () => {
      await client.clearOrgLogo();
      apply(null);
    });
  const onPress = () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    const options = logo ? ['Choose photo', 'Remove logo', 'Cancel'] : ['Choose photo', 'Cancel'];
    if (process.env.EXPO_OS !== 'ios') {
      Alert.alert('Org logo', undefined, [
        { text: 'Choose photo', onPress: choose },
        ...(logo ? [{ text: 'Remove logo', style: 'destructive' as const, onPress: remove }] : []),
        { text: 'Cancel', style: 'cancel' as const },
      ]);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions(
      { title: 'Org logo', message: 'Everyone in the org sees this.', options, cancelButtonIndex: options.length - 1, destructiveButtonIndex: logo ? 1 : undefined },
      (i) => {
        if (i === 0) choose();
        else if (logo && i === 1) remove();
      },
    );
  };

  const face = (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: orgTint(org.id, colors.isDark), opacity: busy ? 0.5 : 1 }}>
      <Text style={{ fontSize: size * 0.43, fontWeight: '700', color: '#ffffff' }}>{(org.name[0] ?? '?').toUpperCase()}</Text>
      {logo ? <AuthedImage url={logo} style={{ position: 'absolute', top: 0, left: 0, width: size, height: size }} /> : null}
    </View>
  );
  // Only admins can change it (Harbor policy.canSetOrgLogo).
  if (readOnly || org.role !== 'admin') return face;
  return (
    <Pressable disabled={busy} onPress={onPress} hitSlop={6} style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}>
      {face}
    </Pressable>
  );
}

/**
 * Section header — the small caps line Settings uses. With onToggle it is a
 * button: a chevron that points down when open and right when collapsed, and
 * what's waiting inside when it is closed.
 */
function SectionLabel({ text, collapsed, onToggle, waiting }: {
  text: string;
  collapsed?: boolean;
  onToggle?: () => void;
  waiting?: { unread: number; forYou: number };
}) {
  const colors = useColors();
  const label = <Text style={{ ...type.section, color: colors.secondaryLabel }}>{text}</Text>;
  if (!onToggle) return <View style={{ paddingHorizontal: 16 }}>{label}</View>;
  return (
    <View style={{ gap: 14 }}>
      <Pressable
        onPress={() => {
          if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
          onToggle();
        }}
        hitSlop={{ top: 10, bottom: 10 }}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, minHeight: 22, opacity: pressed ? 0.6 : 1 })}
      >
        {label}
        <Image source={collapsed ? 'sf:chevron.right' : 'sf:chevron.down'} style={{ width: 10, height: 10 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
        <View style={{ flex: 1 }} />
        {collapsed && waiting ? <UnreadBadge badge={waiting} /> : null}
      </Pressable>
      {/* Closed, a hairline stands in for the list — it separates one closed section from the next. */}
      {collapsed ? <View style={{ height: 0.5, marginHorizontal: 16, backgroundColor: colors.separator }} /> : null}
    </View>
  );
}

/** A flat grouped surface (iOS Settings): no shadow, no border — the ground does the work. */
function Card({ children, radius = 20 }: { children: ReactNode; radius?: number }) {
  const colors = useColors();
  return <View style={{ borderRadius: radius, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>{children}</View>;
}

/** 46pt row with a hairline inset past the leading glyph. */
function CardRow({ children, onPress, onLongPress, first, disabled, dimmed }: {
  children: ReactNode;
  onPress: () => void;
  /** A row's menu (2026-12-14, Home's agents), also offered to VoiceOver as an action. */
  onLongPress?: () => void;
  first?: boolean;
  disabled?: boolean;
  dimmed?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      disabled={disabled}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      {...(onLongPress
        ? {
            onLongPress: () => {
              if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onLongPress();
            },
            accessibilityActions: [{ name: 'longpress', label: 'Options' }],
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => e.nativeEvent.actionName === 'longpress' && onLongPress(),
          }
        : {})}
      style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent', opacity: dimmed ? 0.5 : 1 })}
    >
      {first ? null : <View style={{ height: 0.5, marginLeft: 54, backgroundColor: colors.separator }} />}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14 }}>{children}</View>
    </Pressable>
  );
}

// The list's rows, memoized (2026-12-14): an unread count that moved drew all
// of them again, in every tab, each time you came back from a chat. They take
// plain values and callbacks that hold still, so only the row it is on redraws.
const SpaceRow = memo(function SpaceRow({ space, first, unread, forYou, onOpen }: {
  space: Space;
  first: boolean;
  unread: number;
  forYou: number;
  onOpen: (space: Space) => void;
}) {
  const colors = useColors();
  return (
    <CardRow first={first} onPress={() => onOpen(space)}>
      <Glyph icon="sf:number" />
      <Text numberOfLines={1} style={{ flex: 1, ...type.body, fontWeight: unread > 0 ? '600' : '400', color: colors.label }}>{space.name}</Text>
      <UnreadBadge badge={{ unread, forYou }} />
    </CardRow>
  );
});

const MemberRow = memo(function MemberRow({ member: m, self, first, unread, forYou, opening, disabled, onOpen, onLongPress }: {
  member: Member;
  self: boolean;
  first: boolean;
  unread: number;
  forYou: number;
  /** Its DM is being made. */
  opening: boolean;
  /** Someone's is, so no row can be tapped. */
  disabled: boolean;
  onOpen: (m: Member) => void;
  onLongPress?: (m: Member) => void;
}) {
  const colors = useColors();
  return (
    <CardRow first={first} disabled={disabled} dimmed={disabled && !opening} onPress={() => onOpen(m)} {...(onLongPress ? { onLongPress: () => onLongPress(m) } : {})}>
      <Avatar id={m.id} name={m.displayName} size={28} url={m.avatarUrl} agent={isAgentFace(m)} />
      <Text numberOfLines={1} style={{ flex: 1, ...type.body, fontWeight: unread > 0 ? '600' : '400', color: colors.label }}>
        {m.displayName}
        {self ? <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}> (you)</Text> : null}
        {m.deactivatedAt ? <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}> (deactivated)</Text> : null}
      </Text>
      {opening ? <ActivityIndicator size="small" /> : unread > 0 ? <UnreadBadge badge={{ unread, forYou }} /> : null}
    </CardRow>
  );
});

/** A bare symbol in the leading column — same width as an avatar, no tile. */
function Glyph({ icon }: { icon: string }) {
  const colors = useColors();
  return (
    <View style={{ width: 28, alignItems: 'center' }}>
      <Image source={icon} style={{ width: 17, height: 17 }} tintColor={colors.secondaryLabel} />
    </View>
  );
}

function Chevron() {
  const colors = useColors();
  return <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} />;
}

/** Unread: a plain grey count, or a small red pill when it's for you. */
export function UnreadBadge({ badge }: { badge: { unread: number; forYou: number } }) {
  const colors = useColors();
  if (badge.unread <= 0) return null;
  const forYou = badge.forYou > 0;
  const figure = forYou ? badge.forYou : badge.unread;
  const text = figure > 99 ? '99+' : String(figure);
  if (!forYou) return <Text style={{ ...type.caption, color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{text}</Text>;
  return (
    <View style={{ minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#ff3b30' }}>
      <Text style={{ fontSize: 12, fontWeight: '600', color: '#ffffff', fontVariant: ['tabular-nums'] }}>{text}</Text>
    </View>
  );
}
