import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, TextInput, View } from 'react-native';
import { CHARTER_MAX, type Member, type Space } from '@rowboat/spaces-protocol';

import { DriPicker } from '@/components/dri-picker';
import { Glyph, Group, PrimaryButton, Row, Tick } from '@/components/grouped';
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
export default function NewSpaceScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const client = useOrgClient(params.org);
  const org = useOrg(params.org);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<Space['visibility']>('private');
  const [busy, setBusy] = useState(false);
  const [autonomous, setAutonomous] = useState(false);
  const [dri, setDri] = useState<string | undefined>();
  const [charter, setCharter] = useState('');
  // The team agents to offer as DRI come from the org's roster, read when this screen opens.
  const [roster, setRoster] = useState<Member[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    client.listOrgMembers().then((list) => !cancelled && setRoster(list), () => !cancelled && setRoster([]));
    return () => {
      cancelled = true;
    };
  }, [client]);
  const ready = !!name.trim() && (!autonomous || !!dri);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy || !ready) return;
    setBusy(true);
    try {
      const space = await client.createSpace(trimmed, visibility, autonomous && dri ? { dri, ...(charter.trim() ? { charter: charter.trim() } : {}) } : undefined);
      analytics.spacesSpaceCreated();
      markSpacesChanged(params.org);
      if (space.visibility !== visibility) Alert.alert('Created as private', 'This server only makes private spaces until it is updated.');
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
      {org?.role === 'admin' && <PrimaryButton label="Import from Slack" onPress={() => router.push({ pathname: '/spaces/slack-import', params: { org: params.org, me: params.me } })} />}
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
          ? 'Its DRI, a team agent, runs it: work asked of no one goes to the DRI. People can still post and open tasks. Nothing starts until someone asks.'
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
        roster === null ? (
          <ActivityIndicator />
        ) : (
          <>
            <DriPicker members={roster} value={dri} onChange={setDri} footer="The agent joins the space when it is made." />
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
          </>
        )
      ) : null}
      <PrimaryButton label={busy ? 'Creating' : 'Create space'} busy={busy} disabled={!ready} onPress={() => void create()} />
    </ScrollView>
  );
}
