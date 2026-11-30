import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import type { Member } from '@rowboat/spaces-protocol';

/** A tapped name, avatar or mention (2026-11-30): a person's profile, or an agent's page. */
export function openMember({ org, me, id, member }: { org: string; me: string; id: string; member?: Member }) {
  if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
  if (member?.kind === 'agent') router.push({ pathname: '/spaces/agent', params: { org, me, agent: id, title: member.displayName } });
  else router.push({ pathname: '/spaces/member', params: { org, me, member: id } });
}
