import AsyncStorage from '@react-native-async-storage/async-storage';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DEFAULT_VOICE, isBuiltInVoice, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import { huddleSpacesOf } from '@x/spaces-client/dist/huddle-spaces.js';
import { liveInstructions } from '@x/spaces-client/dist/huddle-live.js';

import { HuddleCallView } from '@/components/huddle/call-view';
import { HuddleOrb } from '@/components/huddle/orb';
import { HuddleStartView } from '@/components/huddle/start-view';
import { HuddleWrapUpView } from '@/components/huddle/wrap-up-view';
import { Image } from '@/components/sf-image';
import { postRecap } from '@/lib/huddle/brain';
import { dropPrestarted, liveKey, prestartLive } from '@/lib/huddle/live-connection';
import { liveGateway } from '@/lib/huddle/rowboat-api';
import { loadHuddleSetup, type HuddleSetup } from '@/lib/huddle/setup';
import type { HuddleSummary } from '@x/shared/dist/huddle.js';
import { useHuddleCall, type HuddleEnded } from '@/lib/huddle/use-huddle-call';
import type { StartedItem } from '@/lib/huddle/started';
import { useSpacesAccount } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

import { huddleAudioAvailable } from '../../../modules/huddle-audio';
import { Bone, Pulse } from '@/components/skeleton';

// A huddle on the phone (2026-12-12, docs/huddles.md "On the phone"): the
// desktop's huddle window as one full-screen modal. Start (pick the agent and
// voice), then the call. Hanging up ends it: the recap is written and posted
// in the space exactly as the desktop does (spaces-client's huddle-post.ts),
// and the wrap-up shows it with what was handed off until Done (2026-12-21).
// 2026-12-19: the call's task list and the review went (docs/huddles.md); what
// is asked for is done in the Space during the call.

type Step = 'start' | 'call' | 'ending' | 'wrapup';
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
  const [wrapUp, setWrapUp] = useState<{ summary: HuddleSummary | null; items: StartedItem[]; minutes: number } | null>(null);
  const callStartRef = useRef(0);
  useEffect(() => {
    if (step === 'call') callStartRef.current = Date.now();
  }, [step]);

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

  // The call is over. A recap that can't be written or posted is not worth keeping the person
  // for: what they asked for was done in the call (the desktop's hungUp, 2026-12-19).
  const onEnded = useCallback((ended: HuddleEnded) => {
    if (ended.error) Alert.alert('Huddle', ended.error);
    if (!agent || !ended.lines.some((l) => l.who === 'you')) {
      setStep('start');
      return;
    }
    setStep('ending');
    const items = ended.items ?? [];
    const minutes = Math.max(1, Math.round((Date.now() - callStartRef.current) / 60_000));
    void postRecap(getToken, huddleSpacesOf(client), { spaceId: space, agent: { id: agent.id, name: agent.name }, lines: ended.lines })
      .then((r) => r.summary, (err: unknown) => {
        console.warn('[huddle] no recap posted:', err instanceof Error ? err.message : err);
        return null;
      })
      .then((summary) => {
        // Nothing to recap and nothing handed off: nothing to show either.
        const empty = !summary || summary.done.length + summary.broken.length + summary.asked.length === 0;
        if (empty && items.length === 0) return router.back();
        setWrapUp({ summary, items, minutes });
        setStep('wrapup');
      });
  }, [agent, getToken, client, space]);

  // The call is made while the start screen shows, so Start finds it up (2026-12-12, the desktop's
  // since 2026-12-07; docs/huddles.md "Connecting"): connecting is ~3.5 s of round trips that can't
  // overlap a tap. It has no mic until Start and is hung up after 25 s if not taken
  // (lib/huddle/live-connection.ts). Another agent or voice makes another; leaving the screen, or
  // the app going to the background, hangs it up, since a suspended app's timer can't.
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setForeground(s === 'active'));
    return () => sub.remove();
  }, []);
  const managed = !!agent?.team && agent.team.length > 0;
  const aheadInstructions = agent && setup ? liveInstructions(agent.name, agent.briefing, setup.keyterms, managed) : null;
  const callVoice = isBuiltInVoice(voice) ? voice : DEFAULT_VOICE;
  const canCall = huddleAudioAvailable && !!gateway;
  const getTokenRef = useRef(getToken);
  useEffect(() => {
    getTokenRef.current = getToken;
  }, [getToken]);
  useEffect(() => {
    if (step !== 'start' || !foreground || !canCall || !gateway || !agent || !aheadInstructions) {
      if (!foreground) dropPrestarted();
      return;
    }
    // A quick run through the agents or voices makes only the one that is settled on.
    const timer = setTimeout(() => prestartLive(liveKey(agent.id, callVoice, aheadInstructions), {
      websocketApiUrl: gateway, getToken: () => getTokenRef.current(), instructions: aheadInstructions, voice: callVoice,
    }), 300);
    return () => clearTimeout(timer);
  }, [step, foreground, canCall, gateway, agent, aheadInstructions, callVoice]);
  useEffect(() => dropPrestarted, []);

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
            <Pulse style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 }}><Bone width={180} height={180} radius={90} /><Bone width={140} height={14} /></Pulse>
          ) : !agent ? (
            <Centered text="Add an agent to this space to huddle with it." />
          ) : (
            <HuddleStartView
              spaceName={title ?? 'this space'}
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
          voice={callVoice}
          onEnded={onEnded}
        />
      ) : step === 'wrapup' && wrapUp && agent ? (
        <HuddleWrapUpView agentName={agent.name} minutes={wrapUp.minutes} summary={wrapUp.summary} items={wrapUp.items} onDone={() => router.back()} />
      ) : agent ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 }} accessibilityRole="progressbar" accessibilityLabel="Wrapping up">
          <HuddleOrb id={agent.id} size={240} mode="thinking" />
          <Text style={{ ...type.bodyStrong, marginTop: 4, color: colors.secondaryLabel }}>Wrapping up…</Text>
        </View>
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
