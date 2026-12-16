import { useSyncExternalStore } from 'react';

import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';

// The org on screen, one at a time (Slack's workspace model), remembered across
// launches. Shared (2026-12-16, the sidebar became the org switcher): the
// sidebar picks it and every Spaces tab and the header follow at once; each
// used to keep its own copy.

const KEY = 'selectedOrg';
let current: string | null = peekValue<string>(KEY) ?? null;
let loading = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

/** Show `id` from now on. */
export function selectOrg(id: string): void {
  if (current === id) return;
  current = id;
  saveValue(KEY, id);
  emit();
}

/** The org you last picked, or null before you have picked one (the first is shown). */
export function useSelectedOrgId(): string | null {
  if (!loading) {
    loading = true;
    void loadValue<string>(KEY).then((saved) => {
      if (saved && current === null) {
        current = saved;
        emit();
      }
    });
  }
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}
