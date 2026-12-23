import { useSyncExternalStore } from 'react';
import type { Member, Space, UnreadSnapshot } from '@rowboat/spaces-protocol';

import { STREAM_CACHE_LIMIT, loadValue, peekValue, primeRoster, saveValue } from './cache';
import type { SpacesClient } from './client';
import { dmTalkKeys, directRoster } from './directory-rosters';
import { isNetworkError } from './errors';
import { noteUnfollowedSnapshot } from './follow';
import { keep, keepList, same } from './keep';
import { rememberFaces } from './member-faces';
import { currentView } from './notify-banner';

// An org's spaces, who is in each, and what is unread, read once for every tab
// (2026-12-14, "the app feels laggy opening a space or a DM"). Home, DMs and
// Search each mount the same list and each used to read all of it alone: the
// spaces, one roster per space AND per DM, and then one message from the DM of
// every deleted account. A launch measured 200 requests, three quarters of
// them asked three times, and the first chat you opened waited behind them.
//
// Now one read is shared, and a DM costs no request: its members are on the
// space (`participants`) and their names are in the org roster.

export interface Directory {
  /** Every space you are in, DMs included; null until the first list (saved or fetched). */
  spaces: Space[] | null;
  /** Space id → who is in it. */
  rosters: ReadonlyMap<string, Member[]>;
  unread: UnreadSnapshot | null;
  /** Deleted accounts you have a DM with that has messages in it. */
  talkedWith: ReadonlySet<string>;
  /** Why the last read failed; null when offline, which the screen already says once. */
  error: string | null;
}

const EMPTY: Directory = { spaces: null, rosters: new Map(), unread: null, talkedWith: new Set(), error: null };
let byOrg = new Map<string, Directory>();
const listeners = new Set<() => void>();
const reads = new Map<string, Promise<void>>();
const unreadReads = new Map<string, Promise<void>>();
const readAt = new Map<string, number>();
/** The head each space's stream was last fetched ahead at. */
const warmedAt = new Map<string, number>();
/** Sign-out moves it on, so a read that was under way writes nothing after it. */
let generation = 0;

const spacesKey = (org: string) => `spaces:${org}`;
const rostersKey = (org: string) => `orgMembers:${org}`;
const talksKey = (org: string) => `dmTalks:${org}`;

const directoryOf = (org: string): Directory => byOrg.get(org) ?? EMPTY;

function patch(org: string, change: Partial<Directory>): void {
  const now = directoryOf(org);
  if ((Object.keys(change) as (keyof Directory)[]).every((k) => now[k] === change[k])) return;
  byOrg = new Map(byOrg).set(org, { ...now, ...change });
  for (const l of listeners) l();
}

export function useDirectory(org: string): Directory {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => directoryOf(org),
  );
}

/** Every org's directory at once, for a screen across orgs (Activity's Calendar and Tasks, 2026-12-22, #1777): read one with `.get(org)`. */
export function useDirectories(): ReadonlyMap<string, Directory> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => byOrg,
  );
}

/** A tab coming up this soon after another one read the org has what it needs. */
const FRESH_MS = 60_000;

/**
 * Read the org. Tabs asking together share one read. `changed` is for a list
 * known to be out of date (you joined a space, you pulled to refresh): a read
 * already under way may predate the change, so another follows it.
 */
export function loadDirectory(client: SpacesClient, org: string, { changed = false } = {}): Promise<void> {
  const running = reads.get(org);
  if (running) return changed ? running.then(() => loadDirectory(client, org, { changed })) : running;
  if (!changed && Date.now() - (readAt.get(org) ?? 0) < FRESH_MS) return Promise.resolve();
  const started = generation;
  const read = readDirectory(client, org).finally(() => {
    if (started === generation) reads.delete(org);
  });
  reads.set(org, read);
  return read;
}

async function readDirectory(client: SpacesClient, org: string): Promise<void> {
  const started = generation;
  const gone = () => started !== generation;

  if (directoryOf(org).spaces === null) {
    const [spaces, rosters] = await Promise.all([
      loadValue<Space[]>(spacesKey(org)),
      loadValue<[string, Member[]][]>(rostersKey(org)),
      loadValue<Record<string, boolean>>(talksKey(org)),
    ]);
    if (gone()) return;
    if (spaces) {
      const known = new Map(rosters ?? []);
      for (const [id, members] of known) primeRoster(org, id, members);
      patch(org, { spaces, rosters: known, talkedWith: talkedWith(org, spaces, known) });
      void warmFromDisk(org, spaces);
    }
  }

  try {
    const orgRoster = client.listOrgMembers().catch(() => null);
    const listed = await client.listSpaces({ includeDirect: true });
    if (gone()) return;
    const spaces = keepList(directoryOf(org).spaces, listed);
    patch(org, { spaces, error: null });
    saveValue(spacesKey(org), spaces);
    void refreshUnread(client, org);

    const people = await orgRoster;
    const byId = new Map((people ?? []).map((m) => [m.id, m]));
    const before = directoryOf(org).rosters;
    const rosters = new Map(
      await Promise.all(
        spaces.map(async (s): Promise<[string, Member[]]> => {
          const old = before.get(s.id);
          // A roster that couldn't be read keeps the last one, not an empty one.
          const members = directRoster(s, byId) ?? (await client.listMembers(s.id).catch(() => old ?? []));
          return [s.id, keepList(old, members)];
        }),
      ),
    );
    if (gone()) return;
    if (people) {
      saveValue(`orgRoster:${org}`, keepList(peekValue<Member[]>(`orgRoster:${org}`), people));
      rememberFaces(people);
    }
    for (const [id, members] of rosters) {
      rememberFaces(members);
      primeRoster(org, id, members);
    }
    const changed = rosters.size !== before.size || [...rosters].some(([id, members]) => before.get(id) !== members);
    if (changed) {
      patch(org, { rosters, talkedWith: talkedWith(org, spaces, rosters) });
      saveValue(rostersKey(org), [...rosters]);
    }
    readAt.set(org, Date.now());
    await readTalks(client, org, spaces, rosters, gone);
  } catch (err) {
    // Offline is already said once at the top of the screen (the org list
    // refresh fails the same way); the saved rows stay, quietly.
    if (!gone() && !isNetworkError(err)) patch(org, { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Read what is unread, once for however many tabs ask. A snapshot with no news redraws nothing. */
export function refreshUnread(client: SpacesClient, org: string): Promise<void> {
  const running = unreadReads.get(org);
  if (running) return running;
  const started = generation;
  const read = client
    .unread()
    .then((snapshot) => {
      if (started !== generation) return;
      patch(org, { unread: keep(directoryOf(org).unread, snapshot) });
      noteUnfollowedSnapshot(org, snapshot);
      void warmUnread(client, org, snapshot);
    })
    .catch(() => {})
    .finally(() => {
      if (started === generation) unreadReads.delete(org);
    });
  unreadReads.set(org, read);
  return read;
}

// --- deleted accounts ---------------------------------------------------------
// One stays in the list only where you two actually talked: a DM with messages
// in it. A DM's stream also holds join events, so its newest message is asked
// for. Nobody can write there any more, so the answer is kept for good.

function talkedWith(org: string, spaces: readonly Space[], rosters: ReadonlyMap<string, Member[]>): ReadonlySet<string> {
  const known = peekValue<Record<string, boolean>>(talksKey(org)) ?? {};
  const next = new Set(dmTalkKeys(spaces, rosters).filter((t) => known[t.key]).map((t) => t.memberId));
  const now = directoryOf(org).talkedWith;
  return next.size === now.size && [...next].every((id) => now.has(id)) ? now : next;
}

const TALKS_AT_ONCE = 4;

async function readTalks(client: SpacesClient, org: string, spaces: readonly Space[], rosters: ReadonlyMap<string, Member[]>, gone: () => boolean): Promise<void> {
  const known = { ...peekValue<Record<string, boolean>>(talksKey(org)) };
  const asking = dmTalkKeys(spaces, rosters).filter((t) => known[t.key] === undefined);
  if (asking.length === 0) return;
  for (let i = 0; i < asking.length; i += TALKS_AT_ONCE) {
    await Promise.all(
      asking.slice(i, i + TALKS_AT_ONCE).map(async (t) => {
        // A failure isn't an answer: it is asked again on the next read.
        const answer = await client.listStream(t.spaceId, { limit: 1 }).catch(() => null);
        if (answer) known[t.key] = answer.messages.length > 0;
      }),
    );
    if (gone()) return;
  }
  saveValue(talksKey(org), known);
  patch(org, { talkedWith: talkedWith(org, spaces, rosters) });
}

// --- streams ahead of the tap -------------------------------------------------

/** Saved streams into memory while nothing else is going on, so a chat's first open this launch paints in its first frame. */
const WARM_SPACES = 30;

async function warmFromDisk(org: string, spaces: readonly Space[]): Promise<void> {
  const started = generation;
  const shared = spaces.filter((s) => !s.archived && s.kind !== 'direct');
  for (const s of [...shared, ...spaces.filter((d) => d.kind === 'direct')].slice(0, WARM_SPACES)) {
    if (started !== generation) return;
    await loadValue(`stream:${org}:${s.id}`);
  }
}

/** The spaces with something unread are the ones about to be opened: their messages are fetched first. */
const WARM_UNREAD = 5;

async function warmUnread(client: SpacesClient, org: string, snapshot: UnreadSnapshot): Promise<void> {
  const started = generation;
  const waiting = snapshot.spaces.filter((u) => u.unreadRoots > 0 && warmedAt.get(`${org}/${u.spaceId}`) !== u.head).slice(0, WARM_UNREAD);
  for (const u of waiting) {
    const key = `stream:${org}:${u.spaceId}`;
    warmedAt.set(`${org}/${u.spaceId}`, u.head);
    try {
      const { messages } = await client.listStream(u.spaceId);
      if (started !== generation) return;
      // An open chat writes its own, live, stream.
      const view = currentView();
      if (view?.org === org && view.space === u.spaceId) continue;
      const saved = await loadValue<typeof messages>(key);
      if (started !== generation) return;
      const next = keepList(saved, messages.slice(-STREAM_CACHE_LIMIT));
      if (!same(next, saved)) saveValue(key, next);
    } catch {
      warmedAt.delete(`${org}/${u.spaceId}`);
    }
  }
}

/** Sign-out: the lists hold names and what is unread. */
export function resetDirectory(): void {
  generation++;
  reads.clear();
  unreadReads.clear();
  readAt.clear();
  warmedAt.clear();
  byOrg = new Map();
  for (const l of listeners) l();
}
