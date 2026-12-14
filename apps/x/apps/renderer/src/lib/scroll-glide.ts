// A scroll that glides rather than teleports (2026-12-13 in the thread pane;
// shared with the stream's "Latest" pill 2026-12-14, spaces-ux
// plans/scroll-to-bottom.md). Native smooth scroll loses to a pane's own
// onScroll pins, whose first frame still reads "at the bottom", so each pane
// drives the frames itself and stands its pins aside until `onDone`.

/** How long a glide over `distance` pixels takes: quick for a short hop, capped for a long one. */
export function glideDuration(distance: number): number {
    return Math.min(700, Math.max(250, distance / 4))
}

/** Ease in and out (cubic), t in [0, 1]. */
export function easeInOutCubic(t: number): number {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
}

/**
 * Glide `el` to `target()`, read again each frame since the bottom moves as
 * messages land. Ends at once, with no frames, under reduced motion or when
 * already there. `onFrame` sees each step; answers the cancel.
 */
export function glideScroll(el: HTMLElement, target: () => number, opts: { onFrame?: () => void; onDone: () => void }): () => void {
    const from = el.scrollTop
    const distance = Math.abs(target() - from)
    if (distance < 1 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        opts.onDone()
        return () => {}
    }
    const duration = glideDuration(distance)
    const start = performance.now()
    let frame: number | null = null
    const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration)
        el.scrollTop = from + (target() - from) * easeInOutCubic(t)
        opts.onFrame?.()
        if (t < 1) frame = requestAnimationFrame(step)
        else { frame = null; opts.onDone() }
    }
    frame = requestAnimationFrame(step)
    return () => { if (frame !== null) cancelAnimationFrame(frame); frame = null }
}
