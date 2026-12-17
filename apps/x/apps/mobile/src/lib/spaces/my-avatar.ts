import { useEffect, useState } from 'react';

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
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  useEffect(() => {
    if (!orgId || !address) return;
    let cancelled = false;
    void loadValue<string | null>(key(orgId)).then(() => !cancelled && bump((n) => n + 1));
    // Each tab, the header and the drawer draw you (2026-12-14): one of them asks.
    if (Date.now() - (askedAt.get(orgId) ?? 0) > ASK_AGAIN_MS) {
      askedAt.set(orgId, Date.now());
      new SpacesClient({ baseUrl: `https://${address}`, token })
        .me()
        .then(({ member }) => setMyAvatar(orgId, member.avatarUrl))
        .catch(() => askedAt.delete(orgId));
    }
    return () => {
      cancelled = true;
    };
  }, [orgId, address, token]);
  return org ? (peekValue<string | null>(key(org.id)) ?? undefined) : undefined;
}
