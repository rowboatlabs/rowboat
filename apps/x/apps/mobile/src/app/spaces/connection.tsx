import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Text, TextInput, View } from 'react-native';
import { CONNECTION_NAME_MAX, type ConnectionAgentAccess, type Member, type SpaceConnection } from '@rowboat/spaces-protocol';
import {
  AGENT_ACCESS_OPTIONS,
  agentAccessConsequence,
  agentAccessLabel,
  connectionStatusLabel,
  isBrowserConnection,
} from '@x/spaces-client/dist/connection-display.js';

import { ConnectionLogo } from '@/components/connection-logo';
import { Chevron, Glyph, Group, Row, RowSwitch } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { authoriseConnection } from '@/lib/spaces/authorise';
import { AUTHORISE_POLL_MS, isEventless, nextStep, rememberConnection } from '@/lib/spaces/connections';
import { friendlyError, isNetworkError } from '@/lib/spaces/errors';
import { useOrg, useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { loadConnections, useAppEvents, useConnections } from '@/lib/spaces/use-connections';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail } from '@/components/skeleton';

// One connection (spec §8 Space connections, 2026-12-12, #1465; the desktop's
// connection row and its editor, #1438 and #1538): its state, what it posts,
// what agents in the space may do with the app, and disconnecting it. Every
// switch acts at once, as iOS Settings' do and as the desktop's do; only the
// name and the trigger set are saved as a whole. An org admin changes it;
// anyone else in the space reads it.
export default function ConnectionScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; me: string; id: string; name?: string; title?: string }>();
  const client = useOrgClient(params.org);
  const admin = useOrg(params.org)?.role === 'admin';
  const listed = useConnections(params.org, params.space);
  const connection = listed?.connections.find((c) => c.id === params.id);
  const events = useAppEvents(client, params.org, connection ? [connection] : undefined);
  const types = connection ? events[connection.app.slug] : undefined;
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [roster, setRoster] = useState<Member[]>([]);

  const reload = useCallback(
    () =>
      loadConnections(client, params.org, params.space).then(
        (next) => {
          setError(null);
          setGone(!next.connections.some((c) => c.id === params.id));
        },
        (err: unknown) => setError(isNetworkError(err) ? "You're offline. Showing what this phone last saw." : friendlyError(err)),
      ),
    [client, params.org, params.space, params.id],
  );
  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );
  // Who connected it, and so who its use bills to: the org's roster, since they may have left the space.
  useEffect(() => {
    let cancelled = false;
    void client.orgRoster().then(({ members }) => !cancelled && setRoster(members), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [client]);

  const pending = connection?.status === 'pending';
  useEffect(() => {
    if (!pending || busy) return;
    const timer = setInterval(() => void reload(), AUTHORISE_POLL_MS);
    return () => clearInterval(timer);
  }, [pending, busy, reload]);

  const run = async (what: string, act: () => Promise<SpaceConnection | void>, failed: string) => {
    if (busy) return;
    setBusy(what);
    try {
      const next = await act();
      if (next) rememberConnection(params.org, next);
    } catch (err) {
      Alert.alert(failed, friendlyError(err, "You're offline. Try again when you're back online."));
      await reload();
    } finally {
      setBusy(null);
    }
  };
  const update = (what: string, input: Parameters<typeof client.updateSpaceConnection>[2], failed: string) =>
    run(what, () => client.updateSpaceConnection(params.space, params.id, input), failed);

  const creator = useMemo(() => {
    const m = roster.find((x) => x.id === connection?.createdBy);
    return m ? memberLabel(m) : undefined;
  }, [roster, connection?.createdBy]);

  if (!connection) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.groupedBackground, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <Stack.Screen options={{ title: params.name ?? '' }} />
        {gone ? <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center' }}>This connection was disconnected.</Text> : error ? <StatusBanner error={error} /> : <SkeletonDetail style={{ alignSelf: 'stretch', flex: 1 }} />}
      </View>
    );
  }

  const app = connection.app.name;
  const active = connection.status === 'active';
  const eventless = isEventless(connection, types);
  const step = nextStep(connection, types);
  const editable = admin && !busy;

  const authorise = () =>
    run('authorise', async () => {
      const { connection: next, authorizeUrl } = await client.authorizeSpaceConnection(params.space, params.id);
      rememberConnection(params.org, next);
      const after = await authoriseConnection(client, params.org, next, authorizeUrl);
      if (after?.status === 'active' && process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      return after;
    }, `Couldn’t open ${app}’s authorisation page`);

  // The space's browser (2026-12-07): its live view, asked for, not authorised again, so the connection stays active while someone signs in.
  const openBrowser = () =>
    run('browser', async () => {
      const { url } = await client.openConnectionBrowser(params.space, params.id);
      await WebBrowser.openBrowserAsync(url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET });
    }, 'Couldn’t open the browser');

  const rename = () => {
    const next = draftName?.trim();
    setDraftName(null);
    if (!next || next === connection.name) return;
    void update('name', { name: next }, 'Couldn’t rename it');
  };

  const setAccess = (agentAccess: ConnectionAgentAccess) => {
    if (agentAccess === connection.agentAccess) return;
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    void update(`access:${agentAccess}`, { agentAccess }, 'Couldn’t change what agents can do');
  };

  const confirmDisconnect = () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert(
      `Disconnect ${connection.name}?`,
      `${app} stops posting in ${params.title ? `#${params.title}` : 'this space'}, agents here can no longer use it, and its authorisation is removed. What it already posted stays.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Disconnect',
          style: 'destructive',
          onPress: () =>
            void run('disconnect', async () => {
              await client.deleteSpaceConnection(params.space, params.id);
              await loadConnections(client, params.org, params.space).catch(() => undefined);
              if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              router.back();
            }, 'Couldn’t disconnect it'),
        },
      ],
    );
  };

  const openPosts = () =>
    router.push({ pathname: '/spaces/connection-posts', params: { org: params.org, space: params.space, id: params.id } });

  const state = connectionStatusLabel(connection);
  const label = (text: string, dim = false) => <Text style={{ flex: 1, ...type.body, color: dim ? colors.secondaryLabel : colors.label }}>{text}</Text>;
  const spinner = (what: string) => (busy === what ? <ActivityIndicator size="small" /> : null);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
    >
      <Stack.Screen options={{ title: '' }} />
      <StatusBanner error={error} />

      <View style={{ alignItems: 'center', gap: 6 }}>
        <ConnectionLogo app={connection.app} size={72} radius={17} />
        <Text style={{ ...type.title, color: colors.label, marginTop: 6, textAlign: 'center' }}>{connection.name}</Text>
        <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center' }}>
          {connection.name === app ? '' : `${app} · `}Connected by {creator ?? 'a former member'}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: connection.status === 'failed' ? `${colors.destructive}22` : colors.card }}>
          {pending ? <ActivityIndicator size="small" /> : <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: connection.status === 'failed' ? colors.destructive : connection.paused ? colors.tertiaryLabel : colors.success }} />}
          <Text style={{ ...type.caption, fontWeight: '600', color: connection.status === 'failed' ? colors.destructive : colors.secondaryLabel }}>{state}</Text>
        </View>
      </View>

      {/* The space's email address (desktop #1583, 2026-12-10): what people send to, shown whole; tap copies it. */}
      {connection.address ? (
        <Group label="Email address" footer="Email sent to this address is posted in the space.">
          <Row first onPress={() => void Clipboard.setStringAsync(connection.address!)}>
            <Glyph icon="sf:envelope" tint={colors.label} />
            <Text selectable style={{ ...type.body, flex: 1, paddingVertical: 10, color: colors.label }}>{connection.address}</Text>
            <Image source="sf:doc.on.doc" style={{ width: 15, height: 15 }} tintColor={colors.secondaryLabel} />
          </Row>
        </Group>
      ) : null}
      {pending ? (
        <Group footer={`Waiting for ${admin ? 'you' : 'an admin'} to authorise ${app}. This updates on its own once it is done.`}>
          {admin ? (
            <Row first disabled={!!busy} onPress={() => void authorise()}>
              <Glyph icon="sf:arrow.up.right" tint={colors.label} />
              {label(`Open ${app}’s authorisation page`)}
              {spinner('authorise')}
            </Row>
          ) : null}
        </Group>
      ) : null}
      {connection.status === 'failed' ? (
        <Group footer={connection.problem ?? `${app} needs to be authorised again.`}>
          {admin ? (
            <Row first disabled={!!busy} onPress={() => void authorise()}>
              <Glyph icon="sf:arrow.clockwise" tint={colors.label} />
              {label('Reconnect')}
              {spinner('authorise')}
            </Row>
          ) : null}
        </Group>
      ) : null}

      {/* The space's browser (2026-12-07): signing in to more sites in it, earlier logins kept. */}
      {active && isBrowserConnection(connection) ? (
        <Group footer="Whatever you sign in to there, every agent in the space can use as that account.">
          <Row first disabled={!!busy} onPress={() => void openBrowser()}>
            <Glyph icon="sf:globe" tint={colors.label} />
            {label('Open browser to sign in')}
            {spinner('browser')}
          </Row>
        </Group>
      ) : null}

      {!eventless ? (
        <Group
          label="Updates"
          footer={
            !active
              ? `Authorise ${app} first, then choose what it posts.`
              : step === 'posts'
                ? `${app} is authorised. Choose what it posts here.`
                : `${connection.posted} posted, ${connection.skipped} skipped this week${connection.lastEventAt ? ` · last event ${new Date(connection.lastEventAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ' · no events yet'}.`
          }
        >
          <Row first disabled={!active || !types} onPress={openPosts}>
            <Glyph icon="sf:bell" />
            {label('What it posts')}
            <Text numberOfLines={1} style={{ ...type.body, color: step === 'posts' ? colors.accent : colors.secondaryLabel, maxWidth: '45%', fontWeight: step === 'posts' ? '600' : '400' }}>
              {connection.triggers.length === 0 ? (step === 'posts' && admin ? 'Choose' : 'Nothing yet') : connection.triggers.length === 1 ? connection.triggers[0]!.name : `${connection.triggers.length} kinds`}
            </Text>
            <Chevron />
          </Row>
          {listed?.filterAvailable ? (
            <Row>
              <Glyph icon="sf:sparkles" />
              {label('Only what matters')}
              <RowSwitch label="Only what matters" value={connection.filter} disabled={!editable} onValueChange={(filter) => void update('filter', { filter }, 'Couldn’t change the filter')} />
            </Row>
          ) : null}
          {/* Pausing drops events that arrive: nothing to pause until it is authorised. */}
          {active ? (
            <Row>
              <Glyph icon="sf:pause.circle" />
              {label('Paused')}
              <RowSwitch label="Paused" value={connection.paused} disabled={!editable} onValueChange={(paused) => void update('paused', { paused }, paused ? 'Couldn’t pause it' : 'Couldn’t resume it')} />
            </Row>
          ) : null}
        </Group>
      ) : null}
      {!eventless && listed?.filterAvailable ? (
        <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16, marginTop: -16 }}>
          With “Only what matters” on, Jev, a decision model, decides whether each event from {app} is worth a post here. While paused, events that arrive are dropped.
        </Text>
      ) : null}

      <Group
        label="Agents in this space"
        footer={`${agentAccessConsequence(connection.agentAccess, app, !eventless)} Each use is billed to ${creator ? `${creator}, who connected it` : 'whoever connected it'}.${!active ? ` Authorise ${app} first to let agents use it.` : ''}`}
      >
        {AGENT_ACCESS_OPTIONS.map((option, i) => (
          // Harbor refuses turning it on before the app is authorised; turning it off is always allowed.
          <Row key={option} first={i === 0} disabled={!editable || (!active && option !== 'off')} onPress={admin ? () => setAccess(option) : undefined}>
            <View style={{ width: 28, alignItems: 'center' }}>
              {busy === `access:${option}` ? (
                <ActivityIndicator size="small" />
              ) : connection.agentAccess === option ? (
                <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor={colors.label} />
              ) : null}
            </View>
            {label(agentAccessLabel(option))}
          </Row>
        ))}
      </Group>
      {connection.agentAccess === 'write' ? (
        <Group
          footer={connection.askBeforeChanges
            ? 'Each change waits on a card in the thread until someone here allows it.'
            : `Agents change ${app} as soon as they decide to, as this connection’s account. Anyone who can ask an agent here can have it make changes.`}
        >
          <Row first>
            <Glyph icon="sf:hand.raised" />
            {label('Ask before each change')}
            <RowSwitch label="Ask before each change" value={connection.askBeforeChanges} disabled={!editable} onValueChange={(askBeforeChanges) => void update('ask', { askBeforeChanges }, 'Couldn’t change whether agents ask first')} />
          </Row>
        </Group>
      ) : null}

      <Group label="Name" footer={eventless ? 'What this space calls it.' : 'What this space calls it. Its posts carry this name.'}>
        <Row first>
          <TextInput
            value={draftName ?? connection.name}
            onChangeText={setDraftName}
            onEndEditing={rename}
            editable={editable}
            maxLength={CONNECTION_NAME_MAX}
            returnKeyType="done"
            autoCorrect={false}
            placeholder={app}
            placeholderTextColor={colors.tertiaryLabel}
            style={{ flex: 1, paddingVertical: 12, ...type.body, color: admin ? colors.label : colors.secondaryLabel }}
          />
          {spinner('name')}
        </Row>
      </Group>

      {admin ? (
        <Group>
          <Row first disabled={!!busy} onPress={confirmDisconnect}>
            <Glyph icon="sf:trash" tint={colors.destructive} />
            <Text style={{ flex: 1, ...type.body, color: colors.destructive }}>Disconnect {app}</Text>
            {spinner('disconnect')}
          </Row>
        </Group>
      ) : (
        <Text style={{ ...type.caption, color: colors.secondaryLabel, textAlign: 'center' }}>Only an organization admin can change a connection.</Text>
      )}
    </ScrollView>
  );
}
