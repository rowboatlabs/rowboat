import AsyncStorage from '@react-native-async-storage/async-storage';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { sameTask, transcriptText, type HuddleExtract, type HuddleLiveTask } from '@x/shared/dist/huddle.js';
import { postHuddle } from '@x/spaces-client/dist/huddle-post.js';
import { DEFAULT_VOICE, isBuiltInVoice, type BuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import { huddleSpacesOf } from '@x/spaces-client/dist/huddle-spaces.js';
import { liveInstructions } from '@x/spaces-client/dist/huddle-live.js';

import { HuddleCallView } from '@/components/huddle/call-view';
import { HuddleReviewView, type HuddleDraft } from '@/components/huddle/review-view';
import { HuddleStartView } from '@/components/huddle/start-view';
import { Image } from '@/components/sf-image';
import { extractHuddle } from '@/lib/huddle/brain';
import { dropPrestarted, liveKey, prestartLive } from '@/lib/huddle/live-connection';
import { liveGateway } from '@/lib/huddle/rowboat-api';
import { loadHuddleSetup, type HuddleSetup } from '@/lib/huddle/setup';
import { useHuddleCall, type HuddleEnded } from '@/lib/huddle/use-huddle-call';
import { useSpacesAccount } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { friendlyError } from '@/lib/spaces/errors';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

import { huddleAudioAvailable } from '../../../modules/huddle-audio';
import { Bone, Pulse } from '@/components/skeleton';

// A huddle on the phone (2026-12-12, docs/huddles.md "On the phone"): the
// desktop's huddle window as one full-screen modal. Start (pick the agent and
// voice), the call, then the review, which posts the summary and the approved
// tasks into the space exactly as the desktop does (spaces-client's
// huddle-post.ts) and opens the huddle's thread.

type Step = 'start' | 'call' | 'review' | 'posting';
const EMPTY_SUMMARY: HuddleExtract['summary'] = { done: [], broken: [], asked: [] };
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

  // After the call.
  const [minutes, setMinutes] = useState(1);
  const [summary, setSummary] = useState<HuddleExtract['summary']>(EMPTY_SUMMARY);
  const [drafts, setDrafts] = useState<HuddleDraft[]>([]);
  const [reading, setReading] = useState<'reading' | 'failed' | null>(null);
  const callAtRef = useRef(0);
  const transcriptRef = useRef('');
  const liveTasksRef = useRef<HuddleLiveTask[]>([]);
  const droppedRef = useRef<string[]>([]);

  /** Reads the standup: with a list from the call, what it adds is suggested; with none, it is the list. */
  const pickOut = useCallback(async () => {
    if (!agent) return;
    const agreed = liveTasksRef.current.length > 0;
    setReading('reading');
    try {
      const out = await extractHuddle(getToken, { agentName: agent.name, transcript: transcriptRef.current, ...(agreed ? { tasks: liveTasksRef.current } : {}) });
      // Taken off the list in the call: not suggested again.
      const found = out.tasks.filter((t) => !droppedRef.current.some((title) => sameTask(title, t.title)));
      setSummary(out.summary);
      setDrafts((all) => {
        const from = all.reduce((max, d) => Math.max(max, d.key), -1) + 1;
        const fresh = found.filter((t) => !all.some((d) => sameTask(d.title, t.title)));
        const doer = agent.team ? (agent.team.find((m) => m.mine) ?? agent.team[0])?.id : undefined;
        return [...all, ...fresh.map((t, i) => ({ ...t, ...(doer ? { agentId: doer } : {}), key: from + i, approved: !agreed || t.asked, ...(agreed ? { suggested: true } : {}) }))];
      });
      setReading(null);
    } catch {
      setReading('failed');
    }
  }, [agent, getToken]);

  const onEnded = useCallback((ended: HuddleEnded) => {
    if (ended.error) Alert.alert('Huddle', ended.error);
    setMinutes(Math.max(1, Math.round((Date.now() - callAtRef.current) / 60_000)));
    liveTasksRef.current = ended.tasks;
    droppedRef.current = ended.dropped;
    const spoke = ended.lines.some((l) => l.who === 'you');
    if (!spoke && ended.tasks.length === 0) {
      setStep('start');
      return;
    }
    transcriptRef.current = transcriptText(agent?.name ?? 'the agent', ended.lines);
    setSummary(EMPTY_SUMMARY);
    setDrafts(ended.tasks.map(({ kind, title: t, detail, quote, asked, agentId: who }, key) => ({ kind, title: t, detail, quote, asked, ...(who ? { agentId: who } : {}), key, approved: true })));
    setStep('review');
    if (spoke) void pickOut();
    else setReading(null);
  }, [agent, pickOut]);

  const post = async (withTasks: boolean) => {
    if (!agent) return;
    setStep('posting');
    try {
      const tasks = withTasks
        ? drafts.filter((d) => d.approved && d.title.trim()).map((d) => ({ kind: d.kind, title: d.title.trim(), detail: d.detail.trim(), quote: d.quote, asked: d.asked, ...(d.agentId ? { agentId: d.agentId } : {}) }))
        : [];
      const { root } = await postHuddle(huddleSpacesOf(client), { spaceId: space, agent: { id: agent.id, name: agent.name }, summary, tasks, ...(agent.team ? { team: agent.team } : {}) });
      // The huddle's thread, where the agent reports on the tasks.
      router.dismiss();
      router.push({ pathname: '/spaces/thread', params: { org, space, root: root.id, title: title ?? 'Thread', me } });
    } catch (err) {
      Alert.alert('Couldn’t post the huddle', friendlyError(err));
      setStep('review');
    }
  };

  const discard = () => Alert.alert('Discard this huddle?', 'Nothing will be posted, and the agent won’t get the tasks.', [
    { text: 'Keep', style: 'cancel' },
    { text: 'Discard', style: 'destructive', onPress: () => router.back() },
  ]);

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
    // The review is a grouped list, as Settings is; the start and the call sit on the plain ground.
    <View style={{ flex: 1, backgroundColor: step === 'review' || step === 'posting' ? colors.groupedBackground : colors.background }}>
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
              mine={setup.mine}
              shared={setup.shared}
              agentId={agent.id}
              onPick={setAgentId}
              voice={voice}
              defaultVoice={DEFAULT_VOICE}
              onVoice={pickVoice}
              available={available}
              onStart={() => {
                callAtRef.current = Date.now();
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
      ) : agent ? (
        <HuddleReviewView
          agentName={agent.name}
          {...(agent.team ? { team: agent.team } : {})}
          minutes={minutes}
          summary={summary}
          drafts={drafts}
          reading={reading}
          onRetry={() => void pickOut()}
          posting={step === 'posting'}
          onChange={setDrafts}
          onPost={(withTasks) => void post(withTasks)}
          onDiscard={discard}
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
