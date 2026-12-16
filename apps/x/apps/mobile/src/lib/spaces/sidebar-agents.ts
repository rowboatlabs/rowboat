import { isConnectionMember, type Member, type Space, type UnreadSnapshot } from '@rowboat/spaces-protocol';

export interface SidebarAgent {
  member: Member;
  /** Your DM with it, when there is one. */
  dm?: Space;
  unread: number;
}

/**
 * The sidebar's "Your agents" (2026-12-16, Gagan): the agents you can message
 * in the org on screen, one tap from their DM. Home's rule (2026-11-13): the
 * phone has no per-DM activity time, so the ones with unread first, then the
 * ones you have a DM with, then by name. Someone else's personal agent, a
 * departed one and a space connection's member are left out: Harbor refuses a
 * DM with them.
 */
export function sidebarAgents(
  rosters: ReadonlyMap<string, readonly Member[]>,
  spaces: readonly Space[] | null,
  snapshot: UnreadSnapshot | null,
  me: string,
  limit = 5,
): SidebarAgent[] {
  const agents = new Map<string, Member>();
  for (const list of rosters.values())
    for (const m of list)
      if (m.kind === 'agent' && !agents.has(m.id) && !m.deactivatedAt && !m.removedAt && !isConnectionMember(m) && !(m.personal === true && m.ownerId !== me))
        agents.set(m.id, m);
  const dms = new Map<string, Space>();
  for (const s of spaces ?? []) {
    const people = s.participants ?? [];
    if (s.kind !== 'direct' || people.length !== 2 || !people.includes(me)) continue;
    const other = people.find((p) => p !== me);
    if (other && !dms.has(other)) dms.set(other, s);
  }
  const unreadIn = new Map((snapshot?.spaces ?? []).map((u) => [u.spaceId, u.unreadRoots + u.threads.reduce((n, t) => n + t.unreadReplies, 0)]));
  const rank = (a: SidebarAgent) => (a.unread > 0 ? 0 : a.dm ? 1 : 2);
  return [...agents.values()]
    .map((member): SidebarAgent => {
      const dm = dms.get(member.id);
      return { member, dm, unread: dm ? (unreadIn.get(dm.id) ?? 0) : 0 };
    })
    .sort((a, b) => rank(a) - rank(b) || a.member.displayName.localeCompare(b.member.displayName))
    .slice(0, limit);
}
