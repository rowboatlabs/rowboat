import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert, Keyboard, ScrollView, Text, TextInput, View } from 'react-native';
import { CHARTER_MAX, defaultSpaceAgentName, type Space } from '@rowboat/spaces-protocol';

import { Chevron, Glyph, Group, PrimaryButton, Row, Tick } from '@/components/grouped';
import * as analytics from '@/lib/analytics';
import { friendlyError } from '@/lib/spaces/errors';
import { markSpacesChanged, useOrg, useOrgClient } from '@/lib/spaces/invites';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// New space (2026-11-02, desktop's create form): a name and who can find it.
// Private by default, as on desktop; open spaces show in Browse for everyone
// in the org. Creating opens the space.
//
// Regular or autonomous (2026-12-02, autonomous spaces; harbor spec §5): an
// autonomous space is run by its DRI, a team agent, and says what it is for
// in its charter, CHARTER.md. Harbor checks the DRI before it makes the
// space, and making it starts no agent's turn.
//
// No DRI picker (2026-12-22, #1784, the desktop's #1780; Arjun, 2026-12-20:
// "remove the choice of 'this space's own agent' from the first page and
// default to it"): the space's own agent runs an autonomous space made here,
// and another is named later under "Who runs it" in its settings. Harbor
// makes that agent with the space, as its creator's, so anyone can. An org
// admin can also say which space the new one reports to (harbor spec §5
// Spaces that report to spaces), set once the space exists. The Agents
// page's + opens the form autonomous (`kind`).
export default function NewSpaceScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string; kind?: string }>();
  const client = useOrgClient(params.org);
  const org = useOrg(params.org);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Space['visibility']>('private');
  const [busy, setBusy] = useState(false);
  const [autonomous, setAutonomous] = useState(params.kind === 'autonomous');
  const [charter, setCharter] = useState('');
  const isAdmin = org?.role === 'admin';
  const [reportsTo, setReportsTo] = useState<Space | null>(null);
  const [pickingAbove, setPickingAbove] = useState(false);
  // A new space reports to nothing yet, so every live shared space of theirs can be the one above it.
  const [above, setAbove] = useState<Space[]>([]);
  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    client.listSpaces().then(
      (list) => !cancelled && setAbove(list.filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name))),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [client, isAdmin]);
  const ready = !!name.trim();

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy || !ready) return;
    setBusy(true);
    try {
      // No DRI named: the space's own agent runs it.
      const space = await client.createSpace(trimmed, visibility, autonomous ? { ...(charter.trim() ? { charter: charter.trim() } : {}) } : undefined);
      analytics.spacesSpaceCreated();
      markSpacesChanged(params.org);
      // The space is made either way; a refusal here leaves it reporting to none, which its settings can put right.
      if (isAdmin && reportsTo) {
        await client.setReportsTo(space.id, reportsTo.id).catch((err: unknown) =>
          Alert.alert(`Couldn't set it to report to #${reportsTo.name}`, `${space.name} was created. ${friendlyError(err)} You can set it in the space’s settings.`),
        );
      }
      if (space.visibility !== visibility) Alert.alert('Created as private', 'This server only makes private spaces until it is updated.');
      else if (autonomous && !space.autonomous) Alert.alert('Created a regular space', 'This server makes autonomous spaces once it is updated.');
      router.replace({ pathname: '/spaces/chat', params: { org: params.org, space: space.id, title: space.name, me: params.me } });
    } catch (err) {
      Alert.alert("Couldn't create the space", friendlyError(err));
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}
    >
      <Stack.Screen options={{ title: 'New space' }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.card }}>
        <Text style={{ ...type.body, color: colors.tertiaryLabel }}>#</Text>
        <TextInput
          autoFocus
          value={name}
          onChangeText={setName}
          placeholder="e.g. launch-plans"
          placeholderTextColor={colors.tertiaryLabel}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={128}
          returnKeyType="done"
          onSubmitEditing={() => void create()}
          style={{ flex: 1, paddingVertical: 13, ...type.body, color: colors.label }}
        />
      </View>
      <Group
        label="Who can find it"
        footer={visibility === 'open'
          ? `Anyone in ${org?.name ?? 'the org'} can find and join it from Browse spaces.`
          : 'Only people you add can see it.'}
      >
        <Row first onPress={() => setVisibility('private')}>
          <Glyph icon="sf:lock" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>Private</Text>
          <Tick on={visibility === 'private'} />
        </Row>
        <Row onPress={() => setVisibility('open')}>
          <Glyph icon="sf:number" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>Open to {org?.name ?? 'the org'}</Text>
          <Tick on={visibility === 'open'} />
        </Row>
      </Group>
      <Group
        label="Who runs it"
        footer={autonomous
          ? `This will create ${name.trim() ? defaultSpaceAgentName(name.trim()) : 'an agent'} as the manager for this autonomous space. It can work with or create new agents in the space and make sure work gets done. Nothing starts until someone asks.`
          : 'The people and agents in it, as in any space.'}
      >
        <Row first onPress={() => setAutonomous(false)}>
          <Glyph icon="sf:person.2" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>Regular</Text>
          <Tick on={!autonomous} />
        </Row>
        <Row onPress={() => setAutonomous(true)}>
          <Glyph icon="sf:sparkles" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>Autonomous</Text>
          <Tick on={autonomous} />
        </Row>
      </Group>
      {autonomous ? (
        <Group label="Charter" footer="Optional. Saved as CHARTER.md in the space: what it owns, how it works, what done looks like. Any member can edit it later.">
          <TextInput
            value={charter}
            onChangeText={setCharter}
            placeholder="What this space is for"
            placeholderTextColor={colors.tertiaryLabel}
            multiline
            maxLength={CHARTER_MAX}
            textAlignVertical="top"
            style={{ minHeight: 120, paddingHorizontal: 14, paddingVertical: 12, ...type.body, color: colors.label }}
          />
        </Group>
      ) : null}
      {isAdmin && above.length > 0 ? (
        <Group
          label="Reports to (optional)"
          footer={reportsTo
            ? `This space’s agent joins #${reportsTo.name} to post updates and ask its agent for what it needs. No agent from there joins this space.`
            : 'Pick a space, and this space’s agent posts its updates there. You can set it later in the space’s settings.'}
        >
          {pickingAbove ? (
            [null, ...above].map((s, i) => (
              <Row
                key={s?.id ?? 'none'}
                first={i === 0}
                onPress={() => {
                  setReportsTo(s);
                  setPickingAbove(false);
                }}
              >
                <Glyph icon={s ? (s.visibility === 'open' ? 'sf:number' : 'sf:lock') : 'sf:minus.circle'} />
                <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{s ? s.name : 'No space'}</Text>
                <Tick on={(reportsTo?.id ?? null) === (s?.id ?? null)} />
              </Row>
            ))
          ) : (
            <Row
              first
              onPress={() => {
                // The list opens below the name's keyboard, which would cover it.
                Keyboard.dismiss();
                setPickingAbove(true);
              }}
            >
              <Glyph icon="sf:arrow.up" />
              <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{reportsTo ? `#${reportsTo.name}` : 'No space'}</Text>
              <Chevron />
            </Row>
          )}
        </Group>
      ) : null}
      <PrimaryButton label={busy ? 'Creating' : 'Create space'} busy={busy} disabled={!ready} onPress={() => void create()} />
    </ScrollView>
  );
}
