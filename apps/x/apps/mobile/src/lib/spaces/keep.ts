import type { Member } from '@rowboat/spaces-protocol';

// Keep what hasn't changed (2026-12-14, "the app feels laggy opening a space or
// a DM"). A screen paints from the cache, then the server's answer replaces it,
// and that answer is nearly always the same data in new objects. React compares
// by identity, so each answer (roster, org roster, file names, messages) drew
// every row again, in the middle of the push animation. These hand back the old
// object wherever the new one says the same thing, so an answer with no news
// costs a comparison and draws nothing.

/** Equal as JSON: an absent key and an undefined one are the same, since a cached copy has been through JSON. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const k in left) if (!same(left[k], right[k])) return false;
  for (const k in right) if (right[k] !== undefined && left[k] === undefined) return false;
  return true;
}

/** `next`, unless it says what `prev` already says. */
export function keep<T>(prev: T, next: T): T {
  return same(prev, next) ? prev : next;
}

/** `next` with each unchanged item as `prev` had it; `prev` itself when nothing changed, the order included. */
export function keepList<T extends { id: string }>(prev: readonly T[] | null | undefined, next: readonly T[]): T[] {
  if (!prev) return next as T[];
  const known = new Map(prev.map((item) => [item.id, item]));
  const out = next.map((item) => {
    const old = known.get(item.id);
    return old && same(old, item) ? old : item;
  });
  return out.length === prev.length && out.every((item, i) => item === prev[i]) ? (prev as T[]) : out;
}

/** Two maps with the same keys holding the same values, in the same order. */
export function sameEntries<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  const other = b.entries();
  for (const [k, v] of a) {
    const [k2, v2] = other.next().value!;
    if (k !== k2 || v !== v2) return false;
  }
  return true;
}

/** A roster by id, as {@link keepList} keeps a list. */
export function keepMembers(prev: Map<string, Member>, list: readonly Member[]): Map<string, Member> {
  const next = new Map(list.map((m) => {
    const old = prev.get(m.id);
    return [m.id, old && same(old, m) ? old : m];
  }));
  return sameEntries(prev, next) ? prev : next;
}

/**
 * `list` with `patch` applied to each item; `list` itself when no item changed (2026-12-24).
 * Every reaction, edit or delete in a space reaches its chat and every open thread, and a
 * plain `.map` made a new array for each, so the screen and its list redrew for messages
 * that weren't on it.
 */
export function patchList<T>(list: T[], patch: (item: T) => T): T[];
export function patchList<T>(list: T[] | null, patch: (item: T) => T): T[] | null;
export function patchList<T>(list: T[] | null, patch: (item: T) => T): T[] | null {
  if (!list) return list;
  let out: T[] | null = null;
  for (let i = 0; i < list.length; i++) {
    const item = list[i]!;
    const next = patch(item);
    if (next !== item) (out ??= list.slice())[i] = next;
  }
  return out ?? list;
}
