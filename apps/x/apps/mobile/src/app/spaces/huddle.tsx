import AsyncStorage from '@react-native-async-storage/async-storage';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DEFAULT_VOICE, isBuiltInVoice, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';

import { HuddleCallView } from '@/components/huddle/call-view';
import { HuddleStartView } from '@/components/huddle/start-view';
import { Image } from '@/components/sf-image';
import { liveGateway } from '@/lib/huddle/rowboat-api';
import { loadHuddleSetup, type HuddleSetup } from '@/lib/huddle/setup';
import { useHuddleCall, type HuddleEnded } from '@/lib/huddle/use-huddle-call';
import { useSpacesAccount } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

import { huddleAudioAvailable } from '../../../modules/huddle-audio';

// A huddle on the phone (2026-12-12, docs/huddles.md "On the phone"): the
// desktop's huddle window as one full-screen modal. Start (pick the agent and
// voice), then the call.

type Step = 'start' | 'call';
// A voice picked by hand is remembered per agent (2026-12-02); picking the default again forgets it.
const VOICES_KEY = 'rowboat.huddle.voices.v1';

export default function HuddleScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const account = useSpacesAccount();
  const { org, space, title, me } = useLocalSearchParams<{ org: string; space: string; title?: string; me: string }>();
  const client = useMemo(() => new SpacesClient({ baseUrl: `https://${org}`, token: (opts) => account.getAccessToken(opts) }), [org, account]);
  const getToken = account.getAccessToken;

  const [setup, setSetup] = useState<HuddleSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [gateway, setGateway] = useState<string | null | undefined>(undefined);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [voices, setVoices] = useState<Record<string, BuiltInVoice>>({});
  const [step, setStep] = useState<Step>('start');
  const [callKey, setCallKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadHuddleSetup(client, { spaceId: space, spaceName: title ?? 'this space', selfMemberId: me })
      .then((s) => {
        if (cancelled) return;
        setSetup(s);
        setAgentId((id) => id ?? s.mine[0]?.id ?? s.shared[0]?.id ?? null);
      })
      .catch((err: unknown) => !cancelled && setSetupError(friendlyError(err)));
    void liveGateway().then((url) => !cancelled && setGateway(url));
    void AsyncStorage.getItem(VOICES_KEY).then((raw) => {
      if (!raw || cancelled) return;
      try {
        setVoices(JSON.parse(raw) as Record<string, BuiltInVoice>);
      } catch {
        /* a bad entry is forgotten */
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, space, title, me]);

  const agent = setup ? [...setup.mine, ...setup.shared].find((a) => a.id === agentId) ?? null : null;
  const voice = (agent && voices[agent.id]) || DEFAULT_VOICE;
  const pickVoice = (v: BuiltInVoice) => {
    if (!agent) return;
    const next = { ...voices };
    if (v === DEFAULT_VOICE) delete next[agent.id];
    else next[agent.id] = v;
    setVoices(next);
    void AsyncStorage.setItem(VOICES_KEY, JSON.stringify(next)).catch(() => {});
  };

  const onEnded = useCallback((ended: HuddleEnded) => {
    if (ended.error) Alert.alert('Huddle', ended.error);
    // The review, which posts the summary and the tasks, follows in the next change.
    router.back();
  }, []);

  const available: true | null | string = !huddleAudioAvailable
    ? 'Update Rowboat to huddle from your phone.'
    : gateway === undefined ? null : gateway === null ? 'Huddles aren’t available right now. Try again in a minute.' : true;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: step === 'start' }} />
      {step === 'start' ? (
        <>
          <View style={{ position: 'absolute', top: insets.top + 8, left: 16, zIndex: 2 }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={10} onPress={() => router.back()} style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
              <Image source="sf:xmark" style={{ width: 13, height: 13 }} tintColor={colors.secondaryLabel} />
            </Pressable>
          </View>
          {setupError ? (
            <Centered text={setupError} />
          ) : !setup ? (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator /></View>
          ) : !agent ? (
            <Centered text="Add an agent to this space to huddle with it." />
          ) : (
            <HuddleStartView
              mine={setup.mine}
              shared={setup.shared}
              agentId={agent.id}
              onPick={setAgentId}
              voice={voice}
              defaultVoice={DEFAULT_VOICE}
              onVoice={pickVoice}
              available={available}
              onStart={() => {
                setCallKey((k) => k + 1);
                setStep('call');
              }}
            />
          )}
        </>
      ) : step === 'call' && agent && gateway ? (
        <Call
          key={callKey}
          client={client}
          orgId={org}
          getToken={getToken}
          websocketApiUrl={gateway}
          spaceId={space}
          agent={agent}
          keyterms={setup?.keyterms ?? []}
          voice={isBuiltInVoice(voice) ? voice : DEFAULT_VOICE}
          onEnded={onEnded}
        />
      ) : null}
    </View>
  );
}

function Call(props: { client: SpacesClient; orgId: string; getToken: (opts?: { forceRefresh?: boolean }) => Promise<string>; websocketApiUrl: string; spaceId: string; agent: NonNullable<HuddleSetup['mine'][number]>; keyterms: string[]; voice: BuiltInVoice; onEnded: (ended: HuddleEnded) => void }) {
  const { agent } = props;
  const call = useHuddleCall({
    client: props.client,
    orgId: props.orgId,
    getToken: props.getToken,
    websocketApiUrl: props.websocketApiUrl,
    spaceId: props.spaceId,
    agent: { id: agent.id, name: agent.name },
    briefing: agent.briefing,
    keyterms: props.keyterms,
    voice: props.voice,
    ...(agent.team ? { team: agent.team } : {}),
    // Someone else's agent isn't woken: a warm-up is a run on its owner's setup.
    warm: !agent.owner,
    onEnded: props.onEnded,
  });
  return <HuddleCallView call={call} agentId={agent.id} agentName={agent.name} />;
}

function Centered({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }}>
      <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center' }}>{text}</Text>
    </View>
  );
}
