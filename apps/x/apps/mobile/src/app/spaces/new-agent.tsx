import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { AgentListing, HostingDeviceSignIn, LlmProvider, Space } from '@rowboat/spaces-protocol';
import { agentOnboarding } from '@x/shared';

import { Field, PersonalityFields } from '@/components/agent-form';
import { Chevron, Glyph, Group, PrimaryButton, Row, Tick } from '@/components/grouped';
import { RowboatMark } from '@/components/rowboat-mark';
import { Image } from '@/components/sf-image';
import { PROVIDER_INFO, fundingChoices, fundingReady, keyProviders, pickedFunding } from '@/lib/spaces/agent-funding';
import { agentLogo } from '@/lib/spaces/agent-logos';
import { CONNECT_SETUPS, newAgentChoices } from '@/lib/spaces/agent-setups';
import { HOSTING_POLL_MS, MANAGED_KINDS, kindLabel } from '@/lib/spaces/agents';
import { friendlyError } from '@/lib/spaces/errors';
import { markSpacesChanged, useOrgClient } from '@/lib/spaces/invites';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonDetail, SkeletonRows } from '@/components/skeleton';

// New agent (2026-12-12, #1477; desktop agents-dialog.tsx since #1535): the
// agents first, each with a chip for every place it runs. A chip leads to that
// pair's form with nothing left to pick. Rowboat cloud is the one form here
// (#1497's last two steps as one grouped form: what it runs on, then a name,
// a description and personality, and where it joins), then a last screen that
// follows the agent to ready and does what is left: the key the owner typed,
// or the ChatGPT sign-in. Every other place is connect-agent.tsx with its setup
// and kind fixed. "This computer" is an agent the desktop app runs, so the
// phone never lists it.

type Funding = agentOnboarding.Funding;
type PendingKey = agentOnboarding.PendingKey;
type KeyProvider = Exclude<LlmProvider, 'chatgpt'>;

const MUSE_MARK = require('@/assets/images/agents/muse.png');
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

export default function NewAgentScreen() {
  const params = useLocalSearchParams<{ org: string; me: string; path?: string; kind?: string }>();
  if (params.path === 'create' && params.kind) return <CreateAgent kind={params.kind} />;
  if (params.path === 'where' && params.kind) return <PlaceList kind={params.kind} />;
  return <AgentList />;
}

/** An agent's mark on the list when it has no official logo (lib/spaces/agent-logos.ts): an SF Symbol. */
function kindIcon(kind: string): string {
  if (kind === 'hermes') return 'sf:sparkles';
  if (kind === 'openclaw') return 'sf:pawprint';
  if (kind === 'custom') return 'sf:puzzlepiece.extension';
  return 'sf:chevron.left.forwardslash.chevron.right';
}

/** A kind's mark: its official logo on a white tile (they're drawn for one), else its symbol. */
function KindMark({ kind }: { kind: string }) {
  const colors = useColors();
  const logo = agentLogo(kind, colors.isDark);
  if (!logo) {
    return (
      <View style={{ width: 32, height: 32, borderRadius: 8, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
        {/* Muse's own mark (2026-12-22, #1854): as a coding agent's </> it read as Muse Code's twin. */}
        {kind === 'muse' ? <Image source={MUSE_MARK} style={{ width: 17, height: 17 }} accessibilityIgnoresInvertColors /> : <Image source={kindIcon(kind)} style={{ width: 16, height: 16 }} tintColor={colors.secondaryLabel} />}
      </View>
    );
  }
  return <Image source={logo} style={{ width: 32, height: 32, borderRadius: 8 }} contentFit="contain" />;
}

function placeIcon(id: string): string | null {
  if (id === agentOnboarding.ROWBOAT_RUNS_IT) return null;
  if (id === 'hermes') return 'sf:server.rack';
  if (id === 'custom') return 'sf:wrench.and.screwdriver';
  return 'sf:link';
}

// Two steps (2026-12-16, Gagan): the agent first (Claude Code, Hermes...),
// then on its own screen where it runs (Rowboat cloud, Replicas, Maritime...),
// each with its mark and what it means. Was one list with the places as chips.

/** The org's managed kinds: a server with no managed hosting has no Rowboat cloud (desktop does the same). */
function useManagedKinds(org: string): string[] | null {
  const client = useOrgClient(org);
  const [managed, setManaged] = useState<string[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    client
      .managedAgentKinds()
      .then(({ kinds }) => !cancelled && setManaged(kinds.filter((k) => MANAGED_KINDS.some((m) => m.kind === k))))
      .catch(() => !cancelled && setManaged([]));
    return () => {
      cancelled = true;
    };
  }, [client]);
  return managed;
}

function pickPlace(org: string, me: string, kind: string, place: string) {
  if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
  if (place === agentOnboarding.ROWBOAT_RUNS_IT) router.push({ pathname: '/spaces/new-agent', params: { org, me, path: 'create', kind } });
  else router.push({ pathname: '/spaces/connect-agent', params: { org, me, setup: place, kind } });
}

function AgentList() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const managed = useManagedKinds(params.org);
  const choose = (choice: agentOnboarding.AgentChoice) => {
    // One place (a custom agent): nothing to choose, straight there.
    if (choice.places.length === 1) return pickPlace(params.org, params.me, choice.kind, choice.places[0]!.id);
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    router.push({ pathname: '/spaces/new-agent', params: { org: params.org, me: params.me, path: 'where', kind: choice.kind } });
  };

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 16 }}>
      <Stack.Screen options={{ title: 'New agent' }} />
      {managed === null ? (
        <SkeletonRows count={5} subtitle label />
      ) : (
        <Group label="Pick an agent" footer="To run Claude Code or Codex on your own computer with your login, use the desktop app.">
          {newAgentChoices(managed).map((choice, i) => (
            <Pressable
              key={choice.kind}
              accessibilityRole="button"
              onPress={() => choose(choice)}
              style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
            >
              {i === 0 ? null : <View style={{ height: 0.5, marginLeft: 58, backgroundColor: colors.separator }} />}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11 }}>
                <KindMark kind={choice.kind} />
                <View style={{ flex: 1, gap: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text numberOfLines={1} style={{ flexShrink: 0, ...type.bodyStrong, color: colors.label }}>{choice.label}</Text>
                    {choice.tag ? (
                      <View style={{ flexShrink: 1, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
                        <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: '600', color: colors.secondaryLabel }}>{choice.tag}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{choice.blurb}</Text>
                </View>
                <Chevron />
              </View>
            </Pressable>
          ))}
        </Group>
      )}
    </ScrollView>
  );
}

/** What a place means, under its name. Rowboat cloud is Rowboat's; the rest are the connect setups' own words. */
function placeBlurb(id: string): string {
  if (id === agentOnboarding.ROWBOAT_RUNS_IT) return 'Rowboat runs it for you. Nothing to set up.';
  return CONNECT_SETUPS.find((s) => s.id === id)?.description ?? '';
}

function PlaceMark({ id }: { id: string }) {
  const colors = useColors();
  const logo = agentLogo(id, colors.isDark);
  const icon = placeIcon(id);
  // Rowboat's own mark stands bare, no tile behind it (2026-12-16, Gagan).
  if (!logo && !icon) {
    return (
      <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
        <RowboatMark inline size={24} tint={colors.label} />
      </View>
    );
  }
  return (
    <View style={{ width: 32, height: 32, borderRadius: 8, borderCurve: 'continuous', overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}>
      {logo ? (
        <Image source={logo} style={{ width: 32, height: 32 }} contentFit="contain" />
      ) : icon ? (
        <Image source={icon} style={{ width: 16, height: 16 }} tintColor={colors.secondaryLabel} />
      ) : (
        <RowboatMark inline size={18} tint={colors.label} />
      )}
    </View>
  );
}

/** Step two: where the picked agent runs. */
function PlaceList({ kind }: { kind: string }) {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const managed = useManagedKinds(params.org);
  const choice = managed === null ? undefined : newAgentChoices(managed).find((c) => c.kind === kind);
  const label = kind === 'custom' ? 'Custom agent' : kindLabel(kind);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 16 }}>
      <Stack.Screen options={{ title: label }} />
      <View style={{ alignItems: 'center', gap: 8, paddingVertical: 8 }}>
        <View style={{ transform: [{ scale: 1.5 }], marginVertical: 8 }}>
          <KindMark kind={kind} />
        </View>
        <Text style={{ ...type.title, color: colors.label, textAlign: 'center' }}>Where should {label} run?</Text>
      </View>
      {managed === null ? (
        <SkeletonRows count={4} subtitle />
      ) : (
        <Group>
          {(choice?.places ?? []).map((place, i) => (
            <Pressable
              key={place.id}
              accessibilityRole="button"
              accessibilityLabel={`${label} on ${place.label}`}
              onPress={() => pickPlace(params.org, params.me, kind, place.id)}
              style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
            >
              {i === 0 ? null : <View style={{ height: 0.5, marginLeft: 58, backgroundColor: colors.separator }} />}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11 }}>
                <PlaceMark id={place.id} />
                <View style={{ flex: 1, gap: 1 }}>
                  <Text numberOfLines={1} style={{ ...type.bodyStrong, color: colors.label }}>{place.label}</Text>
                  {placeBlurb(place.id) ? <Text numberOfLines={2} style={{ ...type.caption, color: colors.secondaryLabel }}>{placeBlurb(place.id)}</Text> : null}
                </View>
                <Chevron />
              </View>
            </Pressable>
          ))}
        </Group>
      )}
    </ScrollView>
  );
}

interface Created {
  agentId: string;
  name: string;
  funding: Funding;
  spaceNames: string[];
  billed: boolean;
}

function CreateAgent({ kind }: { kind: string }) {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const client = useOrgClient(params.org);

  const [offered, setOffered] = useState<boolean | null>(null);
  const [billing, setBilling] = useState<{ billed: boolean; upgradeUrl?: string }>({ billed: false });
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    client
      .managedAgentKinds()
      .then(({ kinds, billed, upgradeUrl }) => {
        if (cancelled) return;
        setOffered(kinds.includes(kind));
        setBilling({ billed: billed === true, ...(upgradeUrl ? { upgradeUrl } : {}) });
      })
      .catch((err) => !cancelled && (setOffered(false), setLoadError(friendlyError(err))));
    client
      .listSpaces()
      .then((list) => !cancelled && setSpaces(list.filter((s) => s.kind !== 'direct' && !s.archived).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, kind]);

  const label = kindLabel(kind);
  const [picked, setPicked] = useState<Funding | null>(null);
  const funding = pickedFunding(kind, picked);
  const providers = keyProviders(kind);
  const [provider, setProvider] = useState<KeyProvider>(providers[0] ?? 'openai');
  // Held in memory only, and dropped once the agent has it or the screen goes (desktop: "Keep this open").
  const [apiKey, setApiKey] = useState('');
  const [name, setName] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const shownName = nameEdited ? name : label;
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  // Every space unless unticked, and the DM (2026-10-08 on the desktop).
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [withDirect, setWithDirect] = useState(true);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const [pendingKey, setPendingKey] = useState<PendingKey | null>(null);

  const ready = fundingReady(kind, picked, apiKey) && shownName.trim() !== '';

  const toggle = (id: string) =>
    setSkipped((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const create = async () => {
    if (!ready || busy || !funding) return;
    setBusy(true);
    const displayName = shownName.trim();
    let agentId: string;
    try {
      const { agent } = await client.createManagedAgent({
        displayName,
        kind,
        // Claude Code takes its key at creation; Hermes and Codex once the machine is up.
        ...(kind === 'claude-code' ? { anthropicApiKey: apiKey.trim() } : {}),
      });
      agentId = agent.id;
    } catch (err) {
      // Past the plan's agents (2026-11-04): Harbor says so, and the way out is the upgrade.
      const message = friendlyError(err);
      const upgradeUrl = billing.upgradeUrl;
      Alert.alert("Couldn't create the agent", message, upgradeUrl && message.startsWith('Your Rowboat plan includes')
        ? [{ text: 'Cancel', style: 'cancel' }, { text: 'Upgrade', onPress: () => void WebBrowser.openBrowserAsync(upgradeUrl) }]
        : undefined);
      setBusy(false);
      return;
    }
    setPendingKey(funding === 'key' && kind !== 'claude-code' ? { provider, apiKey: apiKey.trim() } : null);
    setApiKey('');

    // The agent exists now: what follows can fail without undoing it, and says what was missed.
    const missed: string[] = [];
    const description = title.trim();
    const personality = instructions.trim();
    if (description || personality) {
      await client
        .setAgentProfile(agentId, { ...(description ? { title: description } : {}), ...(personality ? { instructions: personality } : {}) })
        .catch(() => missed.push('its description and personality'));
    }
    const into = spaces.filter((s) => !skipped.has(s.id));
    const joined = await Promise.allSettled(into.map((s) => client.addMembers(s.id, [agentId])));
    joined.forEach((r, i) => r.status === 'rejected' && missed.push(`#${into[i]!.name}`));
    if (withDirect) await client.openDirect(agentId).catch(() => missed.push('your direct messages'));
    if (into.length > 0 || withDirect) markSpacesChanged(params.org);
    if (missed.length > 0) Alert.alert(`${displayName} was created`, `But it couldn't be added to ${missed.join(', ')}. You can try again from its page.`);

    setBusy(false);
    setCreated({ agentId, name: displayName, funding, spaceNames: into.filter((_, i) => joined[i]!.status === 'fulfilled').map((s) => s.name), billed: billing.billed });
  };

  if (created) {
    return <GettingReady created={created} pendingKey={pendingKey} onKeyApplied={() => setPendingKey(null)} />;
  }

  if (offered === null) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 32 }}>
        <Stack.Screen options={{ title: label }} />
        <SkeletonDetail />
      </ScrollView>
    );
  }

  if (!offered) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 24, gap: 12 }}>
        <Stack.Screen options={{ title: label }} />
        <Text style={{ ...type.body, textAlign: 'center', color: colors.secondaryLabel }}>
          {loadError ?? `This server doesn’t run ${label} for you. Go back and pick another place for it.`}
        </Text>
      </ScrollView>
    );
  }

  const choices = fundingChoices(kind, billing.billed);

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
    >
      <Stack.Screen options={{ title: label }} />

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 2 }}>
        <RowboatMark size={20} tint={colors.label} />
        <Text style={{ flex: 1, ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>
          On Rowboat cloud: ready in a minute or two, with nothing to connect, and yours from any device.
        </Text>
      </View>

      <Group
        label="What should it run on?"
        footer={funding === 'key' ? (kind === 'claude-code' ? 'It goes to the agent’s machine and nowhere else; Rowboat keeps no copy.' : 'Added as soon as its machine is up. It goes to the agent’s machine and nowhere else; Rowboat keeps its last characters.') : undefined}
      >
        {choices.map((c, i) => {
          const on = funding === c.funding;
          return (
            <View key={c.funding}>
              <Row first={i === 0} onPress={choices.length > 1 ? () => setPicked(c.funding) : undefined}>
                <Glyph icon={c.funding === 'chatgpt' ? 'sf:person.crop.circle' : c.funding === 'key' ? 'sf:key' : 'sf:bolt'} />
                <View style={{ flex: 1, paddingVertical: 10, gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ ...type.body, color: colors.label }}>{c.title}</Text>
                    {c.tag ? (
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
                        <Text style={{ fontSize: 11, fontWeight: '600', color: colors.secondaryLabel }}>{c.tag}</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={{ ...type.caption, color: colors.secondaryLabel }}>{c.note}</Text>
                </View>
                {choices.length > 1 && on ? <Image source="sf:checkmark" style={{ width: 15, height: 15 }} tintColor={colors.accent} /> : null}
              </Row>
              {on && c.funding === 'key' ? (
                <View style={{ paddingLeft: 54, paddingRight: 14, paddingBottom: 12, gap: 8 }}>
                  {providers.length > 1 ? (
                    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', padding: 2, borderRadius: 9, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
                      {providers.map((p) => (
                        <Pressable
                          key={p}
                          accessibilityRole="radio"
                          accessibilityState={{ selected: p === provider }}
                          onPress={() => setProvider(p)}
                          style={{ flex: 1, alignItems: 'center', paddingVertical: 6, borderRadius: 7, borderCurve: 'continuous', backgroundColor: p === provider ? colors.card : 'transparent' }}
                        >
                          <Text style={{ fontSize: 13, fontWeight: p === provider ? '600' : '400', color: colors.label }}>{PROVIDER_INFO[p].label}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                  <TextInput
                    value={apiKey}
                    onChangeText={setApiKey}
                    placeholder={PROVIDER_INFO[providers.length > 1 ? provider : providers[0] ?? 'openai'].placeholder}
                    placeholderTextColor={colors.tertiaryLabel}
                    accessibilityLabel={`${PROVIDER_INFO[providers.length > 1 ? provider : providers[0] ?? 'openai'].label} API key`}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="none"
                    autoComplete="off"
                    style={{
                      ...type.body, color: colors.label, paddingHorizontal: 12, paddingVertical: 10,
                      borderRadius: 10, borderCurve: 'continuous', backgroundColor: colors.groupedBackground,
                    }}
                  />
                </View>
              ) : null}
            </View>
          );
        })}
      </Group>

      <Field
        label="Name"
        value={shownName}
        onChangeText={(text) => {
          setNameEdited(true);
          setName(text);
        }}
        placeholder="e.g. Scout"
        maxLength={128}
        autoCorrect={false}
        note="How it appears in Spaces, and what people type to mention it."
      />

      <PersonalityFields title={title} onTitle={setTitle} instructions={instructions} onInstructions={setInstructions} />

      <Group
        label="Add it to"
        footer="Anyone in these spaces can mention it; you can narrow that per space from its page. You can add it to more later."
      >
        <Row first onPress={() => setWithDirect((v) => !v)}>
          <Glyph icon="sf:bubble.left" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>Direct message</Text>
          <Tick on={withDirect} />
        </Row>
        {spaces.map((s) => (
          <Row key={s.id} onPress={() => toggle(s.id)}>
            <Glyph icon="sf:number" />
            <Text numberOfLines={1} style={{ flex: 1, ...type.body, color: colors.label }}>{s.name}</Text>
            <Tick on={!skipped.has(s.id)} />
          </Row>
        ))}
      </Group>

      <PrimaryButton label={busy ? 'Creating' : 'Create agent'} busy={busy} disabled={!ready} onPress={() => void create()} />
    </ScrollView>
  );
}

/**
 * The last screen (desktop GettingReady, #1497): the agent on its way to
 * answering. It reads the agent's listing while the machine is set up, hands
 * it the key typed on the form once it is up, or starts the ChatGPT sign-in,
 * and ends on Ready. Leaving it early keeps the agent; a key not yet handed
 * over is dropped, and the agent's page says it needs one.
 */
function GettingReady({ created, pendingKey, onKeyApplied }: { created: Created; pendingKey: PendingKey | null; onKeyApplied: () => void }) {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const client = useOrgClient(params.org);
  const [listing, setListing] = useState<AgentListing | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const all = await client.listAgents().catch(() => null);
    const found = all?.find((l) => l.agent.id === created.agentId);
    if (found) setListing(found);
  }, [client, created.agentId]);

  const state = agentOnboarding.readiness(listing?.hosting, created.funding, pendingKey);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (state !== 'setting-up') return;
    const timer = setInterval(() => void load(), HOSTING_POLL_MS);
    return () => clearInterval(timer);
  }, [state, load]);

  // The key typed before the machine existed goes to it now, once.
  const applying = useRef(false);
  useEffect(() => {
    if (state !== 'adding-key' || !pendingKey || applying.current) return;
    applying.current = true;
    client
      .setHostingLlm(created.agentId, { provider: pendingKey.provider, apiKey: pendingKey.apiKey })
      .then(
        () => load(),
        (err: unknown) => setKeyError(friendlyError(err)),
      )
      // Applied or refused, the screen stops holding it.
      .finally(onKeyApplied);
  }, [state, pendingKey, client, created.agentId, load, onKeyApplied]);

  const name = created.name;
  const openPage = () => {
    router.dismissTo({ pathname: '/spaces/agents', params: { org: params.org, me: params.me } });
    router.push({ pathname: '/spaces/agent', params: { org: params.org, me: params.me, agent: created.agentId, title: name } });
  };
  const leave = () => router.dismiss(2);
  const done = () => {
    if (pendingKey && state === 'setting-up') {
      Alert.alert('Its key isn’t added yet', `${name} keeps setting up, but the key you typed is added only while this screen is open. Without it, ${name} answers nothing until you add one from the desktop app.`, [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: leave },
      ]);
      return;
    }
    leave();
  };

  const heading = keyError
    ? `${name} is up`
    : state === 'ready' ? `${name} is ready` : state === 'sign-in' ? `${name} is almost ready` : state === 'failed' ? `${name} could not be set up` : `${name} is getting ready`;
  const line = keyError
    ? `But its key was not saved: ${keyError}. Add it again from the desktop app.`
    : state === 'ready'
      ? created.funding === 'chatgpt' ? 'Signed in with ChatGPT. Your plan covers the model.' : created.funding === 'key' ? 'Running on your API key.' : created.billed ? 'Running on your Rowboat credits.' : 'Running on Rowboat’s trial credit.'
      : state === 'sign-in' ? 'One step left: sign in with ChatGPT.'
      : state === 'failed' ? `${listing?.hosting?.error ?? 'No reason was given'}. Delete it from Agents and create it again.`
      : 'A minute or two. You can leave; it keeps going.';
  const where = created.spaceNames.length === 0 ? '' : created.spaceNames.length <= 2 ? ` in ${created.spaceNames.map((n) => `#${n}`).join(' and ')}` : ` in ${created.spaceNames.length} spaces`;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.groupedBackground }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 20 }}>
      <Stack.Screen
        options={{
          title: name,
          gestureEnabled: false,
          headerBackVisible: false,
          headerRight: () => (
            <Pressable hitSlop={10} onPress={done} accessibilityRole="button">
              <Text style={{ ...type.bodyStrong, color: colors.label }}>Done</Text>
            </Pressable>
          ),
        }}
      />

      <View style={{ alignItems: 'center', gap: 10, paddingTop: 16, paddingHorizontal: 12 }}>
        <View style={{ width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.card }}>
          {state === 'ready' && !keyError ? (
            <Image source="sf:checkmark" style={{ width: 26, height: 26 }} tintColor={colors.success} />
          ) : state === 'failed' || keyError ? (
            <Image source="sf:exclamationmark.triangle" style={{ width: 26, height: 26 }} tintColor={colors.destructive} />
          ) : state === 'sign-in' ? (
            <Image source="sf:person.crop.circle.badge.checkmark" style={{ width: 28, height: 28 }} tintColor={colors.label} />
          ) : (
            <ActivityIndicator />
          )}
        </View>
        <Text style={{ ...type.title, color: colors.label, textAlign: 'center' }}>{heading}</Text>
        <Text selectable style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center' }}>{line}</Text>
      </View>

      {state === 'setting-up' || state === 'adding-key' ? (
        <Group footer={[pendingKey && state === 'setting-up' ? 'Keep this open: your key is added as soon as the machine is up.' : '', created.funding === 'chatgpt' ? 'The ChatGPT sign-in comes next, right here.' : ''].filter(Boolean).join(' ') || undefined}>
          <Row first>
            <ActivityIndicator style={{ width: 28 }} />
            <Text style={{ flex: 1, ...type.body, color: colors.label }}>{state === 'adding-key' ? 'Adding your key…' : 'Setting up its machine…'}</Text>
          </Row>
        </Group>
      ) : null}

      {state === 'sign-in' && !keyError ? <ChatGptSignIn agentId={created.agentId} name={name} onSignedIn={load} /> : null}

      {state === 'ready' && !keyError ? (
        <Group>
          <Row first>
            <Glyph icon="sf:at" />
            <Text style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}>
              {name} is{where || ' set up'}. Mention @{name} in a message, or send it a direct message.
            </Text>
          </Row>
        </Group>
      ) : null}

      {/* Done is the screen's one action (the header's); the agent's page is a row, as iOS Settings links one. */}
      <Group>
        <Row first onPress={openPage}>
          <Glyph icon="sf:cpu" />
          <Text style={{ flex: 1, ...type.body, color: colors.label }}>{`Open ${name}’s page`}</Text>
          <Chevron />
        </Row>
      </Group>
    </ScrollView>
  );
}

/**
 * Codex on the owner's ChatGPT plan (desktop agent-sign-in.tsx, #1497): Harbor
 * starts the device login on the agent's machine and answers its page and a
 * code. The code is copied and shown; the page opens in the in-app browser on
 * a tap, not by itself, so the code stays on screen to read (the desktop opens
 * it at once, beside the dialog). The screen checks every few seconds until
 * the login lands.
 */
function ChatGptSignIn({ agentId, name, onSignedIn }: { agentId: string; name: string; onSignedIn: () => Promise<void> }) {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string }>();
  const client = useOrgClient(params.org);
  const [device, setDevice] = useState<HostingDeviceSignIn | null>(null);
  const [starting, setStarting] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const start = useCallback(async () => {
    setStarting(true);
    setExpired(false);
    setError(null);
    try {
      const signIn = await client.startHostingSignIn(agentId);
      setDevice(signIn);
      void Clipboard.setStringAsync(signIn.code).then(() => setCopied(true));
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setStarting(false);
    }
  }, [client, agentId]);

  // Started as soon as this shows (the desktop's autoStart): the owner already chose ChatGPT.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  useEffect(() => {
    if (!device) return;
    let live = true;
    let busy = false;
    const timer = setInterval(() => {
      if (!live || busy) return;
      if (Date.parse(device.expiresAt) <= Date.now()) {
        setExpired(true);
        setDevice(null);
        return;
      }
      busy = true;
      client
        .checkHostingSignIn(agentId)
        .then(async ({ signedIn }) => {
          if (!signedIn || !live) return;
          setDevice(null);
          await onSignedIn();
        })
        // A failed check is retried on the next tick.
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    }, HOSTING_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [device, client, agentId, onSignedIn]);

  if (!device) {
    return (
      <Group footer={error ?? (expired ? 'That code expired before the sign-in finished. Get a new one to try again.' : undefined)}>
        <Row first onPress={starting ? undefined : () => void start()}>
          {starting ? <ActivityIndicator style={{ width: 28 }} /> : <Glyph icon="sf:person.crop.circle" tint={colors.accent} />}
          <Text style={{ flex: 1, ...type.body, color: colors.accent }}>{starting ? 'Starting the sign-in…' : expired || error ? 'Get a new code' : 'Sign in with ChatGPT'}</Text>
        </Row>
      </Group>
    );
  }

  return (
    <Group label="Sign in with ChatGPT" footer={`Rather use an API key? Add it from the desktop app. ${name} switches to your plan on its own once you finish.`}>
      <View style={{ alignItems: 'center', gap: 10, paddingVertical: 18, paddingHorizontal: 14 }}>
        <Text style={{ ...type.caption, color: colors.secondaryLabel }}>Enter this code on the ChatGPT page</Text>
        <Text selectable accessibilityLabel={`Sign-in code ${device.code.split('').join(' ')}`} style={{ fontFamily: MONO, fontSize: 28, fontWeight: '600', letterSpacing: 4, color: colors.label }}>
          {device.code}
        </Text>
        <Pressable
          hitSlop={8}
          onPress={() => void Clipboard.setStringAsync(device.code).then(() => setCopied(true))}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
        >
          <Image source={copied ? 'sf:checkmark' : 'sf:doc.on.doc'} style={{ width: 13, height: 13 }} tintColor={colors.secondaryLabel} />
          <Text style={{ ...type.caption, fontWeight: '600', color: colors.secondaryLabel }}>{copied ? 'Copied' : 'Copy code'}</Text>
        </Pressable>
      </View>
      <Row onPress={() => void WebBrowser.openBrowserAsync(device.url)}>
        <Glyph icon="sf:safari" tint={colors.accent} />
        <Text style={{ flex: 1, ...type.body, color: colors.accent }}>Open sign-in page</Text>
        <Image source="sf:arrow.up.right" style={{ width: 11, height: 11 }} tintColor={colors.tertiaryLabel} />
      </Row>
      <Row>
        <ActivityIndicator style={{ width: 28 }} />
        <Text style={{ flex: 1, ...type.caption, color: colors.secondaryLabel }}>Waiting for you to finish…</Text>
        <Pressable hitSlop={8} onPress={() => setDevice(null)}>
          <Text style={{ ...type.caption, color: colors.secondaryLabel }}>Cancel</Text>
        </Pressable>
      </Row>
    </Group>
  );
}
