import { BUILT_IN_CONNECTION, isSpaceAgent, type Member, type Space } from '@rowboat/spaces-protocol';
import { agentReach, type Pod, type PodAgent } from '@x/spaces-client/dist/agents-chart.js';

// The phone's Agents page, Chart and menus (2026-12-22, #1779 and #1784: the
// desktop's #1775 and #1780). Which box goes where is the desktop's model,
// shared in @x/spaces-client (agents-chart.ts); what is here is only how the
// phone lays it out and what a row's menu holds.
//
// The desktop draws the reporting lines as a wide tree of boxes. A phone is
// one box wide, so the same tree is a stacked list: each box in the order of
// a walk down the tree, indented by its depth, the box above it the one it
// reports to.

/** Where the Agents page opens (2026-12-19, Arjun: "make the chart view the default view"); the last one picked is kept, per device. */
export type AgentsLayout = 'chart' | 'list';
export const AGENTS_LAYOUT_KEY = 'agents.layout';
export const readLayout = (saved: unknown): AgentsLayout => (saved === 'list' ? 'list' : 'chart');

/** One box in the stacked chart: the space, and how deep in its line of reports it sits. */
export interface StackedPod {
  pod: Pod;
  depth: number;
}

/** The deepest a box is indented: past it the boxes would be too narrow to read, and the "Reports to" line on each still says which is above. */
export const MAX_INDENT = 3;

/** A line of reports, top down: each box followed by the boxes that report to it. */
export function stackTree(root: Pod): StackedPod[] {
  const out: StackedPod[] = [];
  const walk = (pod: Pod, depth: number) => {
    out.push({ pod, depth: Math.min(depth, MAX_INDENT) });
    for (const child of pod.children) walk(child, depth + 1);
  };
  walk(root, 0);
  return out;
}

/** How many agents a box shows until it is opened; one more than this is shown rather than hidden behind a button (desktop agents-chart.tsx). */
export const BOX_ROWS = 6;

/** The rows a box shows: the agents that run the space sort first in the model, so they are always among them. */
export function shownAgents(pod: Pod, open: boolean): PodAgent[] {
  return open || pod.agents.length <= BOX_ROWS + 1 ? pod.agents : pod.agents.slice(0, BOX_ROWS);
}

/** The line under an agent's name in a box: where it is from, or what it does here. `kind` names what it runs on. */
export function podAgentLine(agent: PodAgent, space: Pick<Space, 'autonomous' | 'dri' | 'agentId'>, kind: string): string {
  const { member, role, from } = agent;
  // One agent runs a space: its DRI when it is autonomous and has one, else its own agent (harbor spec §5 Autonomous spaces).
  const runs = member.id === (space.autonomous && space.dri ? space.dri : space.agentId);
  return [
    from !== undefined ? `From ${from?.name ?? 'another space'}`
      : role === 'own' ? (runs ? 'Runs this space' : 'This space’s own agent')
        : runs ? `Runs this space · ${kind}` : kind,
    ...(member.personal ? ['personal'] : []),
  ].join(' · ');
}

/** "Also in agara, local-app +2": the other boxes the same agent is a row in. */
export function alsoInLine(alsoIn: readonly string[]): string | null {
  if (alsoIn.length === 0) return null;
  return `Also in ${alsoIn.slice(0, 2).join(', ')}${alsoIn.length > 2 ? ` +${alsoIn.length - 2}` : ''}`;
}

/** What a box says about where its reports go. */
export function reportsToLine(reportsTo: Pod['reportsTo']): string | null {
  if (!reportsTo) return null;
  if (reportsTo.hidden) return 'Reports to a space you’re not in';
  return reportsTo.to ? `Reports to ${reportsTo.to.displayName}` : 'Reports up; no agent hears it there';
}

/** Its owner opens an agent's settings, or an admin (to revoke its keys or delete it): the desktop List's rule. A space's own agent has settings too; Ro has none. */
export function canOpenAgent(agent: Pick<Member, 'ownerId' | 'kind' | 'agentKind' | 'agentConnection'>, selfId: string | undefined, isAdmin: boolean): boolean {
  return (agent.ownerId === selfId || isAdmin) && (agent.agentConnection !== BUILT_IN_CONNECTION || isSpaceAgent(agent));
}

export type AgentMenuItem =
  | { id: 'message'; label: string }
  | { id: 'space'; label: string; spaceId: string }
  | { id: 'personal'; label: string; disabled: true }
  | { id: 'settings'; label: string }
  | { id: 'delete'; label: string; destructive: true };

/**
 * What an agent's menu holds, on a row of the chart and of the list (desktop
 * agent-menu.tsx, 2026-12-19, Arjun: "there is no way for me to DM an agent
 * from there"). Messaging follows Harbor's rules, so it never offers a DM
 * Harbor would refuse: a space's own agent is asked in its space, and someone
 * else's personal agent answers only its owner.
 */
export function agentMenuItems(agent: Member, selfId: string | undefined, home: Space | null | undefined, canOpen: boolean): AgentMenuItem[] {
  const reach = agentReach(agent, selfId, home);
  const items: AgentMenuItem[] = [];
  if (reach === 'message') items.push({ id: 'message', label: 'Message' });
  if (reach === 'space' && home) items.push({ id: 'space', label: `Ask it in #${home.name}`, spaceId: home.id });
  if (reach === 'personal') items.push({ id: 'personal', label: 'Only its owner can message it', disabled: true });
  if (canOpen) items.push({ id: 'settings', label: 'Settings' });
  // A space's own agent is turned off in its space's settings, never deleted here.
  if (canOpen && !isSpaceAgent(agent)) items.push({ id: 'delete', label: 'Delete agent', destructive: true });
  return items;
}

/** For a space's own agent, its space when this member is in it; undefined for any other agent. */
export function homeOf(agent: Member, spaces: readonly Space[]): Space | null | undefined {
  return isSpaceAgent(agent) ? (spaces.find((s) => s.agentId === agent.id) ?? null) : undefined;
}
