import type { UnreadSnapshot } from '@rowboat/spaces-protocol';

/**
 * An org's unread, as the sidebar's org switcher shows it (2026-12-16): the
 * same dot-and-count rule as Home's rows (desktop unread-badge.tsx), summed
 * over the org. For you = mentions, and every message in a DM; `directIds`
 * names the DMs when the org's spaces are known.
 */
export function orgBadge(snapshot: UnreadSnapshot | null, directIds: ReadonlySet<string>): { unread: number; forYou: number } {
  let unread = 0;
  let forYou = 0;
  for (const u of snapshot?.spaces ?? []) {
    const here = u.unreadRoots + u.threads.reduce((n, t) => n + t.unreadReplies, 0);
    unread += here;
    forYou += directIds.has(u.spaceId) ? here : u.unreadMentions + u.threads.reduce((n, t) => n + t.unreadMentions, 0);
  }
  return { unread, forYou };
}
