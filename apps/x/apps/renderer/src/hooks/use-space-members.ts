import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'

// The space roster, module-level and persisted per install (localStorage),
// like the stream's cached tail: names must paint in the same first frame as
// the messages beside them. A roster held in component state arrives a round
// trip after the cached messages, so every (re)mount of the pane showed raw
// member ids in the author lines until the fetch landed.

function key(orgId: string, spaceId: string): string {
    return `${orgId}/${spaceId}`
}

/** The org-wide roster lives in the same store, under a key no space id can take. */
function orgKey(orgId: string): string {
    return `org:${orgId}`
}

const CACHE_VERSION = 1

function cacheKey(k: string): string {
    return `spaces:members:${k}`
}

interface MembersCache {
    v: number
    members: spaces.Member[]
}

const EMPTY_MEMBERS: spaces.Member[] = []

let memberState: ReadonlyMap<string, spaces.Member[]> = new Map()
const listeners = new Set<() => void>()
const membersLoading = new Set<string>()
/** Keys painted from the cache and not yet confirmed by the org. */
const membersCacheOnly = new Set<string>()
const lastLoadedAt = new Map<string, number>()
/** Live activity is coarse (every event ticks) — one roster refetch per burst is plenty. */
const REFRESH_MIN_MS = 5_000

function emitMembers(): void {
    for (const l of listeners) l()
}

function setMembers(k: string, members: spaces.Member[]): void {
    const prev = memberState.get(k)
    // Identity-stable: a refetch that changed nothing must not re-render
    // every name in the pane (or rewrite the cache entry).
    if (prev && JSON.stringify(prev) === JSON.stringify(members)) return
    const next = new Map(memberState)
    next.set(k, members)
    memberState = next
    try {
        window.localStorage.setItem(cacheKey(k), JSON.stringify({ v: CACHE_VERSION, members } satisfies MembersCache))
    } catch {
        // Best-effort (quota, private mode) — cold opens just fetch.
    }
    emitMembers()
}

/**
 * Seed module state from the persisted cache. Render-safe on purpose: it
 * swaps the snapshot WITHOUT notifying listeners, so useSpaceMembers can call
 * it during render and the pane's very first frame already resolves names.
 * Idempotent once state exists.
 */
function hydrateMembers(k: string): void {
    if (memberState.has(k)) return
    try {
        const raw = window.localStorage.getItem(cacheKey(k))
        if (!raw) return
        const cached = JSON.parse(raw) as MembersCache
        if (cached.v !== CACHE_VERSION || !Array.isArray(cached.members)) return
        membersCacheOnly.add(k)
        const next = new Map(memberState)
        next.set(k, cached.members)
        memberState = next
    } catch {
        // A corrupt entry resolves nothing; the fetch rebuilds it.
    }
}

const membersDirty = new Set<string>()

async function loadMembers(orgId: string, spaceId: string, force = false): Promise<void> {
    // A composer mounted outside a space pane has no refs — nothing to ask for.
    if (!orgId || !spaceId) return
    const k = key(orgId, spaceId)
    if (membersLoading.has(k)) { if (force) membersDirty.add(k); return }
    membersLoading.add(k)
    try {
        const res = await window.ipc.invoke('spaces:listMembers', { orgId, spaceId })
        membersCacheOnly.delete(k)
        lastLoadedAt.set(k, Date.now())
        if (!membersDirty.has(k)) setMembers(k, res.members)
    } catch {
        // org unreachable — cached names (or ids) stand until a retry.
    } finally {
        membersLoading.delete(k)
        if (membersDirty.delete(k)) void loadMembers(orgId, spaceId)
    }
}

/**
 * Warm a space's roster before it opens (the sidebar calls this on hover,
 * beside prefetchStream): hydrate the cached copy and start the refresh, so
 * the click that follows finds every name already in.
 */
export function prefetchMembers(orgId: string, spaceId: string): void {
    const k = key(orgId, spaceId)
    hydrateMembers(k)
    if (!memberState.has(k) || membersCacheOnly.has(k)) void loadMembers(orgId, spaceId)
}

/**
 * Refetch on live activity. The pane's tick fires on EVERY event (and on
 * resubscribe), so this throttles: membership changes ride the next quiet
 * moment, not every message in a burst. `force` skips the throttle for a
 * change this member just made (Add people), which must show at once.
 */
export function refreshMembers(orgId: string, spaceId: string, opts: { force?: boolean } = {}): void {
    const k = key(orgId, spaceId)
    const due = (at: number | undefined) => opts.force || Date.now() - (at ?? 0) >= REFRESH_MIN_MS
    if (due(lastLoadedAt.get(k))) void loadMembers(orgId, spaceId, opts.force)
    // Membership changes in any space change who is in the org's directory too.
    if (due(lastLoadedAt.get(orgKey(orgId)))) void loadOrgRoster(orgId, [])
}

/** Refetch the org roster now: a change this member just made (a new agent) must show in the pickers at once. */
export function refreshOrgRoster(orgId: string): void {
    void loadOrgRoster(orgId, [])
}

/** The union of whatever per-space rosters are already in, A–Z. */
function unionOfRosters(orgId: string, spaceIds: readonly string[]): spaces.Member[] {
    const byId = new Map<string, spaces.Member>()
    for (const id of spaceIds) for (const m of memberState.get(key(orgId, id)) ?? []) if (!byId.has(m.id)) byId.set(m.id, m)
    return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName))
}

async function loadOrgRoster(orgId: string, spaceIds: readonly string[]): Promise<void> {
    if (!orgId) return
    const k = orgKey(orgId)
    if (membersLoading.has(k)) return
    membersLoading.add(k)
    try {
        const res = await window.ipc.invoke('spaces:listOrgMembers', { orgId })
        membersCacheOnly.delete(k)
        lastLoadedAt.set(k, Date.now())
        if (!membersDirty.has(k)) setMembers(k, res.members)
        if (res.online) setAgentsOnline(orgId, res.online)
        if (!membersDirty.has(k)) setPeopleOnline(orgId, res.onlinePeople ?? [])
    } catch {
        // Org unreachable, or an older org without the route: the per-space
        // rosters the app has already fetched stand in for the directory.
        if (!memberState.has(k) || membersCacheOnly.has(k)) setMembers(k, unionOfRosters(orgId, spaceIds))
    } finally {
        membersLoading.delete(k)
        if (membersDirty.delete(k)) void loadOrgRoster(orgId, spaceIds)
    }
}

// Update every loaded roster without adding someone to a space they never joined
// (2026-10-22, profile_updated). In-flight reads are retried to avoid stale rollback.
export function applyProfileUpdate(orgId: string, member: spaces.Member): void {
    for (const k of membersLoading) {
        if (k === orgKey(orgId) || k.startsWith(`${orgId}/`)) membersDirty.add(k)
    }
    let standingChanged = false
    // A visitor's first post makes them (harbor spec §5 Public spaces, 2026-12-25): they come with no
    // roster change, so the org's list takes them here, or their message would show an id for a name.
    const org = memberState.get(orgKey(orgId))
    if (member.visitor && org && !org.some(m => m.id === member.id)) setMembers(orgKey(orgId), [...org, member])
    for (const [k, members] of memberState) {
        if (k !== orgKey(orgId) && !k.startsWith(`${orgId}/`)) continue
        const known = members.find(m => m.id === member.id)
        if (!known) continue
        if ((known.guest === true) !== (member.guest === true)) standingChanged = true
        setMembers(k, members.map(m => m.id === member.id ? member : m))
    }
    // A guest sees only the people in their spaces (harbor spec §4 Guests, 2026-12-10), so when
    // someone becomes one or stops being one, who this client may list can change: read it again.
    if (standingChanged) refreshOrgRoster(orgId)
}

function subscribeMembers(l: () => void): () => void {
    listeners.add(l)
    return () => {
        listeners.delete(l)
    }
}

/** The space's roster: cached names in the first frame, refreshed behind. */
export function useSpaceMembers(orgId: string, spaceId: string): spaces.Member[] {
    // Before the snapshot read, not in an effect: a revisited space must
    // resolve names in its FIRST frame, beside the stream's cached tail.
    hydrateMembers(key(orgId, spaceId))
    const state = useSyncExternalStore(subscribeMembers, () => memberState)
    useEffect(() => {
        void loadMembers(orgId, spaceId)
    }, [orgId, spaceId])
    return state.get(key(orgId, spaceId)) ?? EMPTY_MEMBERS
}

/**
 * Your own display name on an org — the sidebar's self-DM row shows it the
 * way Slack does ("<name>  you"). Read from the org roster (cached, then
 * refreshed); null until it lands.
 */
export function useSelfDisplayName(orgId: string, memberId: string, spaceIds: readonly string[]): string | null {
    const roster = useOrgRoster(orgId, spaceIds)
    return roster.find((m) => m.id === memberId)?.displayName ?? null
}

/**
 * Everyone on this org, people and agents, A–Z (GET /v1/members: the whole
 * org since 2026-09-29, Slack's workspace-wide member list; it was the
 * people you share a space with before) — who a DM can be opened with, who
 * Add people offers, who a mention can name. Cached per org
 * like the per-space rosters, so the picker's first frame is already full;
 * refreshed on mount and, throttled, on live activity (refreshMembers).
 * `spaceIds` only feeds the fallback for an org that does not serve the route.
 */
export function useOrgRoster(orgId: string, spaceIds: readonly string[]): spaces.Member[] {
    const idsKey = spaceIds.join('|')
    hydrateMembers(orgKey(orgId))
    const state = useSyncExternalStore(subscribeMembers, () => memberState)
    useEffect(() => {
        void loadOrgRoster(orgId, spaceIds)
        // The joined key IS the dependency — the array identity changes every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orgId, idsKey])
    return state.get(orgKey(orgId)) ?? EMPTY_MEMBERS
}

/**
 * The rosters of several spaces of one org at once (the Agents page asks which
 * of your spaces each agent is in, 2026-10-21). Same store and cache-then-
 * refresh contract as useSpaceMembers; spaces not loaded yet map to [].
 */
export function useSpaceRosters(orgId: string, spaceIds: readonly string[]): ReadonlyMap<string, spaces.Member[]> {
    const idsKey = spaceIds.join('|')
    for (const id of spaceIds) hydrateMembers(key(orgId, id))
    const state = useSyncExternalStore(subscribeMembers, () => memberState)
    useEffect(() => {
        for (const id of spaceIds) prefetchMembers(orgId, id)
        // The joined key IS the dependency — the array identity changes every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orgId, idsKey])
    return useMemo(() => {
        const out = new Map<string, spaces.Member[]>()
        for (const id of spaceIds) out.set(id, state.get(key(orgId, id)) ?? EMPTY_MEMBERS)
        return out
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state, orgId, idsKey])
}

/**
 * The org roster for EVERY org at once (the assistant composer's @ menu lists
 * people across orgs). Same store, same cache-then-refresh contract as
 * useOrgRoster; one hook call for a variable number of orgs. Keyed on the
 * org ids, so a new org signs in and its roster follows without a remount.
 */
export function useOrgRosters(orgs: ReadonlyArray<{ id: string; spaceIds: readonly string[] }>): ReadonlyMap<string, spaces.Member[]> {
    const orgsKey = orgs.map((o) => `${o.id}:${o.spaceIds.join('|')}`).join(';')
    for (const org of orgs) hydrateMembers(orgKey(org.id))
    const state = useSyncExternalStore(subscribeMembers, () => memberState)
    useEffect(() => {
        for (const org of orgs) void loadOrgRoster(org.id, org.spaceIds)
        // The joined key IS the dependency — the array identity changes every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orgsKey])
    // Identity-stable while nothing changed: callers memo on the map.
    return useMemo(() => {
        const out = new Map<string, spaces.Member[]>()
        for (const org of orgs) out.set(org.id, state.get(orgKey(org.id)) ?? EMPTY_MEMBERS)
        return out
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state, orgsKey])
}

// --- which agents are connected (local agents, 2026-10-28) ---
// The roster's `online` is the snapshot, `agent_presence` frames keep it
// fresh. Only agents whose connector holds their own key have presence; an
// org that predates it says nothing, and then nothing is shown as offline.

let onlineState: ReadonlyMap<string, ReadonlySet<string>> = new Map()
const onlineListeners = new Set<() => void>()

function setAgentsOnline(orgId: string, ids: readonly string[]): void {
    onlineState = new Map(onlineState).set(orgId, new Set(ids))
    for (const l of onlineListeners) l()
}

/** An `agent_presence` frame: one agent connected or left. */
export function applyAgentPresence(orgId: string, agentId: string, online: boolean): void {
    const next = new Set(onlineState.get(orgId) ?? [])
    if (online) next.add(agentId)
    else next.delete(agentId)
    setAgentsOnline(orgId, [...next])
}

/** The org's connected agents, or null when its server doesn't say. */
export function useAgentsOnline(orgId: string): ReadonlySet<string> | null {
    const state = useSyncExternalStore(
        (l) => {
            onlineListeners.add(l)
            return () => onlineListeners.delete(l)
        },
        () => onlineState,
    )
    return state.get(orgId) ?? null
}

/** Whether a local agent is offline: its owner's computer isn't running it now. False when unknown. */
export function isAgentOffline(member: Pick<spaces.Member, 'id' | 'kind' | 'agentConnection'>, online: ReadonlySet<string> | null): boolean {
    return member.kind === 'agent' && member.agentConnection === 'local' && online !== null && !online.has(member.id)
}

// Human online dots use org connections, independent of the space being viewed (2026-11-04).
let peopleOnlineState: ReadonlyMap<string, ReadonlySet<string>> = new Map()
const peopleOnlineListeners = new Set<() => void>()
const EMPTY_ONLINE: ReadonlySet<string> = new Set()

function setPeopleOnline(orgId: string, ids: readonly string[]): void {
    peopleOnlineState = new Map(peopleOnlineState).set(orgId, new Set(ids))
    for (const listener of peopleOnlineListeners) listener()
}

export function applyMemberPresence(orgId: string, memberId: string, online: boolean): void {
    if (membersLoading.has(orgKey(orgId))) membersDirty.add(orgKey(orgId))
    const next = new Set(peopleOnlineState.get(orgId) ?? [])
    if (online) next.add(memberId)
    else next.delete(memberId)
    setPeopleOnline(orgId, [...next])
}

export function usePeopleOnline(orgId: string): ReadonlySet<string> {
    const state = useSyncExternalStore(
        (listener) => {
            peopleOnlineListeners.add(listener)
            return () => peopleOnlineListeners.delete(listener)
        },
        () => peopleOnlineState,
    )
    return state.get(orgId) ?? EMPTY_ONLINE
}
