import { useEffect, useMemo, useState } from 'react';
import { isSpaceAgent, type Member, type Reporting, type Space } from '@rowboat/spaces-protocol';

import type { SpacesClient } from './client';
import { peekValue } from './cache';
import { visitingFrom, visitorCaption, visitorHome } from './reporting';

/**
 * Where each visiting agent in a space is from, by member id (2026-12-22,
 * #1774; desktop #1764): "From #socials", for the composer's mentions. The
 * spaces Home saved name most homes; Harbor's reporting view is read only
 * when a visitor's home is a space the reader is not in, and an older server
 * without it leaves "From another space".
 */
export function useVisitorCaptions(client: SpacesClient, org: string, space: string, members: Iterable<Member>): ReadonlyMap<string, string> {
  const all = peekValue<Space[]>(`spaces:${org}`) ?? [];
  const here = all.find((s) => s.id === space);
  const visitors = [...members].filter((m) => isSpaceAgent(m) && m.id !== here?.agentId);
  const unknownHome = here !== undefined && visitors.some((m) => visitingFrom(m, here, all) === null);
  const [reporting, setReporting] = useState<{ space: string; view: Reporting }>();
  useEffect(() => {
    if (!unknownHome) return;
    let cancelled = false;
    client.getReporting(space).then((view) => !cancelled && setReporting({ space, view })).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, space, unknownHome]);
  const view = reporting?.space === space ? reporting.view : undefined;
  const key = visitors.map((m) => m.id).join('|');
  return useMemo(() => {
    const out = new Map<string, string>();
    if (!here) return out;
    for (const m of visitors) {
      const caption = visitorCaption(visitorHome(m, here, all, view));
      if (caption) out.set(m.id, caption);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the visitors by id, and the space as saved; `all` is a fresh array each render
  }, [key, here?.agentId, view, org]);
}

/** This space's own agent, as the spaces Home saved it: the member `@manager` names (2026-12-24). */
export function useSpaceAgentId(org: string, space: string): string | undefined {
  return peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space)?.agentId;
}
