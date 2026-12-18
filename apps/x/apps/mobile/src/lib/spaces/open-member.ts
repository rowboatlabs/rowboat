import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { Alert } from 'react-native';
import { isConnectionMember, type Member } from '@rowboat/spaces-protocol';

import { connectionAppOf, peekConnections } from './connections';

/**
 * A tapped name, avatar or mention (2026-11-30): a person's profile, or an
 * agent's page. A space connection's member (2026-12-12, #1465) is neither:
 * it takes no requests and cannot be messaged, so it opens its connection in
 * the space it posts in, or says what it is where the phone has not read it.
 */
export function openMember({ org, me, id, member, space }: { org: string; me: string; id: string; member?: Member; space?: string }) {
  if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
  if (isConnectionMember(member)) {
    const connection = space ? peekConnections(org, space)?.connections.find((c) => c.memberId === id) : undefined;
    if (connection && space) {
      router.push({ pathname: '/spaces/connection', params: { org, space, me, id: connection.id, name: connection.name } });
      return;
    }
    const app = connectionAppOf(org, id)?.name;
    Alert.alert(member!.displayName, `A connection: it posts updates from ${app ?? 'a connected app'} and takes no requests.`);
    return;
  }
  if (member?.kind === 'agent') router.push({ pathname: '/spaces/agent', params: { org, me, agent: id, title: member.displayName } });
  else router.push({ pathname: '/spaces/member', params: { org, me, member: id } });
}
