import * as WebBrowser from 'expo-web-browser';
import type { SpaceConnection } from '@rowboat/spaces-protocol';

import type { SpacesClient } from './client';
import { authoriseInBrowser, rememberConnections } from './connections';

/**
 * The return address the auth session is opened with. Composio's hosted page
 * is handed none by the control plane, so nothing redirects to it: the
 * session is closed from here once Harbor reads the connection as authorised
 * (connections.ts authoriseInBrowser). It is the app's own scheme so iOS
 * accepts the session at all.
 */
const RETURN_URL = 'rowboat://connection-authorised';

/**
 * Authorise a connection's app in an auth session (ASWebAuthenticationSession
 * on iOS, 2026-12-12, #1465): it shares Safari's cookies, so a person already
 * signed in to the app there only has to consent. Answers the connection as
 * Harbor last read it, and keeps the space's list current. A connection that
 * is not pending has nothing to authorise (the space's machine is active the
 * moment it is made, 2026-12-17), so no page opens for it.
 */
export async function authoriseConnection(client: SpacesClient, org: string, connection: Pick<SpaceConnection, 'id' | 'spaceId' | 'status'>, url: string): Promise<SpaceConnection | undefined> {
  if (connection.status !== 'pending') return connection as SpaceConnection;
  const read = async () => {
    const listed = await client.listSpaceConnections(connection.spaceId);
    rememberConnections(org, connection.spaceId, listed);
    return listed.connections.find((c) => c.id === connection.id);
  };
  // Mail has nothing to authorise (desktop #1583, 2026-12-10): its "page" is a
  // mailto: of the space's address, live at once. Read it back; open nothing.
  if (!/^https?:/i.test(url)) return read();
  return authoriseInBrowser({
    open: () => WebBrowser.openAuthSessionAsync(url, RETURN_URL),
    dismiss: () => {
      try {
        WebBrowser.dismissAuthSession();
      } catch {
        // Android's custom tab cannot be closed from the app; the person closes it.
      }
    },
    read,
  });
}
