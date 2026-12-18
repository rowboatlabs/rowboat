import { useCallback, useSyncExternalStore } from 'react'
import type { SpaceBadge } from '@/lib/spaces-read-state'

// "Unread only" on the Spaces rail (2026-12-18, spaces-ux
// plans/spaces-rail-unread-filter.md; Harsh's question about the left rail).
// As an org grows the rail fills with read spaces and DMs, and the few with
// something new have to be found by scanning for bold names. The toggle shows
// only those, by the same badge the row already draws, so the two never
// disagree. The open conversation always stays listed: you never lose the
// place you are in.

/** Whether a rail row shows: everything with the filter off; with it on, what has something unread, or is open. */
export function railRowShown(badge: SpaceBadge, active: boolean, unreadOnly: boolean): boolean {
    return !unreadOnly || active || badge.unread > 0
}

const keyOf = (orgId: string) => `spaces:railUnreadOnly:${orgId}`
const known = new Map<string, boolean>()
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => { listeners.delete(l) }
}

function read(orgId: string): boolean {
    const cached = known.get(orgId)
    if (cached !== undefined) return cached
    let on = false
    try { on = window.localStorage.getItem(keyOf(orgId)) === '1' } catch { /* storage blocked: off */ }
    known.set(orgId, on)
    return on
}

/** The rail's choice for an org, kept per viewer in browser storage. */
export function useRailUnreadOnly(orgId: string): [boolean, (on: boolean) => void] {
    const on = useSyncExternalStore(subscribe, () => read(orgId))
    const set = useCallback((next: boolean) => {
        known.set(orgId, next)
        try { window.localStorage.setItem(keyOf(orgId), next ? '1' : '0') } catch { /* the choice lasts this session */ }
        for (const l of listeners) l()
    }, [orgId])
    return [on, set]
}

/** Forget the in-memory copy: tests, and nothing else. */
export function resetRailUnreadOnly(): void {
    known.clear()
}
