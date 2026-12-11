import { describe, expect, it, vi } from 'vitest'
import { isChunkLoadError, RELOAD_WINDOW_MS, staleBuildReloader } from './stale-build'

// A tab open across a deploy reloads once for a missing chunk, never in a loop (2026-12-11).

function setup() {
    const store = new Map<string, string>()
    let time = 1_000_000
    const reload = vi.fn()
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    return { storage, reload, advance: (ms: number) => { time += ms }, make: () => staleBuildReloader({ storage, now: () => time, reload }) }
}

describe('a chunk that failed to load', () => {
    it('is told apart by each browser’s words', () => {
        expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: https://x/assets/a.js'))).toBe(true)
        expect(isChunkLoadError(new TypeError('error loading dynamically imported module: https://x/assets/a.js'))).toBe(true)
        expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
        expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true)
        expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(false)
        expect(isChunkLoadError(undefined)).toBe(false)
    })

    it('reloads the page once', () => {
        const { reload, make } = setup()
        const reloader = make()
        expect(reloader.reload()).toBe(true)
        expect(reloader.reload()).toBe(true)
        expect(reload).toHaveBeenCalledTimes(1)
        expect(reloader.isReloading()).toBe(true)
    })

    it('does not reload again when the fresh page fails moments later', () => {
        const { reload, advance, make } = setup()
        make().reload()
        advance(2_000)
        const afterReload = make() // the new page
        expect(afterReload.canReload()).toBe(false)
        expect(afterReload.reload()).toBe(false)
        expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads again for a later deploy', () => {
        const { reload, advance, make } = setup()
        make().reload()
        advance(RELOAD_WINDOW_MS)
        expect(make().reload()).toBe(true)
        expect(reload).toHaveBeenCalledTimes(2)
    })

    it('does not reload without storage to guard the loop', () => {
        const reload = vi.fn()
        const reloader = staleBuildReloader({
            storage: { getItem: () => null, setItem: () => { throw new Error('denied') } },
            now: () => 1_000_000,
            reload,
        })
        expect(reloader.reload()).toBe(false)
        expect(reload).not.toHaveBeenCalled()
    })
})
