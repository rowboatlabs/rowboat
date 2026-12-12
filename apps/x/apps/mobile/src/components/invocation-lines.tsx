import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Animated, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import type { Invocation } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { BottomSheet } from '@/components/bottom-sheet';
import { Image } from '@/components/sf-image';
import type { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { UNDER_MESSAGE, atWork, plainActivity, sentence } from '@/lib/spaces/invocations';
import { useColors, type Colors } from '@/theme/colors';

// What a space's agents are doing (Harbor spec §8; desktop invocation-lines.tsx,
// brought to the phone 2026-11-13), in two places since 2026-12-07 (desktop
// #1518 and #1519, here as their mobile follow-up):
//
// - At the end of the thread, one row per agent at work there (AgentActivity):
//   its avatar, the typing dots, what it is doing in plain words, and Open and
//   Stop. That is where its reply lands, so that is where people look.
// - Under a message, only what needs a person or went wrong (InvocationLines):
//   the agent waits on someone, couldn't finish, or didn't take the request.
//
// Queued, picked up and folded into the running turn are the agent's
// bookkeeping: the message is answered either way. Cancelling a request the
// agent hasn't picked up is in the message's long-press menu
// (cancelRequestActions). Tapping a running row opens the turn's activity.

const RUNNING: readonly Invocation['state'][] = ['working', 'waiting'];

/** Whether a stop is allowed: the invoker or a space admin, on an agent whose connector can stop. */
function stoppable(invocation: Invocation, me: string, isAdmin: boolean, canStop: ReadonlySet<string>): boolean {
  return RUNNING.includes(invocation.state) && !invocation.steers && (invocation.trigger.authorId === me || isAdmin) && canStop.has(invocation.agentId);
}

/** Cancel or stop one invocation, folding Harbor's answer at once (the live frame may trail it). */
function useCancel(client: SpacesClient, onUpdated: (invocation: Invocation) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const cancel = async (invocation: Invocation) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    setBusy(invocation.id);
    try {
      onUpdated(await client.cancelInvocation(invocation.id));
    } catch (err) {
      Alert.alert('Couldn’t stop it', friendlyError(err, "You're offline. Try again when you're back online."));
    } finally {
      setBusy(null);
    }
  };
  return { busy, cancel };
}

type Shared = {
  memberNames: ReadonlyMap<string, string>;
  me: string;
  /** A space admin may stop anyone's running agent. */
  isAdmin: boolean;
  /** Agents whose connector can stop a run (useAgentsCanStop). */
  canStop: ReadonlySet<string>;
  client: SpacesClient;
  /** The cancel's own answer, folded at once: the live frame may trail it. */
  onUpdated: (invocation: Invocation) => void;
};

export function InvocationLines({ invocations, working = [], memberNames, me, isAdmin, canStop, client, onUpdated, compact, onOpen }: Shared & {
  /** This message's invocations, in any state. */
  invocations: readonly Invocation[];
  /** Compact only: the agents at work in this message's thread (atWork), shown as dots. */
  working?: readonly Invocation[];
  /** In the space's stream (2026-11-13): one small icon per agent beside the replies link; the rows, Stop and the history are in the thread. */
  compact?: boolean;
  /** Compact only: opens the message's thread. */
  onOpen?: () => void;
}) {
  const colors = useColors();
  const { busy, cancel } = useCancel(client, onUpdated);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const list = invocations.filter((i) => UNDER_MESSAGE.includes(i.state));
  if (compact) {
    if (list.length === 0 && working.length === 0) return null;
    const said = [
      ...working.map((i) => `${memberNames.get(i.agentId) ?? 'The agent'}: ${plainActivity(i.activity)}`),
      ...list.map((i) => attention(i, memberNames.get(i.agentId) ?? 'The agent', colors).text),
    ];
    return (
      <Pressable
        hitSlop={8}
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLabel={said.join('. ')}
        accessibilityHint="Opens the thread"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', height: 18 }}
      >
        {working.map((invocation) => <TypingDots key={invocation.id} color={colors.secondaryLabel} />)}
        {list.map((invocation) => {
          const { icon, tone } = attention(invocation, '', colors);
          return <Image key={invocation.id} source={icon} style={{ width: 14, height: 14 }} tintColor={tone} />;
        })}
      </Pressable>
    );
  }
  if (list.length === 0) return null;
  const shownHistory = list.find((i) => i.id === historyFor && RUNNING.includes(i.state));

  return (
    <View style={{ marginTop: 4, gap: 4 }}>
      {list.map((invocation) => {
        const name = memberNames.get(invocation.agentId) ?? 'The agent';
        const running = RUNNING.includes(invocation.state);
        const { icon, text, tone } = attention(invocation, name, colors);
        return (
          <View key={invocation.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Image source={icon} style={{ width: 13, height: 13 }} tintColor={tone} />
            <Pressable
              disabled={!running}
              onPress={() => setHistoryFor(invocation.id)}
              accessibilityRole={running ? 'button' : undefined}
              accessibilityHint={running ? `Shows what ${name} has done this turn` : undefined}
              style={{ flexShrink: 1 }}
            >
              <Text numberOfLines={2} style={{ fontSize: 13, color: tone }}>{text}</Text>
            </Pressable>
            {invocation.link ? (
              <Pressable hitSlop={8} onPress={() => void Linking.openURL(invocation.link!).catch(() => {})} accessibilityRole="link">
                <Text style={{ fontSize: 13, fontWeight: '600', color: colors.secondaryLabel }}>Open</Text>
              </Pressable>
            ) : null}
            {stoppable(invocation, me, isAdmin, canStop) ? (
              <Pressable hitSlop={8} disabled={busy === invocation.id || invocation.stopRequested} onPress={() => void cancel(invocation)} accessibilityRole="button" accessibilityLabel={`Stop ${name}`}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: invocation.stopRequested || busy === invocation.id ? colors.tertiaryLabel : colors.destructive }}>
                  {invocation.stopRequested ? 'Stopping…' : 'Stop'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
      <ActivitySheet invocation={shownHistory} name={shownHistory ? memberNames.get(shownHistory.agentId) ?? 'The agent' : ''} onClose={() => setHistoryFor(null)} />
    </View>
  );
}

/** At the end of a thread: one row per agent at work in it, where its reply will land. */
export function AgentActivity({ invocations, threadRootId, profiles, memberNames, me, isAdmin, canStop, client, onUpdated }: Shared & {
  /** The thread's invocations, in any state. */
  invocations: readonly Invocation[];
  threadRootId: string;
  /** For the avatars. */
  profiles?: ReadonlyMap<string, { avatarUrl?: string }>;
}) {
  const colors = useColors();
  const { busy, cancel } = useCancel(client, onUpdated);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const list = useMemo(() => atWork(invocations, threadRootId), [invocations, threadRootId]);
  if (list.length === 0) return null;
  const shownHistory = list.find((i) => i.id === historyFor && i.state === 'working');
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 4, gap: 6 }}>
      {list.map((invocation) => {
        const name = memberNames.get(invocation.agentId) ?? 'The agent';
        const working = invocation.state === 'working';
        const text = working ? plainActivity(invocation.activity) : invocation.state === 'pending' ? 'Starting' : 'Up next';
        return (
          <View key={invocation.agentId} testID="agent-at-work" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 }}>
            <Avatar id={invocation.agentId} name={name} url={profiles?.get(invocation.agentId)?.avatarUrl} agent size={22} radius={5} />
            <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: '40%', fontSize: 13, fontWeight: '600', color: colors.label }}>{name}</Text>
            <TypingDots color={colors.secondaryLabel} />
            <Pressable
              disabled={!working}
              onPress={() => setHistoryFor(invocation.id)}
              accessibilityRole={working ? 'button' : undefined}
              accessibilityHint={working ? `Shows what ${name} has done so far` : undefined}
              style={{ flex: 1 }}
            >
              <Text numberOfLines={1} style={{ fontSize: 13, color: colors.secondaryLabel }}>{text}</Text>
            </Pressable>
            {invocation.link ? (
              <Pressable hitSlop={8} onPress={() => void Linking.openURL(invocation.link!).catch(() => {})} accessibilityRole="link" accessibilityLabel={`Open where ${name} runs`}>
                <Image source="sf:arrow.up.right.square" style={{ width: 17, height: 17 }} tintColor={colors.secondaryLabel} />
              </Pressable>
            ) : null}
            {stoppable(invocation, me, isAdmin, canStop) ? (
              <Pressable hitSlop={8} disabled={busy === invocation.id || invocation.stopRequested} onPress={() => void cancel(invocation)} accessibilityRole="button" accessibilityLabel={`Stop ${name}`}>
                <Image source="sf:stop.circle" style={{ width: 19, height: 19 }} tintColor={invocation.stopRequested || busy === invocation.id ? colors.tertiaryLabel : colors.destructive} />
              </Pressable>
            ) : null}
          </View>
        );
      })}
      <ActivitySheet invocation={shownHistory} name={shownHistory ? memberNames.get(shownHistory.agentId) ?? 'The agent' : ''} onClose={() => setHistoryFor(null)} />
    </View>
  );
}

/** For a message's long-press menu: cancel what it asked an agent for, while the agent hasn't picked it up. Invoker only. */
export function cancelRequestActions(
  invocations: readonly Invocation[] | undefined,
  { me, memberNames, client, onUpdated }: Pick<Shared, 'me' | 'memberNames' | 'client' | 'onUpdated'>,
): { key: string; label: string; run: () => void }[] {
  return (invocations ?? [])
    .filter((i) => (i.state === 'queued' || i.state === 'pending') && i.trigger.authorId === me)
    .map((i) => ({
      key: `cancel:${i.id}`,
      label: `Cancel request to ${memberNames.get(i.agentId) ?? 'the agent'}`,
      run: () =>
        void client.cancelInvocation(i.id).then(onUpdated, (err) => Alert.alert('Couldn’t cancel it', friendlyError(err, "You're offline. Try again when you're back online."))),
    }));
}

/** Everything the agent reported this turn, newest at the bottom, following along while it works. */
function ActivitySheet({ invocation, name, onClose }: { invocation: Invocation | undefined; name: string; onClose: () => void }) {
  const colors = useColors();
  const scrollRef = useRef<ScrollView>(null);
  const entries = invocation?.activityHistory ?? [];
  return (
    <BottomSheet visible={invocation !== undefined} onClose={onClose} maxHeight={0.6}
      style={{ paddingTop: 10, paddingBottom: 34, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: colors.background }}
    >
      <View style={{ alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.separator, marginBottom: 12 }} />
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label, paddingHorizontal: 20, paddingBottom: 8 }}>{name} · What it has done so far</Text>
      <ScrollView ref={scrollRef} onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })} contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 10 }}>
        {invocation && entries.length === 0 ? <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>{sentence(invocation.activity) || 'Working'}</Text> : null}
        {invocation
          ? entries.map((entry) => (
              <Text key={entry.id} selectable style={{ fontSize: 14, lineHeight: 19, color: colors.secondaryLabel }}>
                {sentence(entry.activity)}
              </Text>
            ))
          : null}
      </ScrollView>
    </BottomSheet>
  );
}

/** The same three pulsing dots as a person typing. */
function TypingDots({ color }: { color: string }) {
  const pulses = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.stagger(
        150,
        pulses.map((v) =>
          Animated.sequence([
            Animated.timing(v, { toValue: 1, duration: 300, useNativeDriver: true }),
            Animated.timing(v, { toValue: 0.3, duration: 300, useNativeDriver: true }),
          ]),
        ),
      ),
    );
    loop.start();
    return () => loop.stop();
  }, [pulses]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
      {pulses.map((v, i) => (
        <Animated.View key={i} style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: color, opacity: v }} />
      ))}
    </View>
  );
}

/** The line under a message: only an agent waiting on someone, or one that couldn't finish or didn't take it. */
function attention(invocation: Invocation, name: string, colors: Colors): { icon: string; text: string; tone: string } {
  switch (invocation.state) {
    case 'waiting':
      return { icon: 'sf:hand.raised', text: `${name} is waiting: ${invocation.activity ?? 'needs a reply'}`, tone: colors.label };
    case 'refused':
      return { icon: 'sf:nosign', text: `${name} didn’t take this: ${invocation.refusal?.message ?? 'not allowed'}`, tone: colors.secondaryLabel };
    default:
      return { icon: 'sf:exclamationmark.circle', text: invocation.error ? `${name} couldn’t finish: ${invocation.error}` : `${name} couldn’t finish`, tone: colors.destructive };
  }
}
