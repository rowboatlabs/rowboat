import { currentStatus, memberUrl, notificationsPaused, type Member, type Space } from '@rowboat/spaces-protocol';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, View } from 'react-native';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { StatusBanner } from '@/components/status-banner';
import { peekValue } from '@/lib/spaces/cache';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { useBlockedIds } from '@/lib/spaces/moderation';
import { isDeparted, memberLabel } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail } from '@/components/skeleton';

// One person's profile (2026-11-30, the desktop's MemberProfilePopover): who
// they are, whether they're around, the spaces you share, and a message. Opened
// from a name, avatar or mention in a message, and from Members. Agents have
// their own page (agent.tsx); lib/spaces/open-member.ts picks.
export default function MemberScreen() {
  const colors = useColors();
  const { org, me, member: id } = useLocalSearchParams<{ org: string; me: string; member: string }>();
  const client = useOrgClient(org);
  const blocked = useBlockedIds(org).has(id);

  // The rosters Home saved paint the page before the server answers.
  const [member, setMember] = useState<Member | null>(
    () => peekValue<[string, Member[]][]>(`orgMembers:${org}`)?.flatMap(([, list]) => list).find((m) => m.id === id) ?? null,
  );
  /** Absent from older servers: no presence line then. */
  const [online, setOnline] = useState<boolean>();
  const [shared, setShared] = useState<Space[] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const roster = client.orgRoster().then(({ members, onlinePeople }) => {
        if (cancelled) return;
        setMember((prev) => members.find((m) => m.id === id) ?? prev);
        setOnline(onlinePeople?.includes(id));
        setLoaded(true);
        setError(null);
      });
      const places = client.listSpaces().then(async (all) => {
        const spaces = all.filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name));
        const rosters = await Promise.all(spaces.map((s) => client.listMembers(s.id).catch(() => [] as Member[])));
        if (!cancelled) setShared(spaces.filter((_, i) => rosters[i]!.some((m) => m.id === id)));
      });
      Promise.all([roster, places]).catch((err) => {
        if (cancelled) return;
        setError(err);
        setLoaded(true);
      });
      return () => {
        cancelled = true;
      };
    }, [client, id]),
  );

  const [opening, setOpening] = useState(false);
  const message = async () => {
    if (opening || !member) return;
    setOpening(true);
    try {
      const { space } = await client.openDirect(id);
      router.push({ pathname: '/spaces/chat', params: { org, space: space.id, title: id === me ? `${member.displayName} (you)` : memberLabel(member), me, kind: 'direct' } });
    } catch (err) {
      Alert.alert("Couldn't open a conversation", friendlyError(err));
    } finally {
      setOpening(false);
    }
  };

  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    await Clipboard.setStringAsync(memberUrl(org, id));
    if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const self = id === me;
  const gone = !!member && isDeparted(member);
  const status = gone ? undefined : currentStatus(member?.availability);
  const paused = !gone && notificationsPaused(member?.availability);
  const presence = gone ? null : [online === undefined ? null : online ? 'Online' : 'Away', paused ? 'Notifications paused' : null].filter(Boolean).join(' · ');
  const canMessage = !!member && !gone && !blocked;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
    >
      <Stack.Screen options={{ title: 'Profile' }} />
      <StatusBanner error={error} />

      {member ? (
        <View style={{ alignItems: 'center', gap: 6 }}>
          <View style={{ marginBottom: 4 }}>
            <Avatar id={id} name={member.displayName} size={96} url={member.avatarUrl} agent={isAgentFace(member)} />
            {online && !gone ? (
              <View style={{ position: 'absolute', right: 4, bottom: 4, width: 20, height: 20, borderRadius: 10, backgroundColor: '#34c759', borderWidth: 3, borderColor: colors.groupedBackground }} />
            ) : null}
          </View>
          <Text selectable style={{ ...type.title, textAlign: 'center', color: colors.label }}>
            {memberLabel(member)}
            {self ? <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}> (you)</Text> : null}
          </Text>
          {member.title ? <Text selectable style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>{member.title}</Text> : null}
          {presence ? <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{presence}</Text> : null}
          {status ? (
            <View style={{ marginTop: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.card }}>
              <Text style={{ ...type.body, color: colors.label }}>{[status.emoji, status.text].filter(Boolean).join(' ')}</Text>
            </View>
          ) : null}
        </View>
      ) : loaded ? (
        error ? null : <Text style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>This person is no longer here.</Text>
      ) : (
        <SkeletonDetail avatar />
      )}

      {member ? (
        <Group footer={blocked ? 'You blocked this person. Unblock them in Account → Blocked users.' : undefined}>
          {canMessage ? (
            <Row first onPress={() => void message()} disabled={opening}>
              <Glyph icon="sf:bubble.left" />
              <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{self ? 'Notes to self' : `Message ${member.displayName}`}</Text>
              {opening ? <ActivityIndicator /> : <Chevron />}
            </Row>
          ) : null}
          {self ? (
            <Row first={!canMessage} onPress={() => router.push('/spaces/account')}>
              <Glyph icon="sf:pencil" />
              <Text style={{ flex: 1, ...type.body, color: colors.label }}>Edit profile</Text>
              <Chevron />
            </Row>
          ) : null}
          <Row first={!canMessage && !self} onPress={() => void copyLink()}>
            <Glyph icon={copied ? 'sf:checkmark' : 'sf:link'} />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>{copied ? 'Copied' : 'Copy profile link'}</Text>
          </Row>
        </Group>
      ) : null}

      {member && !gone ? (
        <Group label="Role">
          <Row first>
            <Glyph icon="sf:person" />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>{member.role === 'admin' ? 'Admin' : member.guest ? 'Guest' : 'Member'}</Text>
          </Row>
        </Group>
      ) : null}

      {member && !gone && shared && shared.length > 0 ? (
        <Group label={self ? 'Your spaces' : 'Spaces you share'}>
          {shared.map((s, i) => (
            <Row key={s.id} first={i === 0} onPress={() => router.push({ pathname: '/spaces/chat', params: { org, space: s.id, title: s.name, me } })}>
              <Glyph icon="sf:number" />
              <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{s.name}</Text>
              <Chevron />
            </Row>
          ))}
        </Group>
      ) : null}
    </ScrollView>
  );
}
