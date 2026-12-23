import { SegmentedControl } from '@expo/ui/community/segmented-control';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActionSheetIOS, Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { isConnectionMember, type AgentListing, type Member, type Space } from '@rowboat/spaces-protocol';
import { agentsChart, type Pod } from '@x/spaces-client/dist/agents-chart.js';

import { Avatar } from '@/components/avatar';
import { ChartTag } from '@/components/chart-parts';
import { isAgentFace } from '@/lib/spaces/member-faces';
import { Chevron, Glyph, Group, Row } from '@/components/grouped';
import { Image } from '@/components/sf-image';
import { StatusBanner } from '@/components/status-banner';
import { HOSTING_POLL_MS, MOVING_HOSTING, agentLabel, hostingStatusShort, isActiveListing } from '@/lib/spaces/agents';
import {
  AGENTS_LAYOUT_KEY,
  agentMenuItems,
  alsoInLine,
  canOpenAgent,
  homeOf,
  podAgentLine,
  readLayout,
  reportsToLine,
  shownAgents,
  stackTree,
  type AgentsLayout,
} from '@/lib/spaces/agents-chart';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import { friendlyError } from '@/lib/spaces/errors';
import { markSpacesChanged, useOrg, useOrgClient } from '@/lib/spaces/invites';
import { isDeparted } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// Agents (2026-11-13, desktop agents-view.tsx): the agents you own, what each
// runs on and its one-line description, and New agent: a list of agents, each
// with the places it runs (new-agent.tsx, 2026-12-12 as the desktop's #1535).
// An agent on your own computer is run by the desktop app, so it stays there.
// Below, everyone else's (2026-11-13, Gagan: "I only see my agents"): Harbor
// lists only your own, so, as the desktop does, they come from the rosters of
// the spaces you share, each under its owner's name. Theirs open read-only.
//
// Chart | List (2026-12-22, #1779 and #1784, the desktop's #1775 and #1780):
// the page opens on the chart, a box per space with its agents and who
// reports to whom, and keeps the view picked last on this phone. The
// desktop's tree of boxes is too wide for a phone, so the same boxes are
// stacked, each indented under the box it reports to (lib/spaces/agents-chart.ts).
// Every agent has a menu, on a long press or its "…": Message, or Ask it in
// its space, or that only its owner can; Settings and Delete for its owner or
// an admin. One + holds New agent and New autonomous space.
export default function AgentsScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; me: string }>();
  const client = useOrgClient(params.org);
  const isAdmin = useOrg(params.org)?.role === 'admin';

  const [agents, setAgents] = useState<AgentListing[] | null>(null);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [rosters, setRosters] = useState<ReadonlyMap<string, Member[]>>(new Map());
  const [orgRoster, setOrgRoster] = useState<Member[]>([]);
  const [placesLoaded, setPlacesLoaded] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [layout, setLayoutState] = useState<AgentsLayout>(() => readLayout(peekValue(AGENTS_LAYOUT_KEY)));
  useEffect(() => {
    let cancelled = false;
    void loadValue<AgentsLayout>(AGENTS_LAYOUT_KEY).then((saved) => {
      if (!cancelled && saved) setLayoutState(readLayout(saved));
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const setLayout = (next: AgentsLayout) => {
    setLayoutState(next);
    saveValue(AGENTS_LAYOUT_KEY, next);
  };

  const load = useCallback(async () => {
    try {
      const listing = await client.listAgents();
      setAgents(listing.filter((l) => isActiveListing(l) && l.agent.ownerId === params.me).sort((a, b) => a.agent.displayName.localeCompare(b.agent.displayName)));
      setError(null);
    } catch (err) {
      setError(err);
      setAgents((prev) => prev ?? []);
    }
  }, [client, params.me]);

  // Best-effort: a roster that fails to load only leaves its agents out. The
  // spaces and their rosters are everyone else's agents on the list, and the chart's boxes.
  const loadPlaces = useCallback(async () => {
    try {
      const [all, roster] = await Promise.all([client.listSpaces(), client.listOrgMembers().catch((): Member[] => [])]);
      const shared = all.filter((s) => s.kind !== 'direct');
      const lists = await Promise.all(shared.map((s) => client.listMembers(s.id).catch((): Member[] => [])));
      setSpaces(shared);
      setRosters(new Map(shared.map((s, i) => [s.id, lists[i] ?? []])));
      setOrgRoster(roster);
    } catch {
      // Your own list says what went wrong; this one keeps what it had.
    } finally {
      setPlacesLoaded(true);
    }
  }, [client]);

  const others = useMemo(() => {
    const people = new Map<string, string>();
    for (const m of orgRoster) if (m.kind !== 'agent') people.set(m.id, m.displayName);
    const found = new Map<string, Member>();
    for (const roster of rosters.values()) {
      for (const m of roster) {
        if (m.kind !== 'agent') people.set(m.id, m.displayName);
        // A space connection's member is not an agent anyone runs or asks (2026-12-12, #1465).
        else if (m.ownerId !== params.me && !isDeparted(m) && !isConnectionMember(m)) found.set(m.id, m);
      }
    }
    return [...found.values()]
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .map((agent) => ({ agent, owner: agent.ownerId ? `${people.get(agent.ownerId) ?? 'Someone else'}’s` : 'Built in' }));
  }, [rosters, orgRoster, params.me]);

  const chart = useMemo(() => agentsChart(spaces, rosters, orgRoster), [spaces, rosters, orgRoster]);
  const guest = orgRoster.find((m) => m.id === params.me)?.guest === true;

  // Reloads on focus: back from creating, renaming or deleting one, the list says so.
  useFocusEffect(
    useCallback(() => {
      void load();
      void loadPlaces();
    }, [load, loadPlaces]),
  );

  // A new agent is deploying for a minute or three: keep its row fresh until it is ready.
  const moving = agents?.some((a) => a.hosting && MOVING_HOSTING.has(a.hosting.status)) ?? false;
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void load(), HOSTING_POLL_MS);
    return () => clearInterval(timer);
  }, [moving, load]);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([load(), loadPlaces()]);
    setRefreshing(false);
  };

  const link = { org: params.org, me: params.me };
  const openAgent = (agent: Member) => router.push({ pathname: '/spaces/agent', params: { ...link, agent: agent.id, title: agent.displayName } });
  const openSpace = (space: Pick<Space, 'id' | 'name'>) => router.push({ pathname: '/spaces/chat', params: { ...link, space: space.id, title: space.name } });
  const newAgent = () => router.push({ pathname: '/spaces/new-agent', params: link });
  const newSpace = () => router.push({ pathname: '/spaces/new-space', params: { ...link, kind: 'autonomous' } });

  const message = async (agent: Member) => {
    try {
      const { space } = await client.openDirect(agent.id);
      router.push({ pathname: '/spaces/chat', params: { ...link, space: space.id, title: agent.displayName, kind: 'direct' } });
    } catch (err) {
      Alert.alert("Couldn't open a conversation", friendlyError(err));
    }
  };

  // Harbor lets its owner or an admin delete it (policy canDeleteAgent); its page asks for the name typed, a menu for a plain yes.
  const remove = (agent: Member) => {
    Alert.alert(`Delete ${agent.displayName}?`, 'Revokes every key, removes it from all spaces and makes its DMs read-only. Its messages stay.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete agent',
        style: 'destructive',
        onPress: () => {
          client.deleteAgent(agent.id).then(
            () => {
              markSpacesChanged(params.org);
              void refresh();
            },
            (err: unknown) => Alert.alert("Couldn't delete the agent", friendlyError(err)),
          );
        },
      },
    ]);
  };

  const showMenu = (agent: Member) => {
    const home = homeOf(agent, spaces);
    const items = agentMenuItems(agent, params.me, home, canOpenAgent(agent, params.me, isAdmin));
    const run = (id: (typeof items)[number]['id']) => {
      if (id === 'message') void message(agent);
      else if (id === 'space' && home) openSpace(home);
      else if (id === 'settings') openAgent(agent);
      else if (id === 'delete') remove(agent);
    };
    if (items.length === 0) return;
    if (process.env.EXPO_OS === 'ios') {
      const destructive = items.findIndex((i) => i.id === 'delete');
      const disabled = items.flatMap((i, n) => (i.id === 'personal' ? [n] : []));
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: agent.displayName,
          options: [...items.map((i) => i.label), 'Cancel'],
          cancelButtonIndex: items.length,
          ...(destructive >= 0 ? { destructiveButtonIndex: destructive } : {}),
          ...(disabled.length ? { disabledButtonIndices: disabled } : {}),
        },
        (n) => {
          const item = items[n];
          if (item) run(item.id);
        },
      );
      return;
    }
    Alert.alert(agent.displayName, items.some((i) => i.id === 'personal') ? 'Only its owner can message it.' : undefined, [
      { text: 'Cancel', style: 'cancel' },
      ...items.filter((i) => i.id !== 'personal').map((i) => ({ text: i.label, style: i.id === 'delete' ? ('destructive' as const) : ('default' as const), onPress: () => run(i.id) })),
    ], { cancelable: true });
  };

  const plusMenu = () => {
    if (process.env.EXPO_OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: ['New agent', 'New autonomous space', 'Cancel'], cancelButtonIndex: 2 }, (n) => (n === 0 ? newAgent() : n === 1 ? newSpace() : undefined));
      return;
    }
    Alert.alert('New', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'New agent', onPress: newAgent }, { text: 'New autonomous space', onPress: newSpace }], { cancelable: true });
  };

  const loaded = agents !== null && placesLoaded;

  return (
    <>
      <Stack.Screen options={{ title: 'Agents' }} />
      {/* iOS gets a native header menu, as Tasks' filter is; Android draws its own + and an alert. */}
      {process.env.EXPO_OS === 'ios' ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Menu icon="plus" accessibilityLabel="New">
            <Stack.Toolbar.MenuAction icon="person.badge.plus" onPress={newAgent}>New agent</Stack.Toolbar.MenuAction>
            <Stack.Toolbar.MenuAction icon="sparkles" onPress={newSpace}>New autonomous space</Stack.Toolbar.MenuAction>
          </Stack.Toolbar.Menu>
        </Stack.Toolbar>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <Pressable hitSlop={10} accessibilityLabel="New" onPress={plusMenu}>
                <Image source="sf:plus" style={{ width: 20, height: 20 }} tintColor={colors.label} />
              </Pressable>
            ),
          }}
        />
      )}
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
      >
        <SegmentedControl
          values={['Chart', 'List']}
          selectedIndex={layout === 'chart' ? 0 : 1}
          onChange={(e) => setLayout(e.nativeEvent.selectedSegmentIndex === 1 ? 'list' : 'chart')}
        />
        <StatusBanner error={error} />

        {layout === 'chart' ? (
          !loaded ? (
            <SkeletonRows count={5} leading="avatar" subtitle />
          ) : chart.trees.length === 0 && chart.alone.length === 0 && chart.elsewhere.length === 0 ? (
            <Text style={{ ...type.body, textAlign: 'center', color: colors.tertiaryLabel, paddingTop: 8 }}>No agents yet. Add one with the +, and it shows here with the spaces it works in.</Text>
          ) : (
            <>
              <View style={{ gap: 6 }}>
                <Text style={{ ...type.section, color: colors.secondaryLabel, paddingHorizontal: 16 }}>Reporting lines</Text>
                <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16 }}>
                  {chart.trees.length > 0
                    ? 'A box under another is a space that reports to it. Its agent posts updates there and asks the agent named on its box.'
                    : 'No space reports to another yet. An admin sets “Reports to” in a space’s settings, and its agent then reports to the agent of the space it names.'}
                </Text>
              </View>
              {chart.trees.map((tree) => (
                <View key={tree.space.id} style={{ gap: 10 }}>
                  {stackTree(tree).map(({ pod, depth }) => (
                    <View key={pod.space.id} style={{ flexDirection: 'row', marginLeft: Math.max(0, depth - 1) * 14 }}>
                      {/* The rule beside an indented box is its line up to the box it reports to. */}
                      {depth > 0 ? <View style={{ width: 2, marginRight: 12, borderRadius: 1, backgroundColor: colors.separator }} /> : null}
                      <View style={{ flex: 1 }}>
                        <PodBox pod={pod} onOpenSpace={openSpace} onOpenAgent={openAgent} onMenu={showMenu} {...(guest ? {} : { onAdd: (s: Space) => router.push({ pathname: '/spaces/add-people', params: { ...link, space: s.id, title: s.name } }) })} />
                      </View>
                    </View>
                  ))}
                </View>
              ))}

              {chart.alone.length > 0 ? (
                <View style={{ gap: 10 }}>
                  <Text style={{ ...type.section, color: colors.secondaryLabel, paddingHorizontal: 16 }}>Spaces on their own · {chart.alone.length}</Text>
                  {chart.alone.map((pod) => (
                    <PodBox key={pod.space.id} pod={pod} onOpenSpace={openSpace} onOpenAgent={openAgent} onMenu={showMenu} {...(guest ? {} : { onAdd: (s: Space) => router.push({ pathname: '/spaces/add-people', params: { ...link, space: s.id, title: s.name } }) })} />
                  ))}
                </View>
              ) : null}

              {chart.elsewhere.length > 0 ? (
                <Group label={`Not in a space you’re in · ${chart.elsewhere.length}`} footer="These agents are in no space you are in, so where they work and report isn’t yours to see.">
                  {chart.elsewhere.map((agent, i) => (
                    <View key={agent.id}>
                      {i === 0 ? null : <View style={{ height: 0.5, marginLeft: 54, backgroundColor: colors.separator }} />}
                      <AgentRow member={agent} onOpen={openAgent} onMenu={showMenu}>
                        <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{agentLabel(agent)}</Text>
                      </AgentRow>
                    </View>
                  ))}
                </Group>
              ) : null}
            </>
          )
        ) : (
          <>
            {agents === null ? <SkeletonRows count={4} leading="avatar" subtitle /> : null}
            {agents !== null && agents.length > 0 ? (
              <Group label={`Your agents · ${agents.length}`}>
                {agents.map(({ agent, hosting }, i) => {
                  const status = hosting ? hostingStatusShort(hosting) : null;
                  return (
                    <Row key={agent.id} first={i === 0} onPress={() => openAgent(agent)} onLongPress={() => showMenu(agent)}>
                      <Avatar id={agent.id} name={agent.displayName} size={28} url={agent.avatarUrl} agent={isAgentFace(agent)} />
                      <View style={{ flex: 1, paddingVertical: 8 }}>
                        <Text numberOfLines={1} style={{ ...type.body, color: colors.label }}>{agent.displayName}</Text>
                        <Text numberOfLines={1} style={{ ...type.caption, color: hosting?.status === 'failed' ? colors.destructive : colors.secondaryLabel }}>
                          {status ?? agentLabel(agent)}
                          {agent.title ? ` · ${agent.title}` : ''}
                        </Text>
                      </View>
                      <Chevron />
                    </Row>
                  );
                })}
              </Group>
            ) : null}
            {agents !== null && agents.length === 0 && !error ? (
              <Text style={{ ...type.body, textAlign: 'center', color: colors.tertiaryLabel, paddingTop: 8 }}>You have no agents yet.</Text>
            ) : null}

            {agents !== null ? (
              <Group footer="Pick an agent, like Hermes, Claude Code or Codex, then where it runs: Rowboat cloud, or a place you already use. To run one on your computer, use the desktop app.">
                <Row first onPress={newAgent}>
                  <Glyph icon="sf:plus" />
                  <Text style={{ flex: 1, ...type.body, color: colors.label }}>New agent</Text>
                  <Chevron />
                </Row>
              </Group>
            ) : null}

            {others.length > 0 ? (
              <Group label={`Everyone else’s · ${others.length}`} footer="In spaces you share. Only an agent’s owner can message it or change it.">
                {others.map(({ agent, owner }, i) => (
                  <Row key={agent.id} first={i === 0} onPress={() => openAgent(agent)} onLongPress={() => showMenu(agent)}>
                    <Avatar id={agent.id} name={agent.displayName} size={28} url={agent.avatarUrl} agent={isAgentFace(agent)} />
                    <View style={{ flex: 1, paddingVertical: 8 }}>
                      <Text numberOfLines={1} style={{ ...type.body, color: colors.label }}>{agent.displayName}</Text>
                      <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>
                        {owner} · {agentLabel(agent)}
                        {agent.title ? ` · ${agent.title}` : ''}
                      </Text>
                    </View>
                    <Chevron />
                  </Row>
                ))}
              </Group>
            ) : null}
          </>
        )}
      </ScrollView>
    </>
  );
}

/** The "…" on a chart row: the same menu as a long press, for whoever doesn't know to hold. */
function MenuButton({ agent, onMenu }: { agent: Member; onMenu: (agent: Member) => void }) {
  const colors = useColors();
  return (
    <Pressable hitSlop={10} accessibilityLabel={`More for ${agent.displayName}`} onPress={() => onMenu(agent)} style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.5 : 1 })}>
      <Image source="sf:ellipsis" style={{ width: 18, height: 18 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
    </Pressable>
  );
}

/**
 * An agent's row on the chart: a tap opens it, a long press or its "…" opens its menu. The "…" sits
 * beside the row, not in it, so VoiceOver reaches it as a button of its own.
 */
function AgentRow({ member, tag, onOpen, onMenu, children }: { member: Member; tag?: string; onOpen: (agent: Member) => void; onMenu: (agent: Member) => void; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 14 }}>
      <Pressable
        accessibilityRole="button"
        onPress={() => onOpen(member)}
        onLongPress={() => onMenu(member)}
        style={({ pressed }) => ({ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 14, paddingRight: 8, paddingVertical: 8, opacity: pressed ? 0.6 : 1 })}
      >
        <Avatar id={member.id} name={member.displayName} size={28} url={member.avatarUrl} agent={isAgentFace(member)} />
        <View style={{ flex: 1, gap: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, ...type.body, color: colors.label }}>{member.displayName}</Text>
            {tag ? <ChartTag>{tag}</ChartTag> : null}
          </View>
          {children}
        </View>
      </Pressable>
      <MenuButton agent={member} onMenu={onMenu} />
    </View>
  );
}

/** One space's box: its name (which opens it), where its reports go, its agents, and Add an agent. */
function PodBox({ pod, onOpenSpace, onOpenAgent, onMenu, onAdd }: {
  pod: Pod;
  onOpenSpace: (space: Space) => void;
  onOpenAgent: (agent: Member) => void;
  onMenu: (agent: Member) => void;
  /** Put an agent into this space: anyone but a guest. */
  onAdd?: (space: Space) => void;
}) {
  const colors = useColors();
  const { space } = pod;
  const [open, setOpen] = useState(false);
  const shown = shownAgents(pod, open);
  const hidden = pod.agents.length - shown.length;
  const up = reportsToLine(pod.reportsTo);
  const line = { height: 0.5, marginLeft: 54, backgroundColor: colors.separator } as const;
  return (
    <View style={{ borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.card }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Open ${space.name}`}
        onPress={() => onOpenSpace(space)}
        style={({ pressed }) => ({ paddingHorizontal: 14, paddingTop: 12, paddingBottom: 8, gap: 2, backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Image source={space.visibility === 'open' ? 'sf:number' : 'sf:lock'} style={{ width: 13, height: 13 }} contentFit="contain" tintColor={colors.secondaryLabel} />
          <Text numberOfLines={1} style={{ flex: 1, ...type.bodyStrong, color: colors.label }}>{space.name}</Text>
          <Image source="sf:chevron.right" style={{ width: 7, height: 12 }} tintColor={colors.tertiaryLabel} />
        </View>
        {up ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Image source="sf:arrow.up" style={{ width: 11, height: 11 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
            <Text numberOfLines={1} style={{ flex: 1, ...type.caption, color: colors.secondaryLabel }}>{up}</Text>
          </View>
        ) : null}
      </Pressable>
      {shown.map((a) => {
        const also = alsoInLine(a.alsoIn);
        return (
          <View key={a.member.id}>
            <View style={line} />
            <AgentRow member={a.member} onOpen={onOpenAgent} onMenu={onMenu} tag={a.role ? (a.role === 'own' ? 'Space agent' : 'DRI') : undefined}>
              <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel }}>{podAgentLine(a, space, agentLabel(a.member))}</Text>
              {a.hears.length > 0 ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.label }}>Hears {a.hears.join(', ')}</Text> : null}
              {also ? <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>{also}</Text> : null}
            </AgentRow>
          </View>
        );
      })}
      {hidden > 0 || open ? (
        <>
          <View style={line} />
          <Pressable accessibilityRole="button" onPress={() => setOpen(!open)} style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 11, opacity: pressed ? 0.5 : 1 })}>
            <Text style={{ ...type.body, color: colors.secondaryLabel, paddingLeft: 40 }}>{open ? 'Show fewer' : `Show all ${pod.agents.length}`}</Text>
          </Pressable>
        </>
      ) : null}
      {onAdd ? (
        <>
          <View style={line} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Add an agent to ${space.name}`}
            onPress={() => onAdd(space)}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: pressed ? colors.secondaryBackground : 'transparent' })}
          >
            <Glyph icon="sf:plus" />
            <Text style={{ ...type.body, color: colors.secondaryLabel }}>Add an agent</Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}
