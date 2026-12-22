import { useSyncExternalStore } from 'react';
import type { UnreadSnapshot } from '@rowboat/spaces-protocol';

// Follow and notify, two controls per thread (2026-12-07, desktop #1529; the
// phone's follow-up). A member stands with a thread in one of three states:
// `unfollowed` (out of their world: not drawn in the stream, listed only under
// Unfollowed), `followed` (shown, quiet; also a thread never touched) and
// `notify` (shown, every reply pings and badges: the bell). Unfollowing takes
// the bell with it; turning the bell on follows.
//
// The unfollowed roots per space come from the unread snapshot and from this
// phone's own changes, held here so the stream, the Threads screen and the
// thread agree without asking again.

export type FollowState = 'unfollowed' | 'followed' | 'notify';

/** An older org sends only the bell: read it as notify or followed. */
export function followStateOf(thread: { following: boolean; state?: FollowState }): FollowState {
  return thread.state ?? (thread.following ? 'notify' : 'followed');
}

/** The header's toast for a change, in the web's words. */
export function followNote(state: FollowState): string {
  switch (state) {
    case 'notify':
      return 'You’ll be notified of every reply';
    case 'followed':
      return 'Following — no notification for every reply';
    case 'unfollowed':
      return 'Unfollowed — this thread is out of your stream';
  }
}

/**
 * Active leaves out the threads you unfollowed; Unfollowed lists only them
 * (2026-12-07, desktop #1529). Archive is shared and unfollow is personal, so
 * a thread that is both stays under Archived, which `rows` already settled.
 */
export function byFollow<T extends { rootMessageId: string }>(rows: readonly T[], unfollowed: ReadonlySet<string>, showUnfollowed: boolean): T[] {
  return rows.filter((r) => unfollowed.has(r.rootMessageId) === showUnfollowed);
}

const EMPTY: ReadonlySet<string> = new Set();
let bySpace = new Map<string, ReadonlySet<string>>();
const listeners = new Set<() => void>();
const keyOf = (org: string, space: string) => `${org}/${space}`;

function publish(next: Map<string, ReadonlySet<string>>) {
  bySpace = next;
  for (const l of listeners) l();
}

/**
 * Replace each space's set with what the snapshot says: a new Set, so readers
 * re-render, but only where it differs (2026-12-14). A snapshot is read on
 * every return to Home, and a new Set each time filtered and drew an open
 * stream again.
 */
export function noteUnfollowedSnapshot(org: string, snapshot: UnreadSnapshot): void {
  const next = new Map(bySpace);
  let changed = false;
  for (const s of snapshot.spaces) {
    const roots = new Set(s.unfollowed ?? []);
    const had = next.get(keyOf(org, s.spaceId)) ?? EMPTY;
    if (had.size === roots.size && [...roots].every((r) => had.has(r))) continue;
    next.set(keyOf(org, s.spaceId), roots);
    changed = true;
  }
  if (changed) publish(next);
}

/** This phone's own change, before Harbor answers; called again with the old state to roll back. */
export function noteFollowState(org: string, space: string, root: string, state: FollowState): void {
  const key = keyOf(org, space);
  const had = bySpace.get(key) ?? EMPTY;
  if (had.has(root) === (state === 'unfollowed')) return;
  const set = new Set(had);
  if (state === 'unfollowed') set.add(root);
  else set.delete(root);
  publish(new Map(bySpace).set(key, set));
}

/** The roots unfollowed in one space. */
export function useUnfollowed(org: string, space: string): ReadonlySet<string> {
  const key = keyOf(org, space);
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => bySpace.get(key) ?? EMPTY,
  );
}

/** Tests only. */
export function resetFollowStore(): void {
  publish(new Map());
}
