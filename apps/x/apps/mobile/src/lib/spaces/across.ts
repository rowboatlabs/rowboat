import type { Member, Space } from '@rowboat/spaces-protocol';

// Activity's Calendar and Tasks across every space (2026-12-22, #1777 and
// #1786; the desktop's Activity tabs from #1776 and #1783): each row there
// names the space it is in, and opens in that space. What it says of a space,
// and the address a row opens, are here.
//
// No React Native import in this file: its tests run in Node.

export interface Where {
  /** "#launch", or the other person's name in a DM. */
  label: string;
  /** What a space's screens take as their title param: the space's name, or the person's in a DM. */
  title?: string;
  direct: boolean;
  /** An archived space is read-only: nothing is written to its tasks from here (#1783). */
  archived: boolean;
}

/**
 * Where a row is, by its space as Home lists it and the space's roster. A DM
 * is named for the other person, as Home names it; a space not listed (joined
 * since Home last asked) is "A space" until it is.
 */
export function whereOf(space: Pick<Space, 'name' | 'kind' | 'archived'> | undefined, roster: readonly Pick<Member, 'id' | 'displayName'>[] | undefined, me: string, nameOf: (member: Pick<Member, 'id' | 'displayName'>) => string = (m) => m.displayName): Where {
  if (!space) return { label: 'A space', direct: false, archived: false };
  if (space.kind !== 'direct') return { label: `#${space.name}`, title: space.name, direct: false, archived: space.archived === true };
  const other = roster?.find((m) => m.id !== me) ?? roster?.find((m) => m.id === me);
  const name = other ? (other.id === me ? `${other.displayName} (you)` : nameOf(other)) : undefined;
  return { label: name ?? 'Direct message', ...(name ? { title: name } : {}), direct: true, archived: false };
}

/** The params a space's screens (task, calendar, calendar-event) take, for a row in `spaceId`. */
export function spaceParams(org: string, me: string, spaceId: string, where: Where): Record<string, string> {
  return { org, space: spaceId, me, ...(where.title ? { title: where.title } : {}), ...(where.direct ? { kind: 'direct' } : {}) };
}

/**
 * The spaces a read across them covers, in Home's order: shared spaces, then
 * DMs. Harbor answers for the spaces you are in less the archived ones
 * (harbor allCalendarEntries); the phone asks it to say nothing else.
 */
export function coveredSpaces(spaces: readonly Pick<Space, 'id' | 'kind' | 'archived'>[]): string[] {
  return [...spaces.filter((s) => s.kind !== 'direct' && !s.archived), ...spaces.filter((s) => s.kind === 'direct')].map((s) => s.id);
}
