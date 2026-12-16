import { useMemo, useSyncExternalStore } from 'react';

import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import { keepDeleted } from '@/lib/spaces/deleted-chats-rule';

// "Delete chat" on a DM (2026-12-16, Gagan). Harbor keeps a DM for both people
// and refuses to delete or leave one (policy.ts canChangeMembership), so the
// phone takes the conversation off your lists: the members whose DM you
// deleted, per org, kept across launches. A new message brings it back, as
// Slack's closed conversations come back (deleted-chats-rule.ts).

const key = (org: string) => `deletedChats:${org}`;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const EMPTY: readonly string[] = [];
const loading = new Set<string>();

export function deleteChat(org: string, memberId: string): void {
  const now = peekValue<string[]>(key(org)) ?? [];
  if (now.includes(memberId)) return;
  saveValue(key(org), [...now, memberId]);
  emit();
}

/** Drop the members whose DM has news again. */
export function restoreChats(org: string, unreadIn: (memberId: string) => number): void {
  const now = peekValue<string[]>(key(org)) ?? [];
  const kept = keepDeleted(now, unreadIn);
  if (kept.length === now.length) return;
  saveValue(key(org), kept);
  emit();
}

/** The members whose DM you deleted in this org. */
export function useDeletedChats(org: string): ReadonlySet<string> {
  if (!loading.has(org)) {
    loading.add(org);
    void loadValue<string[]>(key(org)).then(emit);
  }
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => peekValue<string[]>(key(org)) ?? EMPTY,
  );
  return useMemo(() => new Set(list), [list]);
}
