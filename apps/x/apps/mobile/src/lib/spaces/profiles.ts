import { useEffect, useMemo, useState } from 'react';
import type { Member } from '@rowboat/spaces-protocol';
import type { SpacesClient } from './client';
import { loadValue, peekValue, saveValue } from './cache';

// Author names reach past a space's roster to the whole org (2026-10-13):
// someone who left the space, or deleted their account, still wrote what they
// wrote there. The space's own roster wins on identity; the org roster fills
// in everyone else, as the desktop does.

// The org roster is cached like a space's (2026-11-30, #1449): every chat and
// thread used to refetch it before old authors had names.
export function useProfiles(client: SpacesClient, org: string, members: Map<string, Member>): Map<string, Member> {
  const cacheKey = `orgRoster:${org}`;
  const [orgMembers, setOrgMembers] = useState<Map<string, Member>>(() => new Map((peekValue<Member[]>(cacheKey) ?? []).map((m) => [m.id, m])));
  useEffect(() => {
    let cancelled = false;
    let fresh = false;
    void loadValue<Member[]>(cacheKey).then((cached) => {
      if (!cancelled && !fresh && cached) setOrgMembers(new Map(cached.map((m) => [m.id, m])));
    });
    client
      .listOrgMembers()
      .then((list) => {
        fresh = true;
        saveValue(cacheKey, list);
        if (!cancelled) setOrgMembers(new Map(list.map((m) => [m.id, m])));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, cacheKey]);
  return useMemo(() => new Map([...orgMembers, ...members]), [orgMembers, members]);
}

/**
 * A deleted account keeps its name on what it wrote, marked (Harbor's
 * `Member.deactivatedAt`); so does someone an admin removed from the org
 * (`Member.removedAt`, 2026-10-19).
 */
export function memberLabel(member: Pick<Member, 'displayName' | 'deactivatedAt' | 'removedAt'>): string {
  if (member.deactivatedAt) return `${member.displayName} (deactivated)`;
  if (member.removedAt) return `${member.displayName} (removed)`;
  return member.displayName;
}

/** No longer in the org — a deleted account, or removed by an admin. Pickers leave them out. */
export function isDeparted(member: Pick<Member, 'deactivatedAt' | 'removedAt'>): boolean {
  return !!member.deactivatedAt || !!member.removedAt;
}

/**
 * Someone else's personal agent (Harbor spec §4 Agent members, 2026-10-26):
 * only its owner can mention it or DM it, so everyone else's pickers leave it
 * out. Its messages still show, under its name.
 */
export function isOthersPersonalAgent(member: Pick<Member, 'personal' | 'ownerId'>, selfMemberId: string | undefined): boolean {
  return member.personal === true && member.ownerId !== selfMemberId;
}

/**
 * A space's file names by id (2026-10-28), so a bare file link in a message
 * shows the file's name instead of its URL. Cached (2026-11-30, #1449): the
 * list was refetched on every open before any link had its name.
 */
export function useFileNames(client: SpacesClient, org: string, space: string): ReadonlyMap<string, string> {
  const cacheKey = `fileNames:${org}:${space}`;
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map(peekValue<[string, string][]>(cacheKey) ?? []));
  useEffect(() => {
    let cancelled = false;
    let fresh = false;
    void loadValue<[string, string][]>(cacheKey).then((cached) => {
      if (!cancelled && !fresh && cached) setNames(new Map(cached));
    });
    client
      .listAssets(space)
      .then((list) => {
        fresh = true;
        const entries = list.map((a): [string, string] => [a.id, a.path]);
        saveValue(cacheKey, entries);
        if (!cancelled) setNames(new Map(entries));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, space, cacheKey]);
  return names;
}
