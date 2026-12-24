import { useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { sessionsOf, useMyThreads } from '@/lib/spaces-my-threads'
import { isHuddleSession } from '@/lib/huddle-session'

// Muting a session in the rail's Sessions tab (2026-12-23, "my sessions" in
// rowboat, Arjun: "a quick button to mute a session so it doesn't show up on
// the sidebar unless I'm tagged again"). Kept on this device, per org. Not
// Harbor's unfollow: an unfollowed thread stays out even when a mention
// reaches you (SPEC.md, "Follow and notify"), and here a mention must bring
// it back. A mute remembers how many unread mentions the thread had; one
// more than that is a new mention, which lifts the mute for good.

type Mutes = Record<string, number>

const PREFIX = 'spaces:muted-sessions:'
const cache = new Map<string, Mutes>()
const listeners = new Set<() => void>()

const keyOf = (t: Pick<spaces.ThreadListing, 'spaceId' | 'root'>) => `${t.spaceId}/${t.root.id}`

function read(orgId: string): Mutes {
    let mutes = cache.get(orgId)
    if (!mutes) {
        try { mutes = JSON.parse(window.localStorage.getItem(PREFIX + orgId) ?? '{}') as Mutes } catch { mutes = {} }
        cache.set(orgId, mutes)
    }
    return mutes
}

function write(orgId: string, next: Mutes): void {
    cache.set(orgId, next)
    try {
        if (Object.keys(next).length === 0) window.localStorage.removeItem(PREFIX + orgId)
        else window.localStorage.setItem(PREFIX + orgId, JSON.stringify(next))
    } catch { /* Storage unavailable: the mute holds for this visit. */ }
    for (const l of listeners) l()
}

export function muteSession(orgId: string, t: spaces.ThreadListing): void {
    write(orgId, { ...read(orgId), [keyOf(t)]: t.unreadMentions })
}

export function unmuteSession(orgId: string, t: Pick<spaces.ThreadListing, 'spaceId' | 'root'>): void {
    const rest = { ...read(orgId) }
    delete rest[keyOf(t)]
    write(orgId, rest)
}

/** The org's mutes, live. */
export function useSessionMutes(orgId: string): Mutes {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
        },
        () => read(orgId),
    )
}

/**
 * Sessions split into shown and muted. A muted one with more unread mentions
 * than it had when muted was mentioned again: shown, and its mute dropped.
 * Fewer (you read them) lowers the mark, so the next mention still counts.
 */
export function splitMuted(orgId: string, sessions: readonly spaces.ThreadListing[], mutes: Mutes): { shown: spaces.ThreadListing[]; muted: spaces.ThreadListing[] } {
    const shown: spaces.ThreadListing[] = []
    const muted: spaces.ThreadListing[] = []
    let next: Mutes | null = null
    for (const t of sessions) {
        const mark = mutes[keyOf(t)]
        if (mark === undefined) { shown.push(t); continue }
        if (t.unreadMentions > mark) {
            next ??= { ...mutes }
            delete next[keyOf(t)]
            shown.push(t)
            continue
        }
        if (t.unreadMentions < mark) {
            next ??= { ...mutes }
            next[keyOf(t)] = t.unreadMentions
        }
        muted.push(t)
    }
    // Written after render, never during it.
    if (next) { const settled = next; queueMicrotask(() => write(orgId, settled)) }
    return { shown, muted }
}

/** Your active sessions, shown and muted: the rail's Sessions tab and its tab's dot (2026-12-23). */
export function useRailSessions(orgId: string) {
    // Huddles are left out (2026-12-24, Arjun in rowboat: "don't show it in this sidebar").
    const sessions = sessionsOf(useMyThreads(orgId).threads).filter((t) => !isHuddleSession(t.root.session))
    return splitMuted(orgId, sessions, useSessionMutes(orgId))
}

// The Sessions tab is opt-in (2026-12-24, "my sessions" in rowboat, Arjun:
// "a toggle in the settings to enable the sessions in sidebar and this is
// not on by default"). One switch on this device, for every org, under the
// rail's Experiments button since later that day (components/spaces/experiments.tsx;
// it was in Settings → Sidebar on the desktop and the account menu on the web).
// Off, the rail's section is Spaces as it was.
const TAB_KEY = 'spaces:sessions-tab'
const tabListeners = new Set<() => void>()
let tabOn: boolean | undefined

export function sessionsTabEnabled(): boolean {
    if (tabOn === undefined) {
        try { tabOn = window.localStorage.getItem(TAB_KEY) === '1' } catch { tabOn = false }
    }
    return tabOn
}

export function setSessionsTabEnabled(next: boolean): void {
    tabOn = next
    try {
        if (next) window.localStorage.setItem(TAB_KEY, '1')
        else window.localStorage.removeItem(TAB_KEY)
    } catch { /* Storage unavailable: the switch holds for this visit. */ }
    for (const l of tabListeners) l()
}

export function useSessionsTabEnabled(): boolean {
    return useSyncExternalStore(
        (l) => {
            tabListeners.add(l)
            return () => tabListeners.delete(l)
        },
        sessionsTabEnabled,
    )
}
