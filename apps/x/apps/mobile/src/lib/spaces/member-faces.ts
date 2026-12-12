import { useSyncExternalStore } from 'react';
import { isConnectionMember, type Member } from '@rowboat/spaces-protocol';

// What an avatar needs to know about a member it has only the id of (2026-12-12, desktop #1609: an agent is
// its orb everywhere a member shows). Several surfaces name members by id alone: the activity tab, a thread
// row's faces, a push banner. Every roster the phone reads passes through here, as the desktop's avatar looks
// the id up in its roster, so those surfaces know an agent from a person without a roster call of their own.
// Member ids are unique across orgs, so one map holds every org's.

export type MemberFace = { agent: boolean; avatarUrl?: string };

const faces = new Map<string, MemberFace>();
const listeners = new Set<() => void>();

/**
 * An agent, drawn as one; a connection's member is an app, not an agent, and keeps its face (harbor spec §8
 * Space connections). Undefined for a member not in hand, so the avatar asks the rosters instead.
 */
export function isAgentFace(member: Pick<Member, 'kind' | 'agentKind'> | undefined): boolean | undefined {
  return member ? member.kind === 'agent' && !isConnectionMember(member) : undefined;
}

/** Remembers how these members look; tells the avatars only when something changed. */
export function rememberFaces(members: readonly Pick<Member, 'id' | 'kind' | 'agentKind' | 'avatarUrl'>[]): void {
  let changed = false;
  for (const m of members) {
    const agent = isAgentFace(m) === true;
    const known = faces.get(m.id);
    if (known && known.agent === agent && known.avatarUrl === m.avatarUrl) continue;
    faces.set(m.id, { agent, avatarUrl: m.avatarUrl });
    changed = true;
  }
  if (changed) for (const l of listeners) l();
}

/** How the member with this id looks, once any roster has named them. */
export function faceOf(id: string): MemberFace | undefined {
  return faces.get(id);
}

/** Calls `listener` whenever a face changes. */
export function subscribeFaces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** {@link faceOf}, kept current. */
export function useMemberFace(id: string): MemberFace | undefined {
  return useSyncExternalStore(subscribeFaces, () => faces.get(id));
}

/** Forgets everyone (sign-out). */
export function forgetFaces(): void {
  faces.clear();
  for (const l of listeners) l();
}
