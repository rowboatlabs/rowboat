import { useEffect, useSyncExternalStore } from 'react';

import { useSpacesToken, type SpacesOrg } from '@/lib/spaces/account';
import { loadValue, peekValue, saveValue } from '@/lib/spaces/cache';
import { SpacesClient } from '@/lib/spaces/client';

// Your own avatar URL on an org, shared by every screen that draws "you"
// (Spaces footer, Settings, Account). Cached for an instant paint, refreshed
// from GET /v1/me, and pushed to every mounted screen when you change it.

const key = (orgId: string) => `myAvatar:${orgId}`;
const listeners = new Set<() => void>();
const ASK_AGAIN_MS = 10_000;
const askedAt = new Map<string, number>();

export function setMyAvatar(orgId: string, url: string | undefined): void {
  if (peekValue<string | null>(key(orgId)) === (url ?? null)) return;
  saveValue<string | null>(key(orgId), url ?? null);
  for (const l of listeners) l();
}

export function useMyAvatar(org: SpacesOrg | undefined): string | undefined {
  const token = useSpacesToken();
  const orgId = org?.id;
  const address = org?.address;
  // A store read, not a bumped counter (2026-12-16): the React Compiler kept
  // the first answer of a plain read, so a launch that drew you before the
  // cache loaded showed your initial until something else redrew the screen.
  const url = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (orgId ? (peekValue<string | null>(key(orgId)) ?? undefined) : undefined),
  );
  useEffect(() => {
    if (!orgId || !address) return;
    void loadValue<string | null>(key(orgId)).then(() => {
      for (const l of listeners) l();
    });
    // Each tab, the header and the drawer draw you (2026-12-14): one of them asks.
    if (Date.now() - (askedAt.get(orgId) ?? 0) > ASK_AGAIN_MS) {
      askedAt.set(orgId, Date.now());
      new SpacesClient({ baseUrl: `https://${address}`, token })
        .me()
        .then(({ member }) => setMyAvatar(orgId, member.avatarUrl))
        .catch(() => askedAt.delete(orgId));
    }
  }, [orgId, address, token]);
  return url;
}
