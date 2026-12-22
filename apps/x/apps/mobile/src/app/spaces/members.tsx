import { Stack, router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { CommonActions } from 'expo-router/react-navigation';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, ScrollView, Text, TextInput } from 'react-native';
import { isConnectionMember, type Member, type MemberRole, type Reporting, type Space } from '@rowboat/spaces-protocol';
import { SpacesLive } from '@x/spaces-client';

import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { DriPicker } from '@/components/dri-picker';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { StatusBanner } from '@/components/status-banner';
import { useSpacesAccount } from '@/lib/spaces/account';
import { autonomyLine } from '@/lib/spaces/autonomy';
import { peekRoster, peekValue, saveRoster, saveValue } from '@/lib/spaces/cache';
import { friendlyError, isNetworkError } from '@/lib/spaces/errors';
import { markSpacesChanged, canInvite, useOrg, useOrgClient, useOrgSettings } from '@/lib/spaces/invites';
import { isDeparted, memberLabel } from '@/lib/spaces/profiles';
import { openMember } from '@/lib/spaces/open-member';
import { reportingHere, reportsToFooter, reportsToName, visitorCaption, visitorHome } from '@/lib/spaces/reporting';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

/** A roster row; the cached roster may predate roles, so the role is optional until the server answers. */
type RosterMember = Member & { role?: MemberRole };

// A space's people (2026-11-02, desktop's members popover): who's here, and
// on top, Invite (a link, for people not in the org yet) and Add people (org
// members, people or agents). A DM's membership is fixed and an archived
// space takes no one new, so neither shows there.
//
// Who runs it (2026-12-02, autonomous spaces; harbor spec §5): a shared space
// is regular or autonomous, run by its DRI, a team agent. Any member may name
// another DRI or make it regular again, as any member renames it; there is no
// owner. The charter is CHARTER.md in Files, edited as any file.
//
// Reports to (2026-12-22, #1774; desktop #1764, harbor spec §5): which space
// this one reports to and which report to it, read-only. Harbor lets only an
// org admin in both spaces set it, and that stays on the desktop and web. A
// visiting agent's row says which space it is from.
export default function MembersScreen() {
  const colors = useColors();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ org: string; space: string; title: string; me: string }>();
  const client = useOrgClient(params.org);
  const org = useOrg(params.org);
  const settings = useOrgSettings(client, params.org);
  const mayInvite = canInvite(settings, org?.role);

  const [members, setMembers] = useState<RosterMember[] | null>(() => peekRoster(params.org, params.space) ?? null);
  // Roles come only from the server's answer: no admin act runs on a cached role.
  const [orgAdminCount, setOrgAdminCount] = useState<number>();
  const [fresh, setFresh] = useState(false);
  const [space, setSpace] = useState<Space | undefined>(() =>
    peekValue<Space[]>(`spaces:${params.org}`)?.find((s) => s.id === params.space),
  );
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const account = useSpacesAccount();
  // The org's roster, for the team agents that may be named DRI (any in the org, not only this space's).
  const [orgMembers, setOrgMembers] = useState<Member[]>([]);
  const [choosingDri, setChoosingDri] = useState(false);
  // The reader's spaces, to say where a visiting agent is from, and Harbor's reporting view, which names
  // the spaces involved even when the reader is in neither. Absent from servers before #1764.
  const [allSpaces, setAllSpaces] = useState<Space[]>(() => peekValue<Space[]>(`spaces:${params.org}`) ?? []);
  const [reporting, setReporting] = useState<Reporting>();
  const reloadReporting = useCallback(
    () => client.getReporting(params.space).then(setReporting).catch(() => {}),
    [client, params.space],
  );

  const reloadMembers = useCallback(
    () =>
      client.listMembers(params.space).then((list) => {
        setMembers(list);
        setFresh(true);
        saveRoster(params.org, params.space, list);
      }),
    [client, params.org, params.space],
  );

  // Reloads on focus: coming back from Add people, the new faces are here.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void client.orgRoster().then(({ members }) => {
        if (cancelled) return;
        setOrgAdminCount(members.filter(m => m.role === 'admin' && !isDeparted(m)).length);
        setOrgMembers(members);
      }).catch(() => {});
      client
        .listMembers(params.space)
        .then((list) => {
          if (cancelled) return;
          setMembers(list);
          setFresh(true);
          saveRoster(params.org, params.space, list);
          setError(null);
        })
        .catch((err) => !cancelled && !isNetworkError(err) && setError(friendlyError(err)));
      client
        .listSpaces({ includeDirect: true })
        .then((list) => {
          if (cancelled) return;
          setAllSpaces(list);
          setSpace(list.find((s) => s.id === params.space));
        })
        .catch(() => {});
      void reloadReporting();
      return () => {
        cancelled = true;
      };
    }, [client, params.org, params.space, reloadReporting]),
  );

  const sorted = useMemo(
    () => [...(members ?? [])].sort((a, b) =>
      a.id === params.me ? -1 : b.id === params.me ? 1 : a.displayName.localeCompare(b.displayName),
    ),
    [members, params.me],
  );
  const shared = space !== undefined && space.kind !== 'direct';
  const open = shared && !space.archived;
  const name = space?.name ?? params.title;
  const isAdmin = shared && fresh && members?.find((m) => m.id === params.me)?.role === 'admin';

  // The space as it now stands, everywhere this phone shows it: this screen,
  // Home's saved list (Home reloads on focus), and the chat underneath, whose
  // title rides in its params.
  const applySpace = (next: Space) => {
    setSpace(next);
    const saved = peekValue<Space[]>(`spaces:${params.org}`);
    if (saved) saveValue(`spaces:${params.org}`, saved.map((s) => (s.id === next.id ? next : s)));
    markSpacesChanged(params.org);
    for (const route of navigation.getState()?.routes ?? []) {
      const p = route.params as { space?: string } | undefined;
      if (route.name === 'chat' && p?.space === next.id) {
        navigation.dispatch({ ...CommonActions.setParams({ title: next.name }), source: route.key });
      }
    }
  };

  // Live (2026-12-02, autonomous spaces): who runs the space can change while this screen is open, from the
  // desktop, another member, or the DRI leaving. `space_autonomy_changed` carries the whole space, as
  // `space_renamed` does, so either is applied as it stands. The ref keeps the socket from following applySpace.
  // Reports to (2026-12-22, #1774) comes the same way, `space_reports_to_changed` with the whole row; the
  // visitor it brings or sends away is a `membership` event of its own, and both change who reports here.
  const applyRef = useRef(applySpace);
  const reloadRef = useRef(() => {});
  useEffect(() => {
    applyRef.current = applySpace;
    reloadRef.current = () => {
      void reloadMembers().catch(() => {});
      void reloadReporting();
    };
  });
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${params.org}`, token: () => account.getAccessToken() });
    const off = live.subscribe(params.space, (frame) => {
      if (frame.kind !== 'event') return;
      const event = frame.event;
      if (event.type === 'space_autonomy_changed' || event.type === 'space_renamed') applyRef.current(event.space);
      else if (event.type === 'space_reports_to_changed') {
        applyRef.current(event.space);
        reloadRef.current();
      } else if (event.type === 'membership') reloadRef.current();
    });
    return () => {
      off();
      live.close();
    };
  }, [params.org, params.space, account]);

  // Gone from the space (left or deleted): Home drops it and the stack unwinds to it.
  const goneFromSpace = () => {
    const saved = peekValue<Space[]>(`spaces:${params.org}`);
    if (saved) saveValue(`spaces:${params.org}`, saved.filter((s) => s.id !== params.space));
    markSpacesChanged(params.org);
    if (router.canDismiss()) router.dismissAll();
  };

  const run = async (act: () => Promise<unknown>, failed: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await act();
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      Alert.alert(failed, friendlyError(err, "You're offline. Try again when you're back online."));
    } finally {
      setBusy(false);
    }
  };

  const rename = () => {
    const next = draft?.trim();
    setDraft(null);
    if (!next || !space || space.isDefault || next === space.name) return;
    void run(async () => applySpace(await client.renameSpace(params.space, next)), "Couldn't rename the space");
  };

  // --- who runs the space (2026-12-02, autonomous spaces) -------------------

  const nameOf = (id: string) => {
    const m = members?.find((x) => x.id === id) ?? orgMembers.find((x) => x.id === id);
    return m ? memberLabel(m) : 'Unknown member';
  };

  // Naming a DRI starts no agent's turn (spec §5): the agent joins if it is not here, and that is all.
  const nameDri = (dri: string) => {
    setChoosingDri(false);
    if (!space || (space.autonomous && space.dri === dri)) return;
    void run(async () => {
      applySpace(await client.setAutonomy(params.space, dri));
      await reloadMembers();
    }, "Couldn't change who runs the space");
  };

  const confirmRegular = () =>
    Alert.alert(`Make #${name} regular?`, 'It no longer has a DRI: work asked of no one waits for someone to take it. The charter stays as a file.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Make regular', onPress: () => void run(async () => applySpace(await client.setAutonomy(params.space, null)), "Couldn't change who runs the space") },
    ]);

  const autonomyMenu = () => {
    if (!space?.autonomous) {
      setChoosingDri((v) => !v);
      return;
    }
    const acts = [
      { label: space.dri ? 'Change DRI' : 'Name a DRI', run: () => setChoosingDri(true) },
      { label: 'Make regular', run: confirmRegular },
    ];
    if (process.env.EXPO_OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: [...acts.map((a) => a.label), 'Cancel'], cancelButtonIndex: acts.length }, (i) => acts[i]?.run());
      return;
    }
    Alert.alert('Who runs it', undefined, [{ text: 'Cancel', style: 'cancel' }, ...acts.map((a) => ({ text: a.label, onPress: a.run }))], { cancelable: true });
  };

  // --- an admin's acts on one member (desktop member-admin.tsx) -------------

  const setRole = (m: RosterMember, role: MemberRole) =>
    void run(async () => {
      await client.setMemberRole(m.id, role);
      await reloadMembers();
    }, "Couldn't change their role");

  const confirmRemove = (m: RosterMember) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert(
      `Remove ${m.displayName} from #${name}?`,
      m.kind === 'agent'
        ? 'It stops seeing this space and answering here. What it wrote stays.'
        : 'They leave this space. What they wrote stays; someone in the space can invite them back.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              await client.removeMember(params.space, m.id);
              await reloadMembers();
            }, "Couldn't remove them"),
        },
      ],
    );
  };

  /** What an admin may do to this member; empty for a non-admin, a departed member, or the only admin themself. */
  const actsOn = (m: RosterMember): { label: string; destructive?: boolean; run: () => void }[] => {
    if (!isAdmin || !m.role || isDeparted(m)) return [];
    const self = m.id === params.me;
    const acts: { label: string; destructive?: boolean; run: () => void }[] = [];
    if (m.kind !== 'agent') {
      if (m.role === 'admin') {
        if (!self || (orgAdminCount ?? 0) > 1) acts.push({ label: self ? 'Step down as admin' : 'Remove admin', run: () => setRole(m, 'member') });
      } else {
        acts.push({ label: 'Make admin', run: () => setRole(m, 'admin') });
      }
    }
    // A connection's member leaves only when its connection is disconnected (Harbor refuses removing it, 2026-12-12, #1465).
    if (!self && !isConnectionMember(m)) acts.push({ label: `Remove from #${name}`, destructive: true, run: () => confirmRemove(m) });
    return acts;
  };

  // Everyone's row opens their profile (2026-11-30); an admin's menu starts with it.
  const openProfile = (m: RosterMember) => openMember({ org: params.org, me: params.me, id: m.id, member: m, space: params.space });

  const memberMenu = (m: RosterMember, acts: ReturnType<typeof actsOn>) => {
    const title = m.displayName;
    if (process.env.EXPO_OS === 'ios') {
      const options = [...acts.map((a) => a.label), 'Cancel'];
      const destructive = acts.findIndex((a) => a.destructive);
      ActionSheetIOS.showActionSheetWithOptions(
        { title, options, cancelButtonIndex: acts.length, destructiveButtonIndex: destructive >= 0 ? destructive : undefined },
        (i) => acts[i]?.run(),
      );
      return;
    }
    // Android has no action sheet, and its alert holds three buttons at most:
    // Cancel gives way to a third act, and tapping outside closes it.
    Alert.alert(
      title,
      undefined,
      [
        ...(acts.length < 3 ? [{ text: 'Cancel', style: 'cancel' as const }] : []),
        ...acts.map((a) => ({ text: a.label, style: a.destructive ? ('destructive' as const) : ('default' as const), onPress: a.run })),
      ],
      { cancelable: true },
    );
  };

  // --- the space itself (desktop space-admin-dialogs.tsx) -------------------

  const confirmLeave = () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert(
      `Leave #${name}?`,
      "You leave this space. What you wrote stays; someone in the space can invite you back.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Leave',
          style: 'destructive',
          onPress: () =>
            void run(async () => {
              await client.leaveSpace(params.space);
              goneFromSpace();
            }, "Couldn't leave the space"),
        },
      ],
    );
  };

  const confirmArchive = () =>
    Alert.alert(`Archive #${name}?`, 'Members can still read it, but nobody can post, upload or change anything until an admin unarchives it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Archive', onPress: () => void run(async () => applySpace(await client.archiveSpace(params.space)), "Couldn't archive the space") },
    ]);

  const unarchive = () => void run(async () => applySpace(await client.unarchiveSpace(params.space)), "Couldn't unarchive the space");

  const runDelete = () =>
    void run(async () => {
      await client.deleteSpace(params.space);
      goneFromSpace();
    }, "Couldn't delete the space");

  // Delete can't be undone and the server doesn't confirm on its own, so the
  // desktop asks for the space's name; Alert.prompt is iOS-only, so Android
  // ends on the plain warning (as account deletion does, 2026-10-16).
  const confirmDelete = () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const warning = 'Every message, file and membership in this space is deleted for everyone. This cannot be undone.';
    if (process.env.EXPO_OS !== 'ios') {
      Alert.alert(`Delete #${name}?`, warning, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete space', style: 'destructive', onPress: runDelete },
      ]);
      return;
    }
    Alert.prompt(`Delete #${name}?`, `${warning} Type the space name to confirm.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete space',
        style: 'destructive',
        onPress: (value?: string) => {
          if (value?.trim() === name) runDelete();
          else Alert.alert('Not deleted', `You need to type ${name} to confirm.`);
        },
      },
    ]);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}
    >
      <Stack.Screen options={{ title: 'Members', headerRight: () => (busy ? <ActivityIndicator /> : null) }} />
      <StatusBanner error={error} />
      {open ? (
        <Group>
          {mayInvite ? (
            <Row first onPress={() => router.push({ pathname: '/spaces/invite', params: { org: params.org, space: params.space } })}>
              <Glyph icon="sf:person.badge.plus" />
              <Text style={{ flex: 1, ...type.body, color: colors.label }}>Invite to #{name}</Text>
              <Chevron />
            </Row>
          ) : null}
          <Row
            first={!mayInvite}
            onPress={() => router.push({ pathname: '/spaces/add-people', params: { org: params.org, space: params.space, title: name, me: params.me } })}
          >
            <Glyph icon="sf:person.2" />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>Add people from {org?.name ?? 'the org'}</Text>
            <Chevron />
          </Row>
        </Group>
      ) : null}

      {shared ? (
        <Group label="Name" footer={space.archived ? 'An archived space keeps its name until an admin unarchives it.' : undefined}>
          <Row first>
            <Glyph icon="sf:number" />
            <TextInput
              value={draft ?? name}
              onChangeText={setDraft}
              onEndEditing={rename}
              editable={open && !busy && !space.isDefault}
              maxLength={100}
              returnKeyType="done"
              autoCorrect={false}
              placeholder="Space name"
              placeholderTextColor={colors.tertiaryLabel}
              style={{ flex: 1, paddingVertical: 12, ...type.body, color: open ? colors.label : colors.secondaryLabel }}
            />
          </Row>
        </Group>
      ) : null}

      {shared ? (
        <Group
          label="Who runs it"
          footer={space.autonomous
            ? space.dri
              ? 'Its DRI runs it: work asked of no one goes to them. Its charter is CHARTER.md in Files. Any member can change this.'
              : 'Its DRI left, so no one runs it until a member names another.'
            : 'The people and agents in it, as in any space. Make it autonomous to have a team agent run it.'}
        >
          <Row first disabled={busy} {...(open && fresh && members?.some((m) => m.id === params.me) ? { onPress: autonomyMenu } : {})}>
            <Glyph icon={space.autonomous ? 'sf:sparkles' : 'sf:person.2'} />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{autonomyLine(space, nameOf)}</Text>
            {open ? <Chevron /> : null}
          </Row>
        </Group>
      ) : null}
      {shared && choosingDri ? (
        <DriPicker
          members={orgMembers}
          space={space}
          value={space.autonomous ? space.dri : undefined}
          onChange={nameDri}
          disabled={busy}
          label={space.autonomous ? 'Choose a DRI' : 'Make autonomous with'}
          footer="A team agent. It joins the space if it isn't in it; nothing starts until someone asks."
        />
      ) : null}

      {shared ? (
        <Group label="Reports to" footer={reportsToFooter(space, { agentName: space.agentId ? nameOf(space.agentId) : undefined, toName: reporting?.reportsTo?.to ? nameOf(reporting.reportsTo.to) : undefined })}>
          <Row first>
            <Glyph icon="sf:arrow.up.forward.square" />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: space.reportsTo ? colors.label : colors.secondaryLabel }}>{reportsToName(space, allSpaces, reporting)}</Text>
          </Row>
        </Group>
      ) : null}
      {shared && reportingHere(space, allSpaces, reporting).length > 0 ? (
        <Group label="Reporting here" footer={`Their agents post their updates here${space.agentId ? `, so ask ${nameOf(space.agentId)} how the work stands` : ''}.`}>
          {reportingHere(space, allSpaces, reporting).map((n, i) => (
            <Row key={`${n}-${i}`} first={i === 0}>
              <Glyph icon="sf:number" />
              <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{n}</Text>
            </Row>
          ))}
        </Group>
      ) : null}

      {members === null && !error ? <SkeletonRows count={6} leading="avatar" /> : null}
      {sorted.length > 0 ? (
        <Group
          label={`${sorted.length} ${sorted.length === 1 ? 'member' : 'members'}`}
          footer={isAdmin ? 'Tap someone to see their profile, make them an admin or remove them. Roles apply across the organization.' : undefined}
        >
          {sorted.map((m, i) => {
            const acts = actsOn(m);
            return (
              <Row key={m.id} first={i === 0} disabled={busy} onPress={acts.length > 0 ? () => memberMenu(m, [{ label: 'View profile', run: () => openProfile(m) }, ...acts]) : () => openProfile(m)}>
                <Avatar id={m.id} name={m.displayName} size={28} url={m.avatarUrl} agent={isAgentFace(m)} />
                <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>
                  {memberLabel(m)}
                  {m.id === params.me ? <Text style={{ color: colors.tertiaryLabel }}> (you)</Text> : null}
                </Text>
                {m.kind === 'agent' ? (
                  // A visiting agent says which space it is from (2026-12-22, #1774).
                  <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel, maxWidth: '45%' }}>
                    {isConnectionMember(m) ? 'Connection' : (space && visitorCaption(visitorHome(m, space, allSpaces, reporting))) ?? 'Agent'}
                  </Text>
                ) : m.role === 'admin' ? (
                  <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Admin</Text>
                ) : m.guest ? (
                  // Someone from outside the team (harbor spec §4 Guests, 2026-12-10).
                  <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Guest</Text>
                ) : null}
                {acts.length > 0 ? <Glyph icon="sf:ellipsis" tint={colors.tertiaryLabel} /> : <Chevron />}
              </Row>
            );
          })}
        </Group>
      ) : null}

      {shared && fresh ? (
        <Group footer={isAdmin ? undefined : 'Only an organization admin can archive or delete it.'}>
          {isAdmin && !space.isDefault ? (
            <Row first disabled={busy} onPress={space.archived ? unarchive : confirmArchive}>
              <Glyph icon={space.archived ? 'sf:tray.and.arrow.up' : 'sf:archivebox'} />
              <Text style={{ flex: 1, ...type.body, color: colors.label }}>{space.archived ? 'Unarchive space' : 'Archive space'}</Text>
            </Row>
          ) : null}
          <Row first={!isAdmin} disabled={busy} onPress={confirmLeave}>
            <Glyph icon="sf:rectangle.portrait.and.arrow.right" tint={colors.destructive} />
            <Text style={{ flex: 1, ...type.body, color: colors.destructive }}>Leave #{name}</Text>
          </Row>
          {isAdmin && !space.isDefault ? (
            <Row disabled={busy} onPress={confirmDelete}>
              <Glyph icon="sf:trash" tint={colors.destructive} />
              <Text style={{ flex: 1, ...type.body, color: colors.destructive }}>Delete space</Text>
            </Row>
          ) : null}
        </Group>
      ) : null}
    </ScrollView>
  );
}
