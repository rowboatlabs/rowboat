import type { Member, Message } from '@rowboat/spaces-protocol';
import type { HuddleTeamMember } from '@x/shared/dist/huddle.js';
import { MANAGER_NAME, buildManagerBriefing, cleanKeyterms, huddleKeyterms, huddleSpaceApps, huddleTeam, huddleWindowAgents, type AgentKinds } from '@x/spaces-client/dist/huddle-briefing.js';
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

export type HuddleSetup = { mine: HuddlePick[]; shared: HuddlePick[]; keyterms: string[] };

// The Space's apps go in each briefing (2026-12-03); a slow read leaves them out, as on the desktop.
const APPS_WAIT_MS = 1500;
const ROOTS = 200;
/** The desktop's id for the manager in the picker (huddle-window.tsx). */
export const MANAGER_ID = 'huddle-manager';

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
  return {
    mine: [...manager, ...agents.filter((a) => !a.owner)],
    shared: agents.filter((a) => a.owner),
    keyterms: cleanKeyterms(huddleKeyterms({ agents: [...agents, ...team, { name: MANAGER_NAME }], members, roots, spaceName, departed: isDeparted })),
  };
}
