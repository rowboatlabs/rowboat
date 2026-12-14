import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CONNECTION_NAME_MAX, type ConnectionApp } from '@rowboat/spaces-protocol';
import { appOffers } from '@x/spaces-client/dist/connection-display.js';

import { ConnectionLogo } from '@/components/connection-logo';
import { Chevron, Group, PrimaryButton, Row } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { authoriseConnection } from '@/lib/spaces/authorise';
import { rememberConnection } from '@/lib/spaces/connections';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// Connect an app to a space (spec §8 Space connections, 2026-12-12, #1465; the
// desktop's ConnectAppDialog): choose an app from the catalogue, which Harbor
// searches, name the connection, then authorise the app in an auth session.
// It is a sheet, as a picker is on iOS; once the app is authorised the
// connection's own screen opens, where what it posts is chosen next.
export default function ConnectAppScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; me: string; title?: string }>();
  const client = useOrgClient(params.org);
  const [query, setQuery] = useState('');
  const [apps, setApps] = useState<ConnectionApp[] | null>(null);
  const [available, setAvailable] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ConnectionApp | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const search = query.trim();

  // The server searches (its catalogue may be every app there is); a pause in typing is one request.
  useEffect(() => {
    let gone = false;
    const timer = setTimeout(() => {
      client.listConnectionApps(search ? { search } : {}).then(
        (res) => {
          if (gone) return;
          setApps(res.apps);
          setAvailable(res.available);
          setTruncated(res.truncated === true);
          setError(null);
        },
        (err: unknown) => !gone && setError(friendlyError(err, "You're offline. Apps load when you're back online.")),
      );
    }, search ? 250 : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [client, search]);

  const pick = (app: ConnectionApp) => {
    setPicked(app);
    setName(app.name);
  };

  const connect = async () => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const trimmed = name.trim();
      const { connection, authorizeUrl } = await client.createSpaceConnection(params.space, { app: picked.slug, ...(trimmed ? { name: trimmed } : {}) });
      rememberConnection(params.org, connection);
      const after = (await authoriseConnection(client, params.org, connection, authorizeUrl)) ?? connection;
      if (after.status === 'active' && process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // The sheet gives way to the connection itself: authorised, or still waiting, where it can be opened again.
      router.dismiss();
      router.push({ pathname: '/spaces/connection', params: { org: params.org, space: params.space, me: params.me, id: connection.id, name: after.name, ...(params.title ? { title: params.title } : {}) } });
    } catch (err) {
      Alert.alert(`Couldn’t connect ${picked.name}`, friendlyError(err, "You're offline. Try again when you're back online."));
      setBusy(false);
    }
  };

  const header = (
    <Stack.Screen
      options={{
        title: picked ? `Connect ${picked.name}` : 'Connect an App',
        headerLeft: () => (
          <Pressable hitSlop={10} disabled={busy} onPress={() => (picked ? setPicked(null) : router.back())}>
            <Text style={{ ...type.body, color: colors.label, opacity: busy ? 0.4 : 1 }}>{picked ? 'Back' : 'Cancel'}</Text>
          </Pressable>
        ),
      }}
    />
  );

  if (picked) {
    const space = params.title ? `#${params.title}` : 'this space';
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}>
        {header}
        <View style={{ alignItems: 'center', gap: 10, paddingTop: 8 }}>
          <ConnectionLogo app={picked} size={64} radius={15} />
          <Text style={{ ...type.title, color: colors.label }}>{picked.name}</Text>
          <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center' }}>
            {picked.triggersCount === 0 ? `It sends no events: it is connected for agents in ${space} to use.` : `Its updates are posted in ${space}.`}
          </Text>
        </View>
        <Group label="Name" footer={`What this space calls it, for example “${picked.name} – Eng”.${picked.triggersCount > 0 ? ' Its posts carry this name.' : ''}`}>
          <Row first>
            <TextInput
              value={name}
              onChangeText={setName}
              maxLength={CONNECTION_NAME_MAX}
              placeholder={picked.name}
              placeholderTextColor={colors.tertiaryLabel}
              editable={!busy}
              returnKeyType="go"
              onSubmitEditing={() => void connect()}
              style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}
            />
          </Row>
        </Group>
        <View style={{ gap: 10 }}>
          <PrimaryButton label={busy ? 'Connecting' : `Continue to ${picked.name}`} busy={busy} onPress={() => void connect()} />
          <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16, textAlign: 'center' }}>
            You authorise {picked.name} on its own page next. What the connection uses is billed to your Rowboat account.
          </Text>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 16 }}>
      {header}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.card }}>
        <Image source="sf:magnifyingglass" style={{ width: 16, height: 16 }} tintColor={colors.tertiaryLabel} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search apps"
          placeholderTextColor={colors.tertiaryLabel}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          returnKeyType="search"
          style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}
        />
      </View>
      {error ? <Text style={{ ...type.caption, color: colors.destructive, textAlign: 'center' }}>{error}</Text> : null}
      {!apps && !error ? <SkeletonRows count={6} subtitle /> : null}
      {apps && !available ? <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center', marginTop: 16 }}>This server connects no apps to spaces.</Text> : null}
      {apps && available && apps.length === 0 ? (
        <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center', marginTop: 16 }}>{search ? 'No apps match.' : 'No apps can be connected yet.'}</Text>
      ) : null}
      {apps && apps.length > 0 ? (
        <Group footer={truncated ? `Showing the first ${apps.length}. Search to narrow it down.` : undefined}>
          {apps.map((app, i) => (
            <Row key={app.slug} first={i === 0} onPress={() => pick(app)}>
              <ConnectionLogo app={app} size={30} radius={7} />
              <View style={{ flex: 1, paddingVertical: 9, gap: 2 }}>
                <Text numberOfLines={1} style={{ ...type.body, color: colors.label }}>{app.name}</Text>
                <Text numberOfLines={2} style={{ ...type.caption, color: colors.secondaryLabel }}>{appOffers(app)}{app.description ? ` · ${app.description}` : ''}</Text>
              </View>
              <Chevron />
            </Row>
          ))}
        </Group>
      ) : null}
    </ScrollView>
  );
}
