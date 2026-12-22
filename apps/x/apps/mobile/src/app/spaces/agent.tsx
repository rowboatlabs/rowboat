import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { isSpaceAgent, type AgentListing, type Space, type Member } from '@rowboat/spaces-protocol';
import { museAgent } from '@x/shared';

import { Field, PersonalityFields } from '@/components/agent-form';
import { MuseConnection } from '@/components/muse-connection';
import { Avatar } from '@/components/avatar';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { StatusBanner } from '@/components/status-banner';
import { HOSTING_POLL_MS, LOCAL_CONNECTION, MOVING_HOSTING, agentLabel, fundingLine, hostingLine } from '@/lib/spaces/agents';
import { saveRoster } from '@/lib/spaces/cache';
import { friendlyError } from '@/lib/spaces/errors';
import { markSpacesChanged, useOrg, useOrgClient } from '@/lib/spaces/invites';
import { homeLine } from '@/lib/spaces/reporting';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail, SkeletonRows } from '@/components/skeleton';

/** One of your spaces, and the agent's seat there when it is in it; `admin` = you may take it out. */
type Place = { space: Space; joined: boolean; admin: boolean };

// One agent's page (2026-11-13, desktop agent-page.tsx Overview and Danger
// zone): its owner renames it, edits its description and personality, picks
// which spaces it is in and who may ask it in each (Harbor spec §4 Agent
// members, 2026-11-09: a seat per space), and deletes it (#1379: any agent
// its owner made). A managed agent shows where its machine stands, polled
// while it moves, and who pays for its model. The desktop's keys, setup
// steps, option defaults and the machine's own tabs (terminal, files, logs,
// environment, model key) stay on the desktop. Taking an agent out of a space
// is for that space's admins, as Harbor rules.
//
// Someone else's agent (2026-11-13, Gagan: "I only see my agents"): Harbor
// lists only your own, so it is read from the rosters of the spaces you share,
// as the desktop Agents page does, and shown read-only: its owner, what it
// runs on, its description, and in each shared space who can ask it. No
// Message button: Harbor refuses a DM with an agent you don't own (the reach
// rule, 2026-11-09). Nothing to edit or delete; nothing stands above the owner.
export default function AgentScreen() {
  const colors = useColors();
  // `edit` (2026-12-14, Home's long-press Edit agent): open with the name in focus, for its owner.
  const params = useLocalSearchParams<{ org: string; me: string; agent: string; title?: string; edit?: string }>();
  const client = useOrgClient(params.org);
  // Until the first save: the page remounts when its listing arrives and on each save (its key), and the
  // name should keep focus through the first but the keyboard shouldn't come back after a save.
  const editOnOpen = useRef(params.edit === '1');

  const [listing, setListing] = useState<AgentListing | null | undefined>(undefined);
  const [places, setPlaces] = useState<Place[] | null>(null);
  /** Its row in a shared space's roster, and its owner's name there: how someone else's agent is seen. */
  const [seen, setSeen] = useState<{ agent: Member; owner: string | null } | null>(null);
  const [error, setError] = useState<unknown>(null);

  const loadAgent = useCallback(async () => {
    try {
      const all = await client.listAgents();
      setListing(all.find((l) => l.agent.id === params.agent) ?? null);
      setError(null);
    } catch (err) {
      setError(err);
      setListing((prev) => prev ?? null);
    }
  }, [client, params.agent]);

  // Where it is: the shared spaces you are in, each roster read for its seat and your role.
  const loadPlaces = useCallback(async () => {
    try {
      const spaces = (await client.listSpaces()).filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name));
      const rosters = await Promise.all(spaces.map((s) => client.listMembers(s.id).catch(() => null)));
      const all = rosters.flatMap((r) => r ?? []);
      const row = all.find((m) => m.id === params.agent);
      setSeen(row ? { agent: row, owner: all.find((m) => m.id === row.ownerId)?.displayName ?? null } : null);
      setPlaces(
        spaces.flatMap((space, i) => {
          const roster = rosters[i];
          if (!roster) return [];
          const row = roster.find((m) => m.id === params.agent);
          const mine = roster.find((m) => m.id === params.me);
          return [{ space, joined: !!row, admin: mine?.role === 'admin' }];
        }),
      );
    } catch (err) {
      setError(err);
      setPlaces((prev) => prev ?? []);
    }
  }, [client, params.agent, params.me]);

  useFocusEffect(
    useCallback(() => {
      void loadAgent();
      void loadPlaces();
    }, [loadAgent, loadPlaces]),
  );

  const hosting = listing?.hosting;
  const moving = hosting ? MOVING_HOSTING.has(hosting.status) : false;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void loadAgent(), HOSTING_POLL_MS);
    return () => clearInterval(timer);
  }, [moving, loadAgent]);

  // Not one of yours: wait for the rosters, then show it from there.
  const shown: AgentListing | null | undefined =
    listing !== null ? listing : places === null ? undefined : seen ? { agent: seen.agent, keys: [] } : null;

  if (shown === undefined) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 32 }}>
        <Stack.Screen options={{ title: params.title ?? '' }} />
        <SkeletonDetail avatar />
      </ScrollView>
    );
  }
  if (shown === null) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 24, gap: 12 }}>
        <Stack.Screen options={{ title: params.title ?? '' }} />
        <StatusBanner error={error} />
        {!error ? <Text style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>This agent is gone, or in no space you share.</Text> : null}
      </ScrollView>
    );
  }

  return (
    <AgentPage
      key={`${shown.agent.displayName}|${shown.agent.title ?? ''}|${shown.agent.instructions ?? ''}`}
      org={params.org}
      me={params.me}
      client={client}
      listing={shown}
      ownerName={seen?.owner ?? null}
      places={places}
      error={error}
      onChanged={loadAgent}
      onPlacesChanged={loadPlaces}
      startEditing={editOnOpen.current}
      onStartedEditing={() => { editOnOpen.current = false; }}
    />
  );
}

/** The page proper, keyed on the saved name and profile: a save resets the form to them. */
function AgentPage({ org, me, client, listing, ownerName, places, error, onChanged, onPlacesChanged, startEditing, onStartedEditing }: {
  org: string;
  me: string;
  client: ReturnType<typeof useOrgClient>;
  listing: AgentListing;
  /** Its owner's name, when it isn't yours. */
  ownerName: string | null;
  places: Place[] | null;
  error: unknown;
  onChanged: () => Promise<void>;
  onPlacesChanged: () => Promise<void>;
  /** Opened to edit it and not saved yet: the name takes focus, when there is a form to edit. */
  startEditing: boolean;
  /** Saved: a remount from here on leaves the keyboard down. */
  onStartedEditing: () => void;
}) {
  const colors = useColors();
  const { agent, hosting } = listing;
  const mine = agent.ownerId === me;
  const gone = hosting?.status === 'deleting' || hosting?.status === 'deleted' || !!agent.deactivatedAt || !!agent.removedAt;
  const orgAdmin = useOrg(org)?.role === 'admin';
  const editable = mine && !gone;
  const local = agent.agentConnection === LOCAL_CONNECTION;
  const moving = hosting ? MOVING_HOSTING.has(hosting.status) : false;
  const owner = mine ? 'you' : (ownerName ?? 'its owner');
  // A Muse's sign-in is its key's last use (desktop agent-page.tsx lastUsed).
  const lastSignedIn = listing.keys.filter((k) => !k.revokedAt).map((k) => k.lastUsedAt).filter((t): t is string => !!t).sort().at(-1);
  // Someone else's lists only the spaces you share with it.
  const shownPlaces = mine ? places : (places?.filter((p) => p.joined) ?? null);
  // A space's own agent says whose it is (2026-12-22, #1774; desktop #1764): anywhere but there it is a visitor.
  const home = isSpaceAgent(agent) && places ? (homeLine(agent.id, places.map((p) => p.space)) ?? 'The agent of a space you’re not in') : undefined;

  const [name, setName] = useState(agent.displayName);
  const [title, setTitle] = useState(agent.title ?? '');
  const [instructions, setInstructions] = useState(agent.instructions ?? '');
  const [saving, setSaving] = useState(false);
  const nameChanged = name.replace(/\s+/g, ' ').trim() !== agent.displayName;
  const profileChanged = title.trim() !== (agent.title ?? '') || instructions.trim() !== (agent.instructions ?? '');
  const dirty = editable && (nameChanged || profileChanged) && name.trim() !== '';

  const save = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      if (nameChanged) await client.renameAgent(agent.id, name.replace(/\s+/g, ' ').trim());
      // An empty field clears it (api.ts setAgentProfile).
      if (profileChanged) await client.setAgentProfile(agent.id, { title: title.trim(), instructions: instructions.trim() });
      onStartedEditing();
      await onChanged();
    } catch (err) {
      Alert.alert("Couldn't save", friendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const [busySpace, setBusySpace] = useState<string | null>(null);
  const changePlace = async (spaceId: string, run: () => Promise<unknown>, failure: string) => {
    if (busySpace) return;
    setBusySpace(spaceId);
    try {
      await run();
      markSpacesChanged(org);
      // The space's cached roster, so its chat names the agent before its own reload.
      client.listMembers(spaceId).then((list) => saveRoster(org, spaceId, list)).catch(() => {});
      await onPlacesChanged();
    } catch (err) {
      Alert.alert(failure, friendlyError(err));
    } finally {
      setBusySpace(null);
    }
  };

  const openPlace = (place: Place) => {
    const { space, joined, admin } = place;
    if (!editable) return;
    if (!joined) {
      void changePlace(space.id, () => client.addMembers(space.id, [agent.id]), `Couldn't add it to #${space.name}`);
      return;
    }
    const removeButton = admin
      ? [{ text: `Remove from #${space.name}`, style: 'destructive' as const, onPress: () => void changePlace(space.id, () => client.removeMember(space.id, agent.id), `Couldn't remove it from #${space.name}`) }]
      : [];
    if (removeButton.length === 0) return;
    Alert.alert(
      `#${space.name}`,
      local ? 'It runs on your computer, so only you can ask it here.' : 'Remove the agent from this space?',
      [...removeButton, { text: 'Cancel', style: 'cancel' }],
    );
  };

  const [opening, setOpening] = useState(false);
  const message = async () => {
    if (opening) return;
    setOpening(true);
    try {
      const { space } = await client.openDirect(agent.id);
      router.push({ pathname: '/spaces/chat', params: { org, space: space.id, title: agent.displayName, me, kind: 'direct' } });
    } catch (err) {
      Alert.alert("Couldn't open a conversation", friendlyError(err));
    } finally {
      setOpening(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      // So the field being edited stays above the keyboard (2026-12-14), the name opened from Edit agent included.
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
    >
      <Stack.Screen
        options={{
          title: agent.displayName,
          headerRight: () =>
            saving ? (
              <ActivityIndicator />
            ) : dirty ? (
              <Pressable hitSlop={10} onPress={() => void save()}>
                <Text style={{ ...type.bodyStrong, color: colors.label }}>Save</Text>
              </Pressable>
            ) : null,
        }}
      />
      <StatusBanner error={error} />

      <View style={{ alignItems: 'center', gap: 8 }}>
        <Avatar id={agent.id} name={agent.displayName} size={72} url={agent.avatarUrl} agent={isAgentFace(agent)} />
        <Text style={{ ...type.title, color: colors.label }}>{agent.displayName}</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel }}>
          {mine ? '' : agent.ownerId ? `${ownerName ?? 'Someone else'}’s · ` : 'Built in · '}
          {agentLabel(agent)}
          {hosting ? ' · Run by Rowboat' : ''}
        </Text>
        {home ? <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center' }}>{home}</Text> : null}
      </View>

      {hosting ? (
        <Group label="Machine">
          <Row first>
            {moving ? <ActivityIndicator /> : <Glyph icon={hosting.status === 'failed' ? 'sf:exclamationmark.triangle' : 'sf:cloud'} tint={hosting.status === 'failed' ? colors.destructive : undefined} />}
            <Text selectable style={{ flex: 1, paddingVertical: 12, ...type.body, color: hosting.status === 'failed' ? colors.destructive : colors.label }}>{hostingLine(hosting)}</Text>
          </Row>
          {!gone && hosting.externalId ? (
            <Row>
              <Glyph icon="sf:creditcard" />
              <Text style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}>{fundingLine(hosting)}</Text>
            </Row>
          ) : null}
        </Group>
      ) : null}

      {/* A Muse's connection (2026-12-21, #1808): its owner's to read, as on the desktop. */}
      {mine && !gone && agent.agentConnection === museAgent.WATCH_CONNECTION ? (
        <MuseConnection client={client} orgUrl={`https://${org}`} agentId={agent.id} lastSignedIn={lastSignedIn} />
      ) : null}

      {(mine || orgAdmin) && !gone && !local && <Group label="Access">
        <Row first onPress={() => void changePlace(agent.id, async () => { await client.setAgentPersonal(agent.id, !agent.personal); await onChanged(); }, 'Could not change agent access')}>
          <Text style={{ ...type.body, color: colors.label }}>{agent.personal ? 'Personal' : 'Channel'}</Text>
        </Row>
      </Group>}
      {mine && !gone ? (
        <Group>
          <Row first onPress={() => void message()} disabled={opening}>
            <Glyph icon="sf:bubble.left" />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>Message {agent.displayName}</Text>
            {opening ? <ActivityIndicator /> : <Chevron />}
          </Row>
        </Group>
      ) : null}

      {editable ? (
        <>
          <Field label="Name" value={name} onChangeText={setName} maxLength={128} autoCorrect={false} autoFocus={startEditing} note="How it appears in Spaces, and what people type to mention it." />
          <PersonalityFields title={title} onTitle={setTitle} instructions={instructions} onInstructions={setInstructions} editable={!saving} />
          <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 16, marginTop: -16 }}>It reads its personality before every request. Changes apply from the next mention.</Text>
        </>
      ) : agent.title || agent.instructions ? (
        <Group label="Description and personality">
          {agent.title ? (
            <Row first>
              <Text selectable style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}>{agent.title}</Text>
            </Row>
          ) : null}
          {agent.instructions ? (
            <Row first={!agent.title}>
              <Text selectable style={{ flex: 1, paddingVertical: 12, ...type.caption, color: colors.secondaryLabel }}>{agent.instructions}</Text>
            </Row>
          ) : null}
        </Group>
      ) : null}

      {!gone ? (
        shownPlaces === null ? (
          <SkeletonRows count={3} label />
        ) : shownPlaces.length > 0 ? (
          <Group
            label={mine ? 'Where it works' : 'Spaces you share'}
            footer={
              !mine
                ? `Who can ask it in each space. Only ${owner} can change that.`
                : local
                  ? 'Tap a space to add it. It runs on your computer, so only you can ask it, wherever it is.'
                  : 'Tap a space to add it, or remove it. Org admins can take it out.'
            }
          >
            {shownPlaces.map((place, i) => (
              <Row key={place.space.id} first={i === 0} disabled={busySpace === place.space.id} {...(editable ? { onPress: () => openPlace(place) } : {})}>
                <Glyph icon="sf:number" />
                <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{place.space.name}</Text>
                {busySpace === place.space.id ? (
                  <ActivityIndicator />
                ) : (
                  <Text style={{ ...type.caption, color: place.joined ? colors.secondaryLabel : colors.tertiaryLabel }}>
                    {!place.joined ? (editable ? 'Add' : 'Not in it') : agent.personal || local ? (mine ? 'Only you' : `Only ${owner}`) : 'Everyone'}
                  </Text>
                )}
              </Row>
            ))}
          </Group>
        ) : (
          <Text style={{ ...type.caption, color: colors.secondaryLabel, paddingHorizontal: 16 }}>{mine ? 'You’re in no spaces yet. Create one and add it there.' : 'You share no spaces with it now.'}</Text>
        )
      ) : null}

      {editable ? <DeleteAgent client={client} agentId={agent.id} name={agent.displayName} hosted={!!hosting} local={local} org={org} /> : null}
    </ScrollView>
  );
}

/**
 * Delete it (desktop DeleteAgentRow; #1379, 2026-11-13: any agent its owner
 * made): the person types its name first, as on the desktop. A managed one
 * leaves its machine too. A local one's key and folder stay on the computer
 * that ran it until the desktop app there forgets it.
 */
function DeleteAgent({ client, agentId, name, hosted, local, org }: {
  client: ReturnType<typeof useOrgClient>;
  agentId: string;
  name: string;
  hosted: boolean;
  local: boolean;
  org: string;
}) {
  const colors = useColors();
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const matches = typed.trim() === name;

  const remove = async () => {
    if (!matches || busy) return;
    setBusy(true);
    try {
      await client.deleteAgent(agentId);
      markSpacesChanged(org);
      router.back();
    } catch (err) {
      Alert.alert("Couldn't delete the agent", friendlyError(err));
      setBusy(false);
    }
  };

  const note = hosted
    ? 'Deletes its machine, revokes every key, removes it from all spaces and makes its DMs read-only. Its messages stay.'
    : local
      ? 'Revokes every key, removes it from all spaces and makes its DMs read-only. Its messages stay. Your computer stops running it.'
      : 'Revokes every key, removes it from all spaces and makes its DMs read-only. Its messages stay.';

  return (
    <Group label="Delete" footer={note}>
      {confirming ? (
        <>
          <Row first>
            <TextInput
              autoFocus
              value={typed}
              onChangeText={setTyped}
              placeholder={`Type ${name} to confirm`}
              placeholderTextColor={colors.tertiaryLabel}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => void remove()}
              style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}
            />
          </Row>
          <Row onPress={() => void remove()} disabled={!matches || busy}>
            <Glyph icon="sf:trash" tint={colors.destructive} />
            <Text style={{ flex: 1, ...type.bodyStrong, color: colors.destructive }}>{busy ? 'Deleting…' : `Delete ${name}`}</Text>
          </Row>
          <Row onPress={() => (setConfirming(false), setTyped(''))}>
            <Glyph icon="sf:xmark" />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>Cancel</Text>
          </Row>
        </>
      ) : (
        <Row first onPress={() => setConfirming(true)}>
          <Glyph icon="sf:trash" tint={colors.destructive} />
          <Text style={{ flex: 1, ...type.body, color: colors.destructive }}>Delete agent</Text>
        </Row>
      )}
    </Group>
  );
}
