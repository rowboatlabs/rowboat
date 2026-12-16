import type { Space, UnreadSnapshot } from '@rowboat/spaces-protocol';

export interface JumpItem {
  space: Space;
  direct: boolean;
  unread: number;
  forYou: number;
}

/**
 * What the sidebar offers under the org on screen (2026-12-16): where
 * something waits for you, then the rest of your spaces. What is for you comes
 * first (mentions, every message in a DM), then the most unread; DMs show only
 * while they have news (the phone has no per-DM activity time to rank the
 * quiet ones by). Spaces you're caught up on keep the server's order.
 */
export function jumpList(spaces: readonly Space[] | null, snapshot: UnreadSnapshot | null, limit = 12): JumpItem[] {
  const counts = new Map(
    (snapshot?.spaces ?? []).map((u) => [
      u.spaceId,
      {
        unread: u.unreadRoots + u.threads.reduce((n, t) => n + t.unreadReplies, 0),
        mentions: u.unreadMentions + u.threads.reduce((n, t) => n + t.unreadMentions, 0),
      },
    ]),
  );
  const items = (spaces ?? []).map((space): JumpItem => {
    const direct = space.kind === 'direct';
    const c = counts.get(space.id);
    const unread = c?.unread ?? 0;
    return { space, direct, unread, forYou: direct ? unread : (c?.mentions ?? 0) };
  });
  const waiting = items.filter((i) => i.unread > 0).sort((a, b) => b.forYou - a.forYou || b.unread - a.unread);
  const quiet = items.filter((i) => i.unread === 0 && !i.direct);
  return [...waiting, ...quiet].slice(0, limit);
}
