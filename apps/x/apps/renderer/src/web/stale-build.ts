// A tab left open across a deploy (2026-12-11, "thread goes blank" in rowboat).
// Vercel serves each deploy's code-split files under new hashed names, so a
// long-lived tab asking for the old calendar or whiteboard chunk gets a 404.
// The fix is the page the deploy serves now: reload once. A second failure
// within RELOAD_WINDOW_MS means the fresh page is missing it too (a broken
// deploy, no network), and reloading again would loop, so it doesn't: the
// error goes on to the app's error boundary, which says so.

const KEY = 'rowboat:stale-build-reload'
export const RELOAD_WINDOW_MS = 10_000

// The browsers' words for a dynamic import that could not load, and Vite's
// for a chunk's stylesheet.
const CHUNK_FAILURE = [
    'Failed to fetch dynamically imported module', // Chrome, Edge
    'error loading dynamically imported module', // Firefox
    'Importing a module script failed', // Safari
    'Unable to preload CSS', // Vite's CSS preload
]

export function isChunkLoadError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
    return CHUNK_FAILURE.some((words) => message.includes(words))
}

interface Deps {
    storage: Pick<Storage, 'getItem' | 'setItem'>
    now: () => number
    reload: () => void
}

export function staleBuildReloader({ storage, now, reload }: Deps) {
    let reloading = false
    const lastReload = () => {
        try { return Number(storage.getItem(KEY)) || 0 } catch { return 0 }
    }
    return {
        /** A reload is under way: whatever broke on the way out (a lazy import resolving to nothing) is moot. */
        isReloading: () => reloading,
        /** Whether a failed chunk would reload the page (or one already is), without doing it. */
        canReload: () => reloading || now() - lastReload() >= RELOAD_WINDOW_MS,
        /** Reloads unless it did so moments ago; true while the page is going. */
        reload: () => {
            if (reloading) return true
            if (now() - lastReload() < RELOAD_WINDOW_MS) return false
            try { storage.setItem(KEY, String(now())) } catch { return false } // no storage, no guard: don't risk a loop
            reloading = true
            reload()
            return true
        },
    }
}

const reloader = staleBuildReloader({
    // Read on use, so a browser that refuses storage throws inside the guard's try, not here.
    storage: { getItem: (key) => window.sessionStorage.getItem(key), setItem: (key, value) => window.sessionStorage.setItem(key, value) },
    now: Date.now,
    reload: () => window.location.reload(),
})

export const isReloadingForNewBuild = reloader.isReloading
export const canReloadForNewBuild = reloader.canReload
export const reloadForNewBuild = reloader.reload

/** Vite announces a chunk that failed to load; one outside React's render (force-graph, the huddle window) reloads here too. */
export function installStaleBuildReload(): void {
    window.addEventListener('vite:preloadError', (event) => {
        if (reloadForNewBuild()) event.preventDefault()
    })
}
