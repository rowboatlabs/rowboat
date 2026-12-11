import { useSyncExternalStore } from 'react'
import type { RailSelection } from './spaces-selection'

// The places this install opened, newest first: the history menu beside ‹ ›
// (2026-12-11, "navigation history" in rowboat, after Slack's). A place is a
// channel or DM, a thread in one, or a file or board in one; a space's other
// tabs (files, calendar, tasks…) count as the space. Written from the same one
// route into Spaces as the visit record (spaces-visits), so a click, the ‹ ›,
// a deep link and a notification all count, and a view correcting its own
// selection does not. Persisted, like the visit record: the menu outlives a
// relaunch, as Slack's does.

export type RecentPlace =
    | { kind: 'space'; orgId: string; spaceId: string; at: number }
    | { kind: 'thread'; orgId: string; spaceId: string; rootMessageId: string; at: number }
    | { kind: 'file'; orgId: string; spaceId: string; assetId: string; board: boolean; at: number }

const STORAGE_KEY = 'x:spaces-recents'
/** Per org; the menu shows the first few. */
const MAX_PER_ORG = 30

const listeners = new Set<() => void>()
let places: RecentPlace[] | null = null

function placeKey(p: RecentPlace): string {
    const base = `${p.orgId}/${p.spaceId}`
    if (p.kind === 'thread') return `${base}/t/${p.rootMessageId}`
    if (p.kind === 'file') return `${base}/a/${p.assetId}`
    return base
}

function read(raw: unknown): RecentPlace | null {
    if (!raw || typeof raw !== 'object') return null
    const r = raw as Record<string, unknown>
    if (typeof r.orgId !== 'string' || typeof r.spaceId !== 'string' || typeof r.at !== 'number') return null
    const base = { orgId: r.orgId, spaceId: r.spaceId, at: r.at }
    if (r.kind === 'space') return { kind: 'space', ...base }
    if (r.kind === 'thread' && typeof r.rootMessageId === 'string') return { kind: 'thread', ...base, rootMessageId: r.rootMessageId }
    if (r.kind === 'file' && typeof r.assetId === 'string') return { kind: 'file', ...base, assetId: r.assetId, board: r.board === true }
    return null
}

function load(): RecentPlace[] {
    if (places) return places
    places = []
    try {
        const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as unknown
        if (Array.isArray(raw)) places = raw.map(read).filter((p): p is RecentPlace => p !== null)
    } catch {
        // unreadable storage: the menu starts empty
    }
    return places
}

/** The place a selection inside a space is, for the menu. */
export function placeOf(orgId: string, spaceId: string, rail: RailSelection, at = Date.now()): RecentPlace {
    if (rail.kind === 'thread') return { kind: 'thread', orgId, spaceId, rootMessageId: rail.rootMessageId, at }
    if (rail.kind === 'discussions' && rail.rootMessageId) return { kind: 'thread', orgId, spaceId, rootMessageId: rail.rootMessageId, at }
    if (rail.kind === 'file') return { kind: 'file', orgId, spaceId, assetId: rail.assetId, board: false, at }
    if (rail.kind === 'whiteboard') return { kind: 'file', orgId, spaceId, assetId: rail.assetId, board: true, at }
    return { kind: 'space', orgId, spaceId, at }
}

/** This install opened the place just now: it moves to the top of its org's list. */
export function notePlaceVisit(orgId: string, spaceId: string, rail: RailSelection, at = Date.now()): void {
    if (!orgId || !spaceId) return
    const place = placeOf(orgId, spaceId, rail, at)
    const k = placeKey(place)
    const current = load()
    if (current[0] && placeKey(current[0]) === k) return
    let kept = 0
    const next = [place, ...current.filter((p) => {
        if (placeKey(p) === k) return false
        if (p.orgId !== orgId) return true
        kept += 1
        return kept < MAX_PER_ORG
    })]
    places = next
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
        // storage full or unavailable: this session still has the list
    }
    for (const listener of listeners) listener()
}

/** The org's places, newest first. */
export function recentPlaces(orgId: string): RecentPlace[] {
    return load().filter((p) => p.orgId === orgId)
}

/** What opening a place selects inside its space. */
export function railOfPlace(place: RecentPlace): RailSelection {
    if (place.kind === 'thread') return { kind: 'thread', rootMessageId: place.rootMessageId }
    if (place.kind === 'file') return place.board ? { kind: 'whiteboard', assetId: place.assetId } : { kind: 'file', assetId: place.assetId }
    return { kind: 'general' }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

/** Every org's places; re-renders the caller on each visit. */
export function useRecentPlaces(): readonly RecentPlace[] {
    return useSyncExternalStore(subscribe, load)
}

/** Tests only: drops the in-memory mirror so the next read re-reads storage. */
export function resetRecentPlacesForTest(): void {
    places = null
    for (const listener of listeners) listener()
}
