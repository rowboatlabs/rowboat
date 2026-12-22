// The message a link points at, for its chip and its quote card (2026-12-11,
// Ramnique in rowboat: Slack's way of showing a pasted message link). Loaded
// with the reader's own access on the org the link names, so a reader who
// can't open the message gets the plain link and no card. The words are
// @x/shared's, the same as the desktop's.

import { useEffect, useState } from 'react';
import type { Member, Message, Space } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';

import { useSpacesAccount, type SpacesOrg } from './account';
import { peekRoster, peekValue } from './cache';
import { SpacesClient } from './client';
import { memberLabel } from './profiles';

export interface LinkedMessage {
  org: SpacesOrg;
  message: Message;
  author: string;
  place: string | null;
}

// Session-lived: one load per message however many rows show it.
const loads = new Map<string, Promise<Message | null>>();
const clients = new Map<string, SpacesClient>();

function load(org: string, getToken: (opts?: { forceRefresh?: boolean }) => Promise<string>, spaceId: string, messageId: string): Promise<Message | null> {
  const key = `${org}|${spaceId}|${messageId}`;
  let hit = loads.get(key);
  if (!hit) {
    let client = clients.get(org);
    if (!client) {
      client = new SpacesClient({ baseUrl: `https://${org}`, token: (opts) => getToken(opts) });
      clients.set(org, client);
    }
    hit = client.getMessage(spaceId, messageId).catch(() => null);
    loads.set(key, hit);
  }
  return hit;
}

/** Who wrote it, by the screen's names, else the space's cached roster, else the label an agent posts under. */
function authorOf(message: Message, org: string, memberNames?: ReadonlyMap<string, string>): string {
  if (message.author.slack) return message.author.slack.name;
  const id = message.author.memberId;
  const named = memberNames?.get(id);
  if (named) return named;
  const member: Member | undefined = peekRoster(org, message.spaceId)?.find((m) => m.id === id);
  return member ? memberLabel(member) : (message.author.agentName ?? 'Someone');
}

/** The linked message once loaded; null while loading, when it isn't the reader's to open, or when it was deleted. */
export function useLinkedMessage(url: string, memberNames?: ReadonlyMap<string, string>): LinkedMessage | null {
  const account = useSpacesAccount();
  const link = spaces.parseOrgUrl(url);
  const target = link?.kind === 'message' ? link : null;
  const org = target ? account.orgs?.find((o) => spaces.onServer(target.orgAddress, o.address)) : undefined;
  const key = org && target ? `${org.address}|${target.spaceId}|${target.messageId}` : null;
  const [state, setState] = useState<{ key: string; message: Message | null } | null>(null);
  useEffect(() => {
    if (!key || !org || !target) return;
    let cancelled = false;
    void load(org.address, account.getAccessToken, target.spaceId, target.messageId).then((message) => {
      if (!cancelled) setState({ key, message });
    });
    return () => {
      cancelled = true;
    };
    // key names the org, space and message; the rest is read through it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const message = key && state?.key === key ? state.message : null;
  if (!org || !message || !message.body) return null;
  const space = peekValue<Space[]>(`spaces:${org.address}`)?.find((s) => s.id === message.spaceId);
  return {
    org,
    message,
    author: authorOf(message, org.address, memberNames),
    place: spaces.messageLinkPlace(space ? { name: space.name, direct: space.kind === 'direct' } : null),
  };
}
