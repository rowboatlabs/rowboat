import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { easeInOutCubic, glideDuration, glideScroll } from './scroll-glide'

// The shared glide (2026-12-14, spaces-ux plans/scroll-to-bottom.md).

describe('glide timing', () => {
    it('is quick for a short hop and capped for a long one', () => {
        expect(glideDuration(100)).toBe(250)
        expect(glideDuration(2000)).toBe(500)
        expect(glideDuration(50_000)).toBe(700)
    })
    it('eases from 0 to 1 through the middle', () => {
        expect(easeInOutCubic(0)).toBe(0)
        expect(easeInOutCubic(0.5)).toBe(0.5)
        expect(easeInOutCubic(1)).toBe(1)
        expect(easeInOutCubic(0.25)).toBeLessThan(0.25)
    })
})

describe('glideScroll', () => {
    let frames: Array<(now: number) => void>
    let now: number
    const el = () => ({ scrollTop: 0 }) as HTMLElement
    beforeEach(() => {
        frames = []
        now = 0
        vi.spyOn(performance, 'now').mockImplementation(() => now)
        vi.stubGlobal('requestAnimationFrame', (cb: (n: number) => void) => { frames.push(cb); return frames.length })
        vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
        window.matchMedia = vi.fn(() => ({ matches: false })) as unknown as typeof window.matchMedia
    })
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
    const run = (at: number) => { now = at; const f = frames.shift(); f?.(at) }

    it('steps toward the target each frame, re-reading it, and ends there', () => {
        const box = el()
        let target = 1000
        const onDone = vi.fn()
        glideScroll(box, () => target, { onDone })
        run(100)
        expect(box.scrollTop).toBeGreaterThan(0)
        expect(box.scrollTop).toBeLessThan(1000)
        target = 1200 // a message landed below
        run(250)
        expect(onDone).toHaveBeenCalledTimes(1)
        expect(box.scrollTop).toBe(1200)
    })

    it('ends at once when already there, or under reduced motion', () => {
        const onDone = vi.fn()
        glideScroll(el(), () => 0, { onDone })
        expect(onDone).toHaveBeenCalledTimes(1)
        expect(frames).toHaveLength(0)
        window.matchMedia = vi.fn(() => ({ matches: true })) as unknown as typeof window.matchMedia
        glideScroll(el(), () => 900, { onDone })
        expect(onDone).toHaveBeenCalledTimes(2)
        expect(frames).toHaveLength(0)
    })

    it('stops when cancelled, and never calls onDone', () => {
        const box = el()
        const onDone = vi.fn()
        const cancel = glideScroll(box, () => 1000, { onDone })
        run(50)
        cancel()
        run(400)
        expect(onDone).not.toHaveBeenCalled()
        expect(box.scrollTop).toBeLessThan(1000)
    })
})
