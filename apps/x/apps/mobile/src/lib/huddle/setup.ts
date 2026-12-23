import type { Member, Message } from '@rowboat/spaces-protocol';
import type { HuddleTeamMember } from '@x/shared/dist/huddle.js';
import { MANAGER_NAME, buildGroupBriefing, buildManagerBriefing, cleanKeyterms, huddleGroupName, huddleGroupTeam, huddleKeyterms, huddleSpaceApps, huddleTeam, huddleWindowAgents, type AgentKinds } from '@x/spaces-client/dist/huddle-briefing.js';
import { isBotKind, kindLabel } from '@/lib/spaces/agents';
import type { SpacesClient } from '@/lib/spaces/client';
import { isDeparted, memberLabel } from '@/lib/spaces/profiles';

// Who a huddle on the phone can be with, and what each is told when the call
// starts (2026-12-12): the desktop's openHuddle in spaces-view.tsx, from the
// same shared briefing (spaces-client's huddle-briefing.ts).

const kinds: AgentKinds = { label: kindLabel, isBot: isBotKind };

export type HuddlePick = {
  id: string;
  name: string;
  briefing: string;
  /** Someone else's channel agent: whose it is. */
  owner?: string;
  /** The manager: the agents it asks and hands work to. */
  team?: HuddleTeamMember[];
};

/** `self`: the person, for their own tile in a group (2026-12-22, #1798). */
export type HuddleSetup = { mine: HuddlePick[]; shared: HuddlePick[]; keyterms: string[]; self?: HuddleSelf };
export type HuddleSelf = { id: string; name: string; avatarUrl?: string };

// The Space's apps go in each briefing (2026-12-03); a slow read leaves them out, as on the desktop.
const APPS_WAIT_MS = 1500;
const ROOTS = 200;
/** The desktop's id for the manager in the picker (huddle-window.tsx). */
export const MANAGER_ID = 'huddle-manager';
/**
 * A group huddle's id (2026-12-22, #1798, the desktop's GROUP_ID since #1724): the call's, for its
 * colours and the recap; each agent keeps its own.
 */
export const GROUP_ID = 'huddle-group';

export async function loadHuddleSetup(client: SpacesClient, input: { spaceId: string; spaceName: string; selfMemberId: string }): Promise<HuddleSetup> {
  const [members, stream, listed] = await Promise.all([
    client.listMembers(input.spaceId),
    client.listStream(input.spaceId, { limit: ROOTS }).catch(() => ({ messages: [] as Message[] })),
    Promise.race([
      client.listSpaceConnections(input.spaceId).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), APPS_WAIT_MS)),
    ]),
  ]);
  return huddleSetup({ members, roots: stream.messages, spaceApps: huddleSpaceApps(listed?.connections), ...input });
}

export function huddleSetup(input: { members: Member[]; roots: Message[]; spaceApps: ReturnType<typeof huddleSpaceApps>; spaceName: string; selfMemberId: string }): HuddleSetup {
  const { members, roots, spaceApps, spaceName, selfMemberId } = input;
  const agents = huddleWindowAgents({ kinds, members, selfMemberId, roots, label: memberLabel, departed: isDeparted, spaceApps, spaceName });
  const team = huddleTeam({ kinds, members, selfMemberId, label: memberLabel, departed: isDeparted });
  // The manager: offered when there is a team of cloud agents to manage (2026-12-10).
  const manager: HuddlePick[] = team.length > 0 ? [{ id: MANAGER_ID, name: MANAGER_NAME, team, briefing: buildManagerBriefing({ team, roots, spaceApps, spaceName }) }] : [];
  const me = members.find((m) => m.id === selfMemberId);
  return {
    ...(me ? { self: { id: me.id, name: memberLabel(me), ...(me.avatarUrl ? { avatarUrl: me.avatarUrl } : {}) } } : {}),
    mine: [...manager, ...agents.filter((a) => !a.owner)],
    shared: agents.filter((a) => a.owner),
    keyterms: cleanKeyterms(huddleKeyterms({ agents: [...agents, ...team, { name: MANAGER_NAME }], members, roots, spaceName, departed: isDeparted })),
  };
}

// A group huddle (2026-12-22, #1798; docs/huddles.md "A group"), the desktop's start screen since #1724:
// two to five agents on one call, the person's own and channel agents others own. The manager has its
// own team, so it isn't one of a group's agents.

/** The agents a group can be made of. */
export function groupChoices(setup: Pick<HuddleSetup, 'mine' | 'shared'>): HuddlePick[] {
  return [...setup.mine, ...setup.shared].filter((a) => a.id !== MANAGER_ID);
}

/** Tapping an agent: in, or out; in the order picked, and no more than a room holds. */
export function toggleGroupMember(members: readonly string[], id: string, max: number): string[] {
  return members.includes(id) ? members.filter((m) => m !== id) : members.length < max ? [...members, id] : [...members];
}

/** The call a group makes: the group as one agent with everyone's briefing, and the agents as its team. Null under two. */
export function groupCall(picked: readonly HuddlePick[], spaceName: string): { agent: { id: string; name: string; briefing: string }; team: HuddleTeamMember[] } | null {
  const agents = picked.filter((a) => a.id !== MANAGER_ID);
  if (agents.length < 2) return null;
  return { agent: { id: GROUP_ID, name: huddleGroupName(agents), briefing: buildGroupBriefing(spaceName, agents) }, team: huddleGroupTeam(agents) };
}
