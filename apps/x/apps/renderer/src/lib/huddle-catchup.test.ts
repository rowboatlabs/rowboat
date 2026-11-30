import { describe, expect, it } from 'vitest'
import { CatchUp, SilenceGate } from './huddle-catchup'

const chunk = (level: number) => new Float32Array(1024).map((_, i) => (i % 2 ? level : -level))

describe('SilenceGate', () => {
    it('is sure of quiet only after 300 ms, and hears speech at once', () => {
        const g = new SilenceGate()
        expect(g.push(chunk(0.1), 64)).toBe(false)
        const quiet = Array.from({ length: 6 }, () => g.push(chunk(0.001), 64))
        expect(quiet).toEqual([false, false, false, false, true, true])
        expect(g.push(chunk(0.05), 64)).toBe(false)
        expect(g.push(chunk(0.001), 64)).toBe(false)
    })
    it('learns a noisy room, and still hears speech over it', () => {
        const g = new SilenceGate()
        for (let i = 0; i < 400; i++) g.push(chunk(0.01), 64)
        expect(g.push(chunk(0.01), 64)).toBe(true)
        expect(g.push(chunk(0.08), 64)).toBe(false)
    })
})

/** A stream read at 1.25x real time, as Deepgram does, `late` seconds behind at the start. */
function secondsToCatchUp(late: number, speaking: (t: number) => boolean, fixed: boolean): number {
    const c = new CatchUp()
    let sent = late
    let read = 0
    c.noteSent(late)
    for (let t = 0; t < 120; t += 0.064) {
        const now = t * 1000
        if (!fixed || !c.skip(!speaking(t), now)) { c.noteSent(0.064); sent += 0.064 }
        read = Math.min(sent, read + 0.064 * 1.25)
        c.noteRead(read, now)
        if (sent - read < 0.3) return t
    }
    return Infinity
}

describe('CatchUp', () => {
    it('gets a late call live within a few seconds, with ordinary pauses', () => {
        // Four seconds of talking, two of quiet.
        const speaking = (t: number) => t % 6 < 4
        expect(secondsToCatchUp(5, speaking, false)).toBeGreaterThan(18)
        expect(secondsToCatchUp(5, speaking, true)).toBeLessThan(12)
        expect(secondsToCatchUp(5, () => false, true)).toBeLessThan(6)
    })
    it('never skips words, nor anything when it is not behind', () => {
        const c = new CatchUp()
        c.noteSent(5)
        c.noteRead(0.1, 0)
        expect(c.skip(false, 0)).toBe(false)
        expect(c.skip(true, 0)).toBe(true)
        c.noteRead(4.8, 100)
        expect(c.skip(true, 100)).toBe(false)
    })
    it('never starves an engine that has stopped answering', () => {
        const c = new CatchUp()
        c.noteSent(5)
        c.noteRead(0.1, 0)
        expect(c.skip(true, 3000)).toBe(false)
    })
    it('counts a new connection from its own start', () => {
        const c = new CatchUp()
        c.noteSent(60)
        c.noteRead(59, 0)
        c.reset()
        c.noteSent(0.5)
        c.noteRead(0.2, 10)
        expect(c.behind()).toBeCloseTo(0.3)
    })
})
