import type { ThreadListing } from '@rowboat/spaces-protocol';

/**
 * The sidebar's "Needs you" (2026-12-16): your threads where an agent waits on
 * you or replies wait unread, newest first, a few of them; Your threads has
 * the rest.
 */
export function needsYouThreads(threads: readonly ThreadListing[], limit = 5): ThreadListing[] {
  return threads
    .filter((t) => t.status === 'needs_you')
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
    .slice(0, limit);
}
