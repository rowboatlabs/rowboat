import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, Text, View } from 'react-native';
import { connectionStatusLabel } from '@x/spaces-client/dist/connection-display.js';

import { ConnectionLogo } from '@/components/connection-logo';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { StatusBanner } from '@/components/status-banner';
import { AUTHORISE_POLL_MS, connectionSummary } from '@/lib/spaces/connections';
import { friendlyError, isNetworkError } from '@/lib/spaces/errors';
import { useOrg, useOrgClient } from '@/lib/spaces/invites';
import { loadConnections, useAppEvents, useConnections } from '@/lib/spaces/use-connections';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// A space's connections (spec §8 Space connections, 2026-12-12, #1465; the
// desktop's Space settings → Connections, #1438): the apps that post into this
// space and that its agents may use. Any member sees them; an org admin
// connects, changes and disconnects them, as Harbor allows (policy.ts
// canManageConnections). Harbor sends no live event for a connection, so the
// list is read on focus, on pull, and every two seconds while one waits on a
// person's authorisation: that read is what moves it to active.
export default function ConnectionsScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; title?: string; me: string }>();
  const client = useOrgClient(params.org);
  const admin = useOrg(params.org)?.role === 'admin';
  const listed = useConnections(params.org, params.space);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const events = useAppEvents(client, params.org, listed?.connections);

  const reload = useCallback(
    () =>
      loadConnections(client, params.org, params.space).then(
        () => setError(null),
        (err: unknown) => {
          if (!isNetworkError(err) || !listed) setError(friendlyError(err));
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `listed` only says whether to show an offline error
    [client, params.org, params.space],
  );

  useFocusEffect(
    useCallback(() => {
      void reload();
    }, [reload]),
  );

  const waiting = listed?.connections.some((c) => c.status === 'pending') ?? false;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void reload(), AUTHORISE_POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  const open = (id: string, name: string) =>
    router.push({ pathname: '/spaces/connection', params: { org: params.org, space: params.space, me: params.me, id, name, ...(params.title ? { title: params.title } : {}) } });
  const connect = () => router.push({ pathname: '/spaces/connect-app', params: { org: params.org, space: params.space, me: params.me, ...(params.title ? { title: params.title } : {}) } });

  const connections = listed?.connections ?? [];
  const spaceName = params.title ? `#${params.title}` : 'this space';
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void reload().finally(() => setRefreshing(false)); }} />}
    >
      <Stack.Screen options={{ title: 'Connections' }} />
      <StatusBanner error={error} />
      {!listed && !error ? <SkeletonRows count={4} subtitle /> : null}

      {listed && !listed.available ? (
        <Group footer="Apps are connected to spaces on Rowboat’s hosted server.">
          <Row first>
            <Glyph icon="sf:powerplug" />
            <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>This server connects no apps to spaces</Text>
          </Row>
        </Group>
      ) : null}

      {listed?.available && admin ? (
        <Group footer={connections.length === 0 ? `Connect an app, and what happens in it is posted in ${spaceName} by the connection itself. Agents here can use it too, if you allow that.` : undefined}>
          <Row first onPress={connect}>
            <Glyph icon="sf:plus" tint={colors.label} />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>Connect an app</Text>
            <Chevron />
          </Row>
        </Group>
      ) : null}

      {listed?.available && connections.length === 0 && !admin ? (
        <Group footer="An organization admin can connect an app, such as Linear or GitHub, to post its updates here.">
          <Row first>
            <Glyph icon="sf:powerplug" />
            <Text style={{ flex: 1, ...type.body, color: colors.secondaryLabel }}>No apps are connected to {spaceName}</Text>
          </Row>
        </Group>
      ) : null}

      {connections.length > 0 ? (
        <Group
          label={`${connections.length} ${connections.length === 1 ? 'app' : 'apps'}`}
          footer={admin ? undefined : 'Only an organization admin can connect apps or change what they do.'}
        >
          {connections.map((c, i) => {
            const state = c.status === 'active' && !c.paused ? undefined : connectionStatusLabel(c);
            // Until it is authorised, its state is all there is to say.
            const summary = c.status === 'active' ? connectionSummary(c, events[c.app.slug]) : undefined;
            return (
              <Row key={c.id} first={i === 0} onPress={() => open(c.id, c.name)}>
                <ConnectionLogo app={c.app} size={30} radius={7} />
                <View style={{ flex: 1, paddingVertical: 9, gap: 2 }}>
                  <Text numberOfLines={1} style={{ ...type.body, color: colors.label }}>{c.name}</Text>
                  {state || summary ? (
                    <Text numberOfLines={2} style={{ ...type.caption, color: c.status === 'failed' ? colors.destructive : colors.secondaryLabel }}>
                      {[state, summary].filter(Boolean).join(' · ')}
                    </Text>
                  ) : null}
                </View>
                {c.status === 'pending' ? <ActivityIndicator size="small" /> : null}
                <Chevron />
              </Row>
            );
          })}
        </Group>
      ) : null}
    </ScrollView>
  );
}
