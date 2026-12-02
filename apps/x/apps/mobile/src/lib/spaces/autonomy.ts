import { isConnectionMember, isSpaceAgent, type ChartMember, type ChartSpace, type Member, type Space } from '@rowboat/spaces-protocol';

// Autonomous spaces on the phone (2026-12-02, "autonomous spaces"; harbor
// spec §5 Autonomous spaces): a space run by its DRI, a team agent, with a
// charter in CHARTER.md. It replaced the org chart of pods and positions. What
// the chart screen, New space and a space's Members screen draw from a space
// or the chart is worked out here; Harbor still decides, and its refusal is
// shown as it comes back.
//
// No React Native import in this file: its tests run in Node.

/**
 * Who may be a DRI, as Harbor's `canBeDri`: a team agent of the org. A person
 * is not (the space runs without anyone stepping in), a personal agent answers
 * only its owner, and a connection only posts its app's updates.
 */
export function canBeDri(member: Pick<Member, 'kind' | 'personal' | 'agentKind' | 'deactivatedAt' | 'removedAt'>): boolean {
  return member.kind === 'agent' && member.personal !== true && !isConnectionMember(member) && !member.deactivatedAt && !member.removedAt;
}

/**
 * The agents New space and the Members screen offer as DRI, by name. Of the
 * space agents only the space's own: each works only in its space (harbor
 * spec §8 The space agent, 2026-12-02), and a space being made has none.
 */
export function driChoices<M extends Pick<Member, 'id' | 'displayName' | 'kind' | 'personal' | 'agentKind' | 'agentConnection' | 'deactivatedAt' | 'removedAt'>>(members: Iterable<M>, space?: { agentId?: string }): M[] {
  return [...members].filter((m) => canBeDri(m) && (!isSpaceAgent(m) || m.id === space?.agentId)).sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** How a space's settings say what runs it: "Autonomous · DRI: Ada", "Autonomous · no DRI", or "Regular". */
export function autonomyLine(space: Pick<Space, 'autonomous' | 'dri'>, nameOf: (memberId: string) => string): string {
  if (!space.autonomous) return 'Regular';
  return space.dri ? `Autonomous · DRI: ${nameOf(space.dri)}` : 'Autonomous · no DRI';
}

/** What a member has in hand in a space on the chart: the task they are on, or that they are idle. */
export function inHand(member: Pick<ChartMember, 'liveTasks' | 'current'>): { text: string; status?: NonNullable<ChartMember['current']>['status'] } {
  if (!member.current) return { text: 'Idle' };
  const more = member.liveTasks - 1;
  return { text: more > 0 ? `${member.current.title} · +${more} more` : member.current.title, status: member.current.status };
}

/** A space's line under its name on the chart: its live tasks and whether it has a charter. */
export function chartSpaceLine(space: Pick<ChartSpace, 'liveTasks' | 'charter'>): string {
  const tasks = space.liveTasks === 0 ? 'No live tasks' : space.liveTasks === 1 ? '1 live task' : `${space.liveTasks} live tasks`;
  return `${tasks} · ${space.charter ? 'Charter' : 'No charter yet'}`;
}

/** Every member the chart names, so the roster can be read again for one it does not know yet. */
export function chartMemberIds(spaces: readonly Pick<ChartSpace, 'dri' | 'members'>[]): string[] {
  return spaces.flatMap((s) => [...(s.dri ? [s.dri.memberId] : []), ...s.members.map((m) => m.memberId)]);
}
