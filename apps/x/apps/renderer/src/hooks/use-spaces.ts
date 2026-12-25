import { startActivityReporter } from '@/lib/spaces-availability-activity'
import { HOME_LABEL, hasHome, memberLabel } from '@/lib/spaces-direct'
import { setSpaceArchived, setSpacePreview } from '@/lib/spaces-access'
import { invalidateSpaceDirectory, updateDirectoryMembership, loadSpaceDirectory, getDirectorySpace } from '@/hooks/use-space-directory'
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { applyMemberPresence, applyAgentPresence, applyProfileUpdate, refreshOrgRoster } from '@/hooks/use-space-members'
import { refreshOrgSettings } from '@/hooks/use-org-settings'
import { SPACES_ENABLED } from '@/lib/feature-flags'
import { getSpaceReadState, loadUnread, dropSpaceReadState } from '@/lib/spaces-read-state'
import { applyFeedEvent, type FeedPart, type SpaceEvent } from '@/lib/spaces-feed-events'

export interface OrgWithSpaces extends spaces.SpacesOrgSummary {
    /** Shared spaces — what every "the spaces" surface renders. */
    spaces: spaces.Space[]
    /**
     * Direct messages (kind 'direct'), kept apart so no space consumer ever
     * lists one by accident; the sidebar groups them by participant kind.
     */
    directs: spaces.Space[]
    /** DM space id → the other participant's current display name (resolved from the DM's own roster). */
    directLabels: Record<string, string>
    /** The org is a group chat — one space, no DMs, the same for every member (2026-10-07). Absent from older servers. */
    directKinds?: Record<string, spaces.Member['kind']>
    groupChat?: boolean
    /** Set when the org could not be reached — the sidebar's "org unreachable" state. */
    error?: string
    /**
     * Set when a refresh failed but an earlier listing is still shown: the
     * view keeps it under a "Reconnecting…" banner and retries on its own
     * (2026-11-19, the app-switch "unreachable" screen: one failed fetch after
     * a long background — expired token, stale socket — blanked the view).
     */
    reconnecting?: string
}

/** A space by id, shared or direct. */
export function findSpace(org: OrgWithSpaces, spaceId: string | undefined): spaces.Space | undefined {
    if (!spaceId) return undefined
    return org.spaces.find((s) => s.id === spaceId) ?? org.directs.find((s) => s.id === spaceId)
}

// ---------------------------------------------------------------------------
// Orgs store — one fetch shared by the sidebar's SPACES section and the space
// view (both render the same org/space list; one source keeps them in step).
// ---------------------------------------------------------------------------

interface OrgsState {
    orgs: OrgWithSpaces[]
    loading: boolean
}

let orgsState: OrgsState = { orgs: [], loading: true }
const orgsListeners = new Set<() => void>()
let orgsInflight: Promise<void> | null = null
let orgsFetchedOnce = false
/** A refresh asked for while one is in flight: run once more when it settles (the in-flight one may predate the reason). */
let orgsDirty = false
let membershipRevision = 0
let orgsRefreshedAt = 0
/** Spaces whose live subscription has been acknowledged once in this process — a later `subscribed` is a reconnect. */
const subscribedOnce = new Set<string>()

function emitOrgs(): void {
    for (const listener of orgsListeners) listener()
}

export function refreshSpacesOrgs(): Promise<void> {
    if (orgsInflight) {
        orgsDirty = true
        return orgsInflight
    }
    const revision = membershipRevision
    orgsInflight = (async () => {
        try {
            const { orgs: records } = await window.ipc.invoke('spaces:listOrgs', null)
            const withSpaces = await Promise.all(
                records.map(async (org): Promise<OrgWithSpaces> => {
                    const previous = orgsState.orgs.find((o) => o.id === org.id)
                    try {
                        const { spaces: list, groupChat } = await window.ipc.invoke('spaces:listSpaces', { orgId: org.id, includeDirect: true, includeHome: true })
                        const shared = list.filter((s) => s.kind !== 'direct')
                        let directs = list.filter((s) => s.kind === 'direct')
                        // A DM is labelled by the other person's CURRENT name — its
                        // stored name is a placeholder. The DM's own two-member
                        // roster is the lookup (one exact fetch per DM, no
                        // dependency on the org roster's cache state).
                        const directLabels: Record<string, string> = {}
                        const directKinds: Record<string, spaces.Member['kind']> = {}
                        const hidden = new Set<string>()
                        await Promise.all(directs.map(async (dm) => {
                            // One participant = your self-DM; its roster is you.
                            const self = (dm.participants ?? []).length === 1 && dm.participants![0] === org.memberId
                            const who = self ? org.memberId : (dm.participants ?? []).find((id) => id !== org.memberId)
                            if (!who) return
                            const previousKind = previous?.directKinds?.[dm.id]
                            if (previousKind) directKinds[dm.id] = previousKind
                            try {
                                const { members } = await window.ipc.invoke('spaces:listMembers', { orgId: org.id, spaceId: dm.id })
                                const other = members.find((m) => m.id === who)
                                if (other) directKinds[dm.id] = other.kind
                                const name = other ? memberLabel(other) : who
                                // Your Home is its own space (2026-12-25, harbor spec §8 Your Rowboat on the server), shown only
                                // while your Rowboat is on: turned off it is kept on the server and listed nowhere here.
                                if (dm.home && !hasHome(other)) hidden.add(dm.id)
                                directLabels[dm.id] = dm.home ? HOME_LABEL : self ? `${name} (you)` : name
                            } catch {
                                directLabels[dm.id] = previous?.directLabels[dm.id] ?? (dm.home ? HOME_LABEL : self ? 'You' : who)
                            }
                        }))
                        directs = directs.filter((dm) => !hidden.has(dm.id))
                        return { ...org, spaces: shared, directs, directLabels, directKinds, ...(groupChat !== undefined ? { groupChat } : {}) }
                    } catch (err) {
                        const message = err instanceof Error ? err.message : String(err)
                        // Keep what we already showed; only a first load with nothing to show is "unreachable".
                        if (previous && !previous.error) return { ...previous, ...org, reconnecting: message }
                        return { ...org, spaces: [], directs: [], directLabels: {}, error: message }
                    }
                }),
            )
            if (revision !== membershipRevision) { orgsDirty = true; return }
            for (const org of withSpaces) {
                if (org.error || org.reconnecting) continue
                const current = new Set([...org.spaces, ...org.directs].map(s => s.id))
                const previous = orgsState.orgs.find(o => o.id === org.id)
                for (const old of [...(previous?.spaces ?? []), ...(previous?.directs ?? [])]) {
                    if (!current.has(old.id)) {
                        setSpacePreview(org.id, old.id, true)
                        dropSpaceReadState(org.id, old.id)
                        updateDirectoryMembership(org.id, old, false)
                    }
                }
                for (const id of current) setSpacePreview(org.id, id, false)
                for (const space of org.spaces) setSpaceArchived(org.id, space.id, space.archived === true)
            }
            orgsState = { orgs: withSpaces, loading: false }
            orgsRefreshedAt = Date.now()
            // The org-owned read state rides the same moment: one snapshot per
            // reachable org, folded live from here on (spaces-read-state).
            for (const org of withSpaces) if (!org.error && !org.reconnecting) void loadUnread(org.id, org.memberId)
        } catch (err) {
            // The server list itself failed: keep the listing, flag it, retry.
            const message = err instanceof Error ? err.message : String(err)
            orgsState = { orgs: orgsState.orgs.map((o) => (o.error ? o : { ...o, reconnecting: message })), loading: false }
        } finally {
            orgsFetchedOnce = true
            orgsInflight = null
            emitOrgs()
            syncFeedSubscriptions()
            scheduleOrgsRetry()
            if (orgsDirty) {
                orgsDirty = false
                void refreshSpacesOrgs()
            }
        }
    })()
    return orgsInflight
}

/**
 * While any server is unreachable or reconnecting, retry on our own with
 * backoff (2s doubling to 30s) instead of waiting for the next focus or a
 * Retry click (2026-11-19). A success resets the backoff.
 */
const RETRY_BASE_MS = 2_000
const RETRY_MAX_MS = 30_000
let retryDelayMs = RETRY_BASE_MS
let retryTimer: ReturnType<typeof setTimeout> | null = null
function scheduleOrgsRetry(): void {
    const failing = orgsState.orgs.some((o) => o.error || o.reconnecting)
    if (!failing) {
        retryDelayMs = RETRY_BASE_MS
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
        return
    }
    if (retryTimer) return
    retryTimer = setTimeout(() => {
        retryTimer = null
        void refreshSpacesOrgs()
    }, retryDelayMs)
    retryDelayMs = Math.min(retryDelayMs * 2, RETRY_MAX_MS)
}

/**
 * The listing is how we learn about spaces and DMs we were put in: the
 * `space_added` frame that announces one is ephemeral, and if the socket
 * was down at that moment nothing ever repeats it (2026-09-11). So the
 * listing is refetched at every moment we may have been dark — a reconnect
 * (a re-acknowledged subscription), the window regaining focus — unless it
 * was fetched moments ago.
 */
const LISTING_FRESH_MS = 5_000
let listingResyncTimer: ReturnType<typeof setTimeout> | null = null
function resyncListing(): void {
    if (Date.now() - orgsRefreshedAt < LISTING_FRESH_MS) return
    if (listingResyncTimer) return
    // A reconnect re-acknowledges every space in a burst: one refetch, not one per space.
    listingResyncTimer = setTimeout(() => {
        listingResyncTimer = null
        void refreshSpacesOrgs()
        // Profile frames are ephemeral too; focus/reconnect repairs missed changes (2026-10-22).
        for (const org of orgsState.orgs) refreshOrgRoster(org.id)
    }, 300)
}

// ---------------------------------------------------------------------------
// Account state — is there a Rowboat session, and is the app signed in on it?
// The Spaces doors key off this: no session → "Sign in with Rowboat" first.
// ---------------------------------------------------------------------------

type AccountState = { hasSession: boolean; appSignedIn: boolean }
let accountState: AccountState | null = null
const accountListeners = new Set<() => void>()
let accountFetched = false

/** Re-read the account state — after the Spaces door's own sign-in, which broadcasts no app-level event. */
export function refreshSpacesAccountState(): void {
    refreshAccountState()
}

function refreshAccountState(): void {
    void window.ipc.invoke('spaces:accountState', null)
        .then((state) => {
            accountState = state
            for (const l of accountListeners) l()
        })
        .catch(() => {})
}

/** Null while unknown (first read in flight). */
export function useSpacesAccountState(): AccountState | null {
    const subscribe = useCallback((listener: () => void) => {
        accountListeners.add(listener)
        if (!accountFetched) {
            accountFetched = true
            wireFeedBus()
            refreshAccountState()
        }
        return () => {
            accountListeners.delete(listener)
        }
    }, [])
    return useSyncExternalStore(subscribe, () => accountState, () => accountState)
}

let stopActivity: (() => void) | undefined

export function subscribeOrgs(listener: () => void): () => void {
    orgsListeners.add(listener)
    if (SPACES_ENABLED && !stopActivity) stopActivity = startActivityReporter(() => orgsState.orgs.map(org => org.id), (orgId, active) => { void window.ipc.invoke('spaces:activity', { orgId, active }).catch(() => {}) })
    // With Spaces dark, passive subscribers (e.g. the App title crumb) must
    // not trigger the lazy fetch — the store just stays empty.
    if (SPACES_ENABLED && !orgsFetchedOnce && !orgsInflight) void refreshSpacesOrgs()
    return () => {
        orgsListeners.delete(listener)
        if (!orgsListeners.size) { stopActivity?.(); stopActivity = undefined }
    }
}

/**
 * Open (creating on first use) your notes-to-self DM on an org and return its
 * space id. The sidebar shows the "You" row before the space exists — the org
 * makes it the first time you click.
 */
export async function openSelfDirect(orgId: string, memberId: string): Promise<string> {
    const { space } = await window.ipc.invoke('spaces:openDirect', { orgId, memberId })
    await refreshSpacesOrgs()
    return space.id
}

/** Non-React read of the orgs store. */
export function getSpacesOrgs(): OrgWithSpaces[] {
    return orgsState.orgs
}

/** The orgs this install is signed into, each with its live space list. */
export function useSpacesOrgs(): { orgs: OrgWithSpaces[]; loading: boolean; refresh: () => Promise<void> } {
    const state = useSyncExternalStore(subscribeOrgs, () => orgsState)
    const refresh = useCallback(() => refreshSpacesOrgs(), [])
    return { orgs: state.orgs, loading: state.loading, refresh }
}

const EMPTY_NAMES: ReadonlyMap<string, string> = new Map()

/**
 * Space id → current name on one org (shared spaces by name, DMs by the
 * other person's), for the plain-text face of a space token — titles,
 * quotes, excerpts. Identity-stable while no name changed: a listing refresh
 * rebuilds the org objects, and every message row memoizes on this map.
 */
export function useSpaceNames(orgId: string): ReadonlyMap<string, string> {
    const { orgs } = useSpacesOrgs()
    const org = orgs.find((o) => o.id === orgId)
    const signature = org
        ? [...org.spaces.map((s) => `${s.id}\u0000${s.name}`), ...org.directs.map((d) => `${d.id}\u0000${org.directLabels[d.id] ?? d.name}`)].join('\n')
        : ''
    return useMemo(() => {
        if (!org) return EMPTY_NAMES
        const out = new Map<string, string>()
        for (const s of org.spaces) out.set(s.id, s.name)
        for (const d of org.directs) out.set(d.id, org.directLabels[d.id] ?? d.name)
        return out
        // The signature IS the dependency — org identity changes on every refresh.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [signature])
}

// ---------------------------------------------------------------------------
// Live subscriptions — ref-counted per space so the sidebar (which watches
// every space for unread counts) and an open space pane share one socket
// subscription in main.
// ---------------------------------------------------------------------------

const liveRefs = new Map<string, number>()
const liveHeads = new Map<string, number>()

function liveKey(orgId: string, spaceId: string): string {
    return `${orgId}/${spaceId}`
}

export function acquireSpaceLive(orgId: string, spaceId: string): () => void {
    const key = liveKey(orgId, spaceId)
    const count = liveRefs.get(key) ?? 0
    liveRefs.set(key, count + 1)
    if (count === 0) {
        // Resume from the head we already hold (the unread snapshot's), so the
        // gap between our last read and going live is replayed rather than
        // lost; unknown = live-only, and the socket layer then learns its
        // resume point from the server's acknowledgement.
        const head = liveHeads.get(key) ?? getSpaceReadState(orgId, spaceId)?.head
        void window.ipc.invoke('spaces:subscribeSpace', { orgId, spaceId, ...(head ? { afterOffset: head } : {}) }).catch(() => {
            // org unreachable — REST fetches surface the error state
        })
    }
    let released = false
    return () => {
        if (released) return
        released = true
        const current = liveRefs.get(key) ?? 0
        if (current <= 1) {
            liveRefs.delete(key)
            void window.ipc.invoke('spaces:unsubscribeSpace', { orgId, spaceId }).catch(() => {})
        } else {
            liveRefs.set(key, current - 1)
        }
    }
}

/**
 * Live frames for one space. Subscribes main's per-org socket to the space
 * (live-only; initial data comes from REST) and filters the broadcast feed.
 */
export function useSpaceLive(
    orgId: string | null,
    spaceId: string | null,
    onFrame: (frame: spaces.ServerFrame) => void,
): void {
    const handlerRef = useRef(onFrame)
    useEffect(() => {
        handlerRef.current = onFrame
    })

    useEffect(() => {
        if (!orgId || !spaceId) return
        let cancelled = false
        const release = acquireSpaceLive(orgId, spaceId)
        const unsubscribe = subscribeSpacesFeed((event) => {
            if (cancelled || event.orgId !== orgId || !('frame' in event)) return
            const frame = event.frame
            if ('spaceId' in frame && frame.spaceId === spaceId) handlerRef.current(frame)
        })
        return () => {
            cancelled = true
            unsubscribe()
            release()
        }
    }, [orgId, spaceId])
}

// ---------------------------------------------------------------------------
// Feed store — topics + recent change-sets per space, refreshed on durable
// events. Feeds both the space pane and the sidebar's unread counts.
// ---------------------------------------------------------------------------

export interface SpaceFeedData {
    /** Listing entries — each topic carries its immutable first message. */
    topics: spaces.TopicListing[]
    changeSets: spaces.ChangeSet[]
    loaded: boolean
}

const EMPTY_FEED: SpaceFeedData = { topics: [], changeSets: [], loaded: false }

let feedState: ReadonlyMap<string, SpaceFeedData> = new Map()
const feedListeners = new Set<() => void>()
const feedInflight = new Map<string, Promise<void>>()
const feedReleases = new Map<string, () => void>()
let feedBusWired = false

function emitFeed(): void {
    for (const listener of feedListeners) listener()
}

/** Parts asked for while a fetch was in flight: fetched once more when it settles (it may predate the reason). */
const feedDirty = new Map<string, Set<FeedPart>>()
const feedRefreshedAt = new Map<string, number>()
const ALL_PARTS: readonly FeedPart[] = ['topics', 'history']

/**
 * True while a feed fetch is in flight or one landed moments ago — the
 * "already covered" test that keeps the boot-time `subscribed` resync from
 * double-fetching what the store just loaded.
 */
export function feedSyncedRecently(orgId: string, spaceId: string, withinMs = 5_000): boolean {
    const key = liveKey(orgId, spaceId)
    return feedInflight.has(key) || Date.now() - (feedRefreshedAt.get(key) ?? 0) < withinMs
}

/**
 * Fetch a space's feed: both parts by default, or just the ones a live event
 * left stale (2026-12-08: replies and topic rows fold in place, so an event
 * refetches only what it cannot patch; lib/spaces-feed-events).
 */
export function refreshSpaceFeed(orgId: string, spaceId: string, parts: readonly FeedPart[] = ALL_PARTS): Promise<void> {
    const key = liveKey(orgId, spaceId)
    const inflight = feedInflight.get(key)
    if (inflight) {
        // An event landed mid-fetch: run once more when this one settles.
        const dirty = feedDirty.get(key) ?? new Set<FeedPart>()
        for (const part of parts) dirty.add(part)
        feedDirty.set(key, dirty)
        return inflight
    }
    // Nothing loaded yet: a partial fetch would mark an empty half as loaded.
    const wanted = new Set<FeedPart>(feedState.get(key)?.loaded ? parts : ALL_PARTS)
    const promise = (async () => {
        try {
            const [topicsRes, historyRes] = await Promise.all([
                // Archived topics ride along: the rail's Archived tab and the
                // thread chip under a parent message both need them; every
                // other consumer filters on t.archived itself.
                wanted.has('topics') ? window.ipc.invoke('spaces:listTopics', { orgId, spaceId, includeArchived: true }) : null,
                wanted.has('history') ? window.ipc.invoke('spaces:assetHistory', { orgId, spaceId, limit: 60 }) : null,
            ])
            const previous = feedState.get(key) ?? EMPTY_FEED
            const next = new Map(feedState)
            next.set(key, {
                topics: topicsRes ? topicsRes.topics : previous.topics,
                changeSets: historyRes ? historyRes.changeSets : previous.changeSets,
                loaded: true,
            })
            feedState = next
            feedRefreshedAt.set(key, Date.now())
            emitFeed()
        } catch {
            // org unreachable; panes show their own error states
        } finally {
            feedInflight.delete(key)
            const dirty = feedDirty.get(key)
            feedDirty.delete(key)
            if (dirty?.size) void refreshSpaceFeed(orgId, spaceId, [...dirty])
        }
    })()
    feedInflight.set(key, promise)
    return promise
}

/**
 * Fold one live event into a loaded feed, and schedule whatever it could not
 * patch. A patch that lands while a topics fetch is in flight also asks for
 * the topics again: that response may have been read before the event.
 */
function applyFeedFrame(orgId: string, spaceId: string, event: SpaceEvent): void {
    const key = liveKey(orgId, spaceId)
    const feed = feedState.get(key)
    if (!feed?.loaded) {
        // The first load is on its way; it may have been read before this event.
        if (feedInflight.has(key)) void refreshSpaceFeed(orgId, spaceId)
        return
    }
    const { topics, refetch } = applyFeedEvent(feed.topics, event)
    if (topics) {
        const next = new Map(feedState)
        next.set(key, { ...feed, topics })
        feedState = next
        emitFeed()
        if (feedInflight.has(key)) refetch.push('topics')
    }
    if (refetch.length > 0 && liveRefs.has(key)) scheduleFeedRefresh(orgId, spaceId, refetch)
}

const feedRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const feedRefreshPending = new Map<string, Set<FeedPart>>()

/**
 * Is this `subscribed` frame a reconnect — the space's subscription had been
 * acknowledged before in this process? Every store that sees the frame asks
 * the same question, in whatever order the bus calls them, so the answer is
 * memoised on the frame itself and the record is made exactly once.
 */
const reconnectAnswers = new WeakMap<object, boolean>()
export function isReconnect(orgId: string, spaceId: string, frame: object): boolean {
    const memo = reconnectAnswers.get(frame)
    if (memo !== undefined) return memo
    const key = liveKey(orgId, spaceId)
    const again = subscribedOnce.has(key)
    subscribedOnce.add(key)
    reconnectAnswers.set(frame, again)
    return again
}

function wireFeedBus(): void {
    if (feedBusWired) return
    feedBusWired = true
    if (typeof window !== 'undefined') {
        window.addEventListener('focus', resyncListing)
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') resyncListing()
        })
        // A Rowboat sign-in or sign-out changes which managed orgs we hold
        // (one session, two uses): refetch the listing outright — the
        // freshness window is for reconnects, not for this.
        window.ipc.on('oauth:didConnect', (event) => {
            if (event.provider !== 'rowboat') return
            orgsRefreshedAt = 0
            refreshAccountState()
            void refreshSpacesOrgs()
        })
    }
    subscribeSpacesFeed((event) => {
        if (!('frame' in event)) return
        const frame = event.frame
        if (frame.kind === 'event' || frame.kind === 'subscribed') {
            const key = liveKey(event.orgId, frame.spaceId)
            liveHeads.set(key, Math.max(liveHeads.get(key) ?? 0, frame.kind === 'event' ? frame.offset : frame.fromOffset))
        }
        if (frame.kind === 'subscribed') {
            // A re-acknowledged subscription = the socket was down: anything
            // we were put in meanwhile was announced to nobody.
            if (isReconnect(event.orgId, frame.spaceId, frame)) { resyncListing(); void loadSpaceDirectory(event.orgId) }
            return
        }
        if (frame.kind === 'space_removed') {
            membershipRevision += 1
            setSpacePreview(event.orgId, frame.spaceId, true)
            dropSpaceReadState(event.orgId, frame.spaceId)
            const old = orgsState.orgs.find(o => o.id === event.orgId)?.spaces.find(s => s.id === frame.spaceId) ?? getDirectorySpace(event.orgId, frame.spaceId)?.space
            if (old) updateDirectoryMembership(event.orgId, old, false)
            else invalidateSpaceDirectory(event.orgId)
            orgsState = { ...orgsState, orgs: orgsState.orgs.map(o => o.id !== event.orgId ? o : {
                ...o, spaces: o.spaces.filter(s => s.id !== frame.spaceId), directs: o.directs.filter(s => s.id !== frame.spaceId),
            }) }
            emitOrgs()
            syncFeedSubscriptions()
            void (async () => {
                await window.ipc.invoke('spaces:unsubscribeSpace', { orgId: event.orgId, spaceId: frame.spaceId })
                await loadSpaceDirectory(event.orgId)
                if (getDirectorySpace(event.orgId, frame.spaceId) && liveRefs.has(liveKey(event.orgId, frame.spaceId))) {
                    await window.ipc.invoke('spaces:subscribeSpace', { orgId: event.orgId, spaceId: frame.spaceId, afterOffset: liveHeads.get(liveKey(event.orgId, frame.spaceId)) })
                }
            })().catch(() => {})
            void refreshSpacesOrgs()
            return
        }
        if (frame.kind === 'member_presence') {
            applyMemberPresence(event.orgId, frame.memberId, frame.online)
            return
        }
        if (frame.kind === 'agent_presence') {
            applyAgentPresence(event.orgId, frame.agentId, frame.online)
            return
        }
        if (frame.kind === 'profile_updated') {
            applyProfileUpdate(event.orgId, frame.member)
            void refreshSpacesOrgs()
            return
        }
        if (frame.kind === 'invite_policy_changed') {
            void refreshOrgSettings(event.orgId)
            return
        }
        if (frame.kind === 'space_directory_changed') {
            invalidateSpaceDirectory(event.orgId)
            void loadSpaceDirectory(event.orgId)
            return
        }
        if (frame.kind === 'space_added') {
            membershipRevision += 1
            setSpacePreview(event.orgId, frame.spaceId, false)
            invalidateSpaceDirectory(event.orgId)
            void loadSpaceDirectory(event.orgId)
            // Someone opened a DM with us. The listing is how we learn its
            // label and start watching it — no per-space subscription can
            // exist for a space we did not know about.
            void refreshSpacesOrgs()
            return
        }
        if (frame.kind !== 'event') return
        // A rename lands as a durable event on the space's log — refresh the
        // org listing so the sidebar label follows on every device.
        // Archived or back (harbor #1186, 2026-10-14): the event carries the
        // row, so the sidebar and the space's write lock move before the refetch.
        // A default flag or a visibility change (2026-10-19) carries the row the same way, as does the space agent's switch (2026-12-02).
        if (frame.event.type === 'space_archived' || frame.event.type === 'space_unarchived' || frame.event.type === 'space_default_changed' || frame.event.type === 'space_visibility_changed' || frame.event.type === 'space_agent_changed'
            // Made autonomous or regular, or given another DRI (2026-12-02): the same row, carried the same way.
            || frame.event.type === 'space_autonomy_changed'
            // Told which space it reports to, or to report to none (2026-12-18): the same row again.
            || frame.event.type === 'space_reports_to_changed') {
            const updated = frame.event.space
            setSpaceArchived(event.orgId, updated.id, updated.archived === true)
            orgsState = { ...orgsState, orgs: orgsState.orgs.map(o => o.id !== event.orgId ? o : {
                ...o, spaces: o.spaces.map(s => s.id === updated.id ? updated : s),
            }) }
            emitOrgs()
            void refreshSpacesOrgs()
            invalidateSpaceDirectory(event.orgId)
            void loadSpaceDirectory(event.orgId)
        }
        if (frame.event.type === 'space_renamed') {
            void refreshSpacesOrgs()
            invalidateSpaceDirectory(event.orgId)
            void loadSpaceDirectory(event.orgId)
        }
        applyFeedFrame(event.orgId, frame.spaceId, frame.event)
    })
}

/**
 * Trailing debounce: a burst of events that each need a fetch (a reaction
 * volley on a topic's root, a run of file saves) lands as ONE fetch of the
 * parts they asked for, not one per event.
 */
function scheduleFeedRefresh(orgId: string, spaceId: string, parts: readonly FeedPart[]): void {
    const key = liveKey(orgId, spaceId)
    const pending = feedRefreshPending.get(key) ?? new Set<FeedPart>()
    for (const part of parts) pending.add(part)
    feedRefreshPending.set(key, pending)
    if (feedRefreshTimers.has(key)) return
    feedRefreshTimers.set(
        key,
        setTimeout(() => {
            feedRefreshTimers.delete(key)
            const wanted = feedRefreshPending.get(key)
            feedRefreshPending.delete(key)
            if (wanted?.size) void refreshSpaceFeed(orgId, spaceId, [...wanted])
        }, 400),
    )
}

/** Keep every known space's feed loaded + live (unread counts need all of them). */
function syncFeedSubscriptions(): void {
    wireFeedBus()
    const wanted = new Set<string>()
    for (const org of orgsState.orgs) {
        for (const space of [...org.spaces, ...org.directs]) {
            const key = liveKey(org.id, space.id)
            wanted.add(key)
            if (!feedReleases.has(key)) {
                feedReleases.set(key, acquireSpaceLive(org.id, space.id))
                void refreshSpaceFeed(org.id, space.id)
            }
        }
    }
    for (const [key, release] of feedReleases) {
        if (!wanted.has(key)) {
            release()
            feedReleases.delete(key)
        }
    }
}

export function subscribeSpaceFeedStore(listener: () => void): () => void {
    feedListeners.add(listener)
    return () => {
        feedListeners.delete(listener)
    }
}
const subscribeFeed = subscribeSpaceFeedStore

/** Non-React read of the feed store (for sibling stores that derive from it). */
export function getSpaceFeed(orgId: string, spaceId: string): SpaceFeedData {
    return feedState.get(liveKey(orgId, spaceId)) ?? EMPTY_FEED
}

/** Topics + recent changes for one space, kept fresh by the live stream. */
export function useSpaceFeed(orgId: string | null, spaceId: string | null): SpaceFeedData {
    const state = useSyncExternalStore(subscribeFeed, () => feedState)
    useEffect(() => {
        if (orgId && spaceId) void refreshSpaceFeed(orgId, spaceId)
    }, [orgId, spaceId])
    if (!orgId || !spaceId) return EMPTY_FEED
    return state.get(liveKey(orgId, spaceId)) ?? EMPTY_FEED
}

/**
 * Every loaded feed at once, as a lookup, for surfaces that walk all spaces
 * (the ⌘K palette lists every discussion). The store already keeps every
 * known space loaded and live; the lookup's identity changes with each
 * refresh, so a memo keyed on it recomputes exactly when a feed did.
 */
export function useSpaceFeeds(): (orgId: string, spaceId: string) => SpaceFeedData {
    const state = useSyncExternalStore(subscribeFeed, () => feedState)
    return useCallback((orgId: string, spaceId: string) => state.get(liveKey(orgId, spaceId)) ?? EMPTY_FEED, [state])
}
