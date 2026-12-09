import { isConnectionMember, isSpaceAgent, type Member, type Space } from '@rowboat/spaces-protocol';

// Autonomous spaces on the phone (2026-12-02, "autonomous spaces"; harbor
// spec §5 Autonomous spaces): a space run by its DRI, a team agent, with a
// charter in CHARTER.md. It sits beside the org chart (2026-12-02, Arjun:
// "the concept of autonomous channels can coexist"): a named team's channel is a
// space, autonomous by default, and what the chart says of it is in chart.ts.
// What New space and a space's Members screen draw from a space is worked out
// here; Harbor still decides, and its refusal is shown as it comes back.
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
