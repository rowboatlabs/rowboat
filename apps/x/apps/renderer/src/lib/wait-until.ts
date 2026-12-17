/** Resolves when `ok` holds, checked every 50 ms, or after `ms` at most. */
export function waitUntil(ok: () => boolean, ms: number): Promise<void> {
    const until = Date.now() + ms
    return new Promise((resolve) => {
        const tick = () => (ok() || Date.now() >= until ? resolve() : void setTimeout(tick, 50))
        tick()
    })
}
