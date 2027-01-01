import { useSyncExternalStore } from 'react'

// Which conversations hold an unsent draft, for the rail's pencil (2026-12-24,
// plans/spaces-rail-draft-indicator.md). Composers keep their drafts in
// localStorage under `spaces:draft:<orgId>/<spaceId>` (the stream) and
// `spaces:draft:<orgId>/<spaceId>/<rootId>` (a thread); a space has a draft
// when either holds text. Writes in this tab announce themselves through
// noteDraftWritten(); other tabs arrive as `storage` events.

const PREFIX = 'spaces:draft:'
const listeners = new Set<() => void>()

/** Call after writing or clearing a composer draft. */
export function noteDraftWritten(): void {
    for (const l of listeners) l()
}

function subscribe(onChange: () => void): () => void {
    listeners.add(onChange)
    const onStorage = (e: StorageEvent) => { if (!e.key || e.key.startsWith(PREFIX)) noteDraftWritten() }
    window.addEventListener('storage', onStorage)
    return () => {
        listeners.delete(onChange)
        window.removeEventListener('storage', onStorage)
    }
}

/** The ids of spaces in an org whose stream or threads hold a non-blank draft. */
export function spacesWithDrafts(orgId: string, storage: Storage = window.localStorage): Set<string> {
    const out = new Set<string>()
    const mine = `${PREFIX}${orgId}/`
    try {
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i)
            if (!key?.startsWith(mine)) continue
            if (!(storage.getItem(key) ?? '').trim()) continue
            const spaceId = key.slice(mine.length).split('/')[0]
            if (spaceId) out.add(spaceId)
        }
    } catch {
        // Private mode: no drafts persist, so none to show.
    }
    return out
}

// The snapshot is re-read on every check (a scan of the keys, cheap) and keeps
// its identity while the answer is the same, so the rail re-renders only when
// a row gains or loses its pencil.
let cache: { orgId: string; key: string; set: Set<string> } | null = null

/** Live set of the org's spaces with a draft; stable while nothing changes. */
export function useSpacesWithDrafts(orgId: string): Set<string> {
    return useSyncExternalStore(subscribe, () => {
        const set = spacesWithDrafts(orgId)
        const key = [...set].sort().join(',')
        if (cache && cache.orgId === orgId && cache.key === key) return cache.set
        cache = { orgId, key, set }
        return set
    })
}

/**
 * The root ids of a space's threads whose reply composer holds a non-blank
 * draft, for the pencil on Threads rows (2027-01-01,
 * plans/threads-rail-draft-indicator.md). The stream's own draft is no thread's.
 */
export function threadsWithDrafts(orgId: string, spaceId: string, storage: Storage = window.localStorage): Set<string> {
    const out = new Set<string>()
    const mine = `${PREFIX}${orgId}/${spaceId}/`
    try {
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i)
            if (!key?.startsWith(mine)) continue
            const rootId = key.slice(mine.length)
            if (!rootId || rootId.includes('/')) continue
            if ((storage.getItem(key) ?? '').trim()) out.add(rootId)
        }
    } catch {
        // Private mode: no drafts persist, so none to show.
    }
    return out
}

let threadsCache: { scope: string; key: string; set: Set<string> } | null = null

/** Live set of a space's threads with a draft; stable while nothing changes. */
export function useThreadsWithDrafts(orgId: string, spaceId: string): Set<string> {
    return useSyncExternalStore(subscribe, () => {
        const set = threadsWithDrafts(orgId, spaceId)
        const scope = `${orgId}/${spaceId}`
        const key = [...set].sort().join(',')
        if (threadsCache && threadsCache.scope === scope && threadsCache.key === key) return threadsCache.set
        threadsCache = { scope, key, set }
        return set
    })
}
