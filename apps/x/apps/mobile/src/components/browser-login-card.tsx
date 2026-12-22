import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';
import type { BrowserLoginCard as Card, Message } from '@rowboat/spaces-protocol';
import { browserSignedInReply } from '@x/spaces-client/dist/connection-display.js';

import { Image } from '@/components/sf-image';
import type { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors } from '@/theme/colors';

// The space's browser asking someone to sign in (2026-12-07, desktop
// browser-login-card.tsx; on the phone 2026-12-12, #1465). The card carries no
// address: Open browser asks Harbor for the live view, which it answers only
// to a person in the space, and it opens in a Safari sheet. I've signed in is
// the person's own reply mentioning the agent, so it carries on. Renders
// INSTEAD of the body, which is Harbor's text for card-blind clients.
export function BrowserLoginCard({ card, message, client, memberNames }: {
  card: Card;
  message: Pick<Message, 'spaceId' | 'threadRoot' | 'id'>;
  client: SpacesClient;
  memberNames: ReadonlyMap<string, string>;
}) {
  const colors = useColors();
  const [busy, setBusy] = useState<'open' | 'done' | null>(null);
  const [told, setTold] = useState(false);
  const agent = memberNames.get(card.agentId) ?? 'The agent';

  const act = async (what: 'open' | 'done', run: () => Promise<unknown>, failed: string) => {
    if (busy) return;
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setBusy(what);
    try {
      await run();
    } catch (err) {
      Alert.alert(failed, friendlyError(err, "You're offline. Try again when you're back online."));
    } finally {
      setBusy(null);
    }
  };
  const open = () =>
    act('open', async () => {
      const { url } = await client.openConnectionBrowser(message.spaceId, card.connectionId);
      await WebBrowser.openBrowserAsync(url, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET });
    }, 'Couldn’t open the browser');
  const done = () =>
    act('done', async () => {
      await client.postMessage(message.spaceId, { body: browserSignedInReply(card, agent), threadRoot: message.threadRoot ?? message.id, actingMode: 'direct' });
      setTold(true);
    }, `Couldn’t tell ${agent}`);

  const button = (label: string, onPress: () => void, primary: boolean, spinning: boolean, disabled = false) => (
    <Pressable
      disabled={busy !== null || disabled}
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7,
        borderRadius: 9, borderCurve: 'continuous',
        backgroundColor: primary ? colors.accent : colors.background,
        borderWidth: primary ? 0 : 0.5, borderColor: colors.separator,
        opacity: pressed || disabled || (busy !== null && !spinning) ? 0.6 : 1,
      })}
    >
      {spinning ? <ActivityIndicator size="small" color={primary ? colors.onAccent : colors.secondaryLabel} /> : null}
      <Text style={{ fontSize: 14, fontWeight: '600', color: primary ? colors.onAccent : colors.label }}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ marginTop: 4, padding: 12, borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator, backgroundColor: colors.secondaryBackground }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <Image source="sf:globe" style={{ width: 17, height: 17, marginTop: 1 }} tintColor={colors.secondaryLabel} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Sign in to {card.site}</Text>
          <Text style={{ fontSize: 13, lineHeight: 18, color: colors.secondaryLabel }}>
            {agent} is waiting in this space’s browser. Whatever you sign in to here, every agent in the space can use as that account.
          </Text>
        </View>
      </View>
      <View style={{ marginTop: 10, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {button('Open browser', () => void open(), true, busy === 'open')}
        {button(told ? `Told ${agent}` : 'I’ve signed in', () => void done(), false, busy === 'done', told)}
      </View>
    </View>
  );
}
