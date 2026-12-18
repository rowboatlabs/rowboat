import type { Member, Space } from '@rowboat/spaces-protocol';

// The parts of directory.ts that only compute (2026-12-14), apart from it so
// they are tested in Node.

/** A DM's members from the org roster; null for a shared space, or when the roster lacks one of them, and the space has to be asked. */
export function directRoster(space: Pick<Space, 'kind' | 'participants'>, byId: ReadonlyMap<string, Member>): Member[] | null {
  if (space.kind !== 'direct' || !space.participants) return null;
  const members = space.participants.map((id) => byId.get(id));
  return members.every((m): m is Member => m !== undefined) ? members : null;
}

/**
 * The two-person DMs with a deleted account in them. The key carries when the
 * account was deleted: one that came back, talked, and was deleted again is a
 * new question.
 */
export function dmTalkKeys(spaces: readonly Pick<Space, 'id' | 'kind' | 'participants'>[], rosters: ReadonlyMap<string, readonly Member[]>): { key: string; spaceId: string; memberId: string }[] {
  return spaces.flatMap((s) => {
    if (s.kind !== 'direct' || s.participants?.length !== 2) return [];
    const left = (rosters.get(s.id) ?? []).find((m) => m.deactivatedAt);
    return left ? [{ key: `${s.id}:${left.deactivatedAt}`, spaceId: s.id, memberId: left.id }] : [];
  });
}
