import { useEffect, useMemo, useState } from 'react';
import type { Member, Position, Team } from '@rowboat/spaces-protocol';
import type { SpacesClient } from './client';
import { loadValue, peekValue, saveValue } from './cache';
import { unknownHolders } from './chart';
import { keepList, keepMembers, sameEntries } from './keep';
import { claimRosterRead, releaseRosterRead, rememberFaces } from './member-faces';

// Author names reach past a space's roster to the whole org (2026-10-13):
// someone who left the space, or deleted their account, still wrote what they
// wrote there. The space's own roster wins on identity; the org roster fills
// in everyone else, as the desktop does.

// The org roster is cached like a space's (2026-11-30, #1449): every chat and
// thread used to refetch it before old authors had names.
//
// `missing` (2026-12-01, the org chart): the ids the caller is about to name
// that the roster, once read, does not have, joined into one string. A screen
// that stays open hears of a member made after it opened — an agent created on
// the desktop and seated on the chart — and each new set of such ids has the
// roster read once more. A set that is still missing afterwards is not asked
// for again, so a member Harbor will not name costs one request, not a loop.
export function useProfiles(client: SpacesClient, org: string, members: Map<string, Member>, missing = ''): Map<string, Member> {
  const cacheKey = `orgRoster:${org}`;
  const [orgMembers, setOrgMembers] = useState<Map<string, Member>>(() => new Map((peekValue<Member[]>(cacheKey) ?? []).map((m) => [m.id, m])));
  const [read, setRead] = useState({ settled: false, asked: '' });
  if (read.settled && missing && missing !== read.asked) setRead({ settled: false, asked: missing });
  const asked = read.asked;
  useEffect(() => {
    let cancelled = false;
    let fresh = false;
    void loadValue<Member[]>(cacheKey).then((cached) => {
      if (cached) rememberFaces(cached);
      if (!cancelled && !fresh && cached) setOrgMembers((prev) => keepMembers(prev, cached));
    });
    client
      .listOrgMembers()
      .then((list) => {
        fresh = true;
        saveValue(cacheKey, keepList(peekValue<Member[]>(cacheKey), list));
        rememberFaces(list);
        if (!cancelled) setOrgMembers((prev) => keepMembers(prev, list));
      })
      .catch(() => {})
      .then(() => {
        if (!cancelled) setRead({ settled: true, asked });
      });
    return () => {
      cancelled = true;
    };
  }, [client, cacheKey, asked]);
  return useMemo(() => new Map([...orgMembers, ...members]), [orgMembers, members]);
}

/**
 * id → the name to show, for mentions. The same map while the names are the
 * same (2026-12-14): every row's markdown is parsed against it, and a roster
 * changes far more often than a name does (someone goes away, sets a status).
 */
export function useMemberNames(profiles: ReadonlyMap<string, Member>): ReadonlyMap<string, string> {
  const next = useMemo(() => new Map([...profiles].map(([id, m]) => [id, memberLabel(m)])), [profiles]);
  const [names, setNames] = useState(next);
  if (names !== next && !sameEntries(names, next)) {
    setNames(next);
    return next;
  }
  return names;
}

/**
 * Who in an org is an agent, for a screen that names members by id alone (2026-12-12, desktop #1609: the
 * Activity tab draws an agent as its orb). The org roster, from the cache or read once per launch, as
 * useProfiles reads it.
 */
export function loadOrgFaces(client: SpacesClient, org: string): void {
  const cacheKey = `orgRoster:${org}`;
  void loadValue<Member[]>(cacheKey).then((cached) => cached && rememberFaces(cached));
  if (!claimRosterRead(org)) return;
  client
    .listOrgMembers()
    .then((list) => {
      saveValue(cacheKey, list);
      rememberFaces(list);
    })
    .catch(() => releaseRosterRead(org));
}

const NO_MEMBERS = new Map<string, Member>();

/**
 * The org's roster for the chart's screens (2026-12-01): holders, and the DRIs of teams' channels (2026-12-02), are
 * people and agents of the org, in any space, and the chart can name one made since the roster was read. Then the roster is read again, so the holder has
 * a name and counts as the agent it is, where it would stand as "Unknown member" until the screen was left.
 */
export function useChartRoster(client: SpacesClient, org: string, chart: { positions: readonly Pick<Position, 'holder'>[]; teams?: readonly Pick<Team, 'dri'>[] }): Map<string, Member> {
  const [missing, setMissing] = useState('');
  const members = useProfiles(client, org, NO_MEMBERS, missing);
  const unknown = unknownHolders(chart, members);
  if (unknown !== missing) setMissing(unknown);
  return members;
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

const keepNames = (prev: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>) => (sameEntries(prev, next) ? prev : next);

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
      if (!cancelled && !fresh && cached) setNames((prev) => keepNames(prev, new Map(cached)));
    });
    client
      .listAssets(space)
      .then((list) => {
        fresh = true;
        const entries = list.map((a): [string, string] => [a.id, a.path]);
        saveValue(cacheKey, entries);
        if (!cancelled) setNames((prev) => keepNames(prev, new Map(entries)));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, space, cacheKey]);
  return names;
}
