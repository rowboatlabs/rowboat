import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { isConnectionMember, type ConnectionTriggerType, type Member, type SpaceConnection } from '@rowboat/spaces-protocol';

import type { SpacesClient } from './client';
import {
  connectionAppsSnapshot,
  connectionsSnapshot,
  rememberConnections,
  subscribeConnections,
  type ListedConnections,
} from './connections';

// The phone's reading of a space's connections (2026-12-12, #1465), as the
// desktop's hooks/use-space-connections.ts: the list as last read, and the app
// behind a connection member for its logo in the stream.

export async function loadConnections(client: SpacesClient, org: string, space: string): Promise<ListedConnections> {
  const listed = await client.listSpaceConnections(space);
  rememberConnections(org, space, listed);
  return listed;
}

export function useConnections(org: string, space: string): ListedConnections | undefined {
  return useSyncExternalStore(subscribeConnections, connectionsSnapshot).get(`${org}/${space}`);
}

export function useConnectionApp(org: string, memberId: string | undefined) {
  const apps = useSyncExternalStore(subscribeConnections, connectionAppsSnapshot);
  return memberId ? apps.get(`${org}/${memberId}`) : undefined;
}

/** Spaces already asked about on a connection member's behalf this session: a failure leaves the plain mark, not a retry per render. */
const asked = new Set<string>();

/**
 * Read a space's connections once its roster shows a connection member this
 * session knows nothing about, so its posts carry the app's logo for every
 * member, not only the admin who opened Connections (the desktop's
 * useConnectionAppsOf).
 */
export function useConnectionAppsOf(client: SpacesClient, org: string, space: string, members: Iterable<Member>): void {
  const apps = useSyncExternalStore(subscribeConnections, connectionAppsSnapshot);
  const unknown = [...members].filter((m) => isConnectionMember(m) && !m.deactivatedAt && !apps.has(`${org}/${m.id}`)).map((m) => m.id).join('|');
  const ask = useCallback(() => {
    const k = `${org}/${space}:${unknown}`;
    if (asked.has(k)) return;
    asked.add(k);
    void loadConnections(client, org, space).catch(() => undefined);
  }, [client, org, space, unknown]);
  useEffect(() => {
    if (unknown) ask();
  }, [unknown, ask]);
}

/** Each app's kinds of event, by `org/app`, read once per session: the catalogue changes rarely, and every row and editor asks. */
const appEvents = new Map<string, Promise<ConnectionTriggerType[]>>();

export function appEventsOf(client: SpacesClient, org: string, app: string): Promise<ConnectionTriggerType[]> {
  const k = `${org}/${app}`;
  let pending = appEvents.get(k);
  if (!pending) {
    pending = client.listConnectionTriggers(app);
    appEvents.set(k, pending);
    // A failure is asked again next time, not kept.
    pending.catch(() => appEvents.delete(k));
  }
  return pending;
}

/**
 * What each connected app can post, by slug; undefined until it answers. A
 * connection does not say whether its app sends events at all, and an empty
 * list is an app connected only for agents to use (tools, 2026-12-01).
 */
export function useAppEvents(client: SpacesClient, org: string, connections: readonly Pick<SpaceConnection, 'app'>[] | undefined): Readonly<Record<string, ConnectionTriggerType[] | undefined>> {
  const [events, setEvents] = useState<Readonly<Record<string, ConnectionTriggerType[]>>>({});
  const slugs = [...new Set((connections ?? []).map((c) => c.app.slug))].sort().join('|');
  useEffect(() => {
    let gone = false;
    for (const app of slugs.split('|').filter(Boolean)) {
      appEventsOf(client, org, app).then(
        (types) => { if (!gone) setEvents((prev) => (prev[app] === types ? prev : { ...prev, [app]: types })); },
        () => undefined,
      );
    }
    return () => { gone = true; };
  }, [client, org, slugs]);
  return events;
}
