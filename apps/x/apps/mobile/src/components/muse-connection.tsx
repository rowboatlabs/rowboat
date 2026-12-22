import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import type { AgentListing, AgentSignal } from '@rowboat/spaces-protocol';
import { museAgent } from '@x/shared';

import { Glyph, Group, Row } from '@/components/grouped';
import { friendlyError } from '@/lib/spaces/errors';
import type { SpacesClient } from '@/lib/spaces/client';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// A Muse's connection on its page (2026-12-21, #1808; desktop agent-signal.tsx,
// #1748): whether Muse can talk to Rowboat (it signed in with its key) and
// whether Rowboat can reach Muse (it answered a test and keeps checking), with
// Test, and Copy and Replace for the address it checks. Also Copy setup
// message, which holds no key: after Replace, Muse needs it again, and the
// phone has no other place to get it. Read again every ten seconds while the
// page is in front, as on the desktop. Its keys are read on the same tick
// (2026-12-22, #1811's simulator check): Muse first signs in while its owner
// watches this page, and "can talk" stayed off until the page was reopened.

const REFRESH_MS = 10_000;

export function MuseConnection({ client, orgUrl, agentId, lastSignedIn }: {
  client: SpacesClient;
  orgUrl: string;
  agentId: string;
  /** When any of its live keys was last used: Muse signing in. */
  lastSignedIn: string | undefined;
}) {
  const colors = useColors();
  const [signal, setSignal] = useState<AgentSignal | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'test' | 'replace' | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [listings, setListings] = useState<AgentListing[] | null>(null);
  const signedIn = museAgent.freshSignIn(lastSignedIn, listings, agentId);

  const load = useCallback(async () => {
    const [read, listed] = await Promise.allSettled([client.getAgentSignal(agentId), client.listAgents()]);
    if (read.status === 'fulfilled') setSignal(read.value);
    setFailed(read.status === 'rejected');
    // A failed listing keeps the last one read.
    if (listed.status === 'fulfilled') setListings(listed.value);
    setNow(Date.now());
  }, [client, agentId]);

  useFocusEffect(
    useCallback(() => {
      void load();
      const timer = setInterval(() => void load(), REFRESH_MS);
      return () => clearInterval(timer);
    }, [load]),
  );

  const act = async (what: 'test' | 'replace') => {
    if (busy) return;
    setBusy(what);
    try {
      setSignal(what === 'test' ? await client.testAgentSignal(agentId) : await client.replaceAgentSignal(agentId));
      setNow(Date.now());
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        what === 'test' ? 'Test sent' : 'New address made',
        what === 'test' ? 'Muse answers at its next check.' : 'Send Muse the setup message again so it checks the new one.',
      );
    } catch (err) {
      Alert.alert('That didn’t go through', friendlyError(err));
    } finally {
      setBusy(null);
    }
  };

  const confirmReplace = () =>
    Alert.alert('Replace the address?', 'The old one stops working at once. Send Muse the setup message again so it checks the new one.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Replace', style: 'destructive', onPress: () => void act('replace') },
    ]);

  const copy = (text: string) => {
    void Clipboard.setStringAsync(text);
    if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const status = museAgent.signalStatus(signal, signedIn, now);
  return (
    <Group label="Connection" footer="Muse can’t be called, so it checks this agent’s address every 5 seconds. The address says only whether work waits, never what.">
      {status.warning ? (
        <Row first>
          <Glyph icon="sf:exclamationmark.triangle" tint={colors.destructive} />
          <Text selectable style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.destructive }}>{status.warning}</Text>
        </Row>
      ) : null}
      {[status.talks, status.reaches].map((s, i) => (
        <Row key={s.line} first={!status.warning && i === 0}>
          <Glyph icon={s.ok ? 'sf:checkmark.circle.fill' : 'sf:circle.dashed'} {...(s.ok ? { tint: colors.success } : {})} />
          <Text selectable style={{ flex: 1, paddingVertical: 12, ...type.body, color: s.ok ? colors.label : colors.secondaryLabel }}>{s.line}</Text>
        </Row>
      ))}
      {signal ? (
        <>
          <Row onPress={() => void act('test')} disabled={busy !== null}>
            {busy === 'test' ? <View style={{ width: 28 }}><ActivityIndicator /></View> : <Glyph icon="sf:dot.radiowaves.left.and.right" />}
            <Text style={{ flex: 1, ...type.body, color: colors.accent }}>Test</Text>
          </Row>
          <Row onPress={() => copy(museAgent.museSetupMessage(orgUrl, signal.url))}>
            <Glyph icon="sf:text.bubble" />
            <Text style={{ flex: 1, ...type.body, color: colors.accent }}>Copy setup message</Text>
          </Row>
          <Row onPress={() => copy(signal.url)}>
            <Glyph icon="sf:doc.on.doc" />
            <Text style={{ flex: 1, ...type.body, color: colors.accent }}>Copy address</Text>
          </Row>
          <Row onPress={confirmReplace} disabled={busy !== null}>
            {busy === 'replace' ? <View style={{ width: 28 }}><ActivityIndicator /></View> : <Glyph icon="sf:arrow.triangle.2.circlepath" tint={colors.destructive} />}
            <Text style={{ flex: 1, ...type.body, color: colors.destructive }}>Replace address</Text>
          </Row>
        </>
      ) : (
        <Row>
          {failed ? <Glyph icon="sf:exclamationmark.circle" /> : <View style={{ width: 28 }}><ActivityIndicator /></View>}
          <Text style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.secondaryLabel }}>{failed ? 'Couldn’t read its address. It tries again in a few seconds.' : 'Loading…'}</Text>
        </Row>
      )}
    </Group>
  );
}
