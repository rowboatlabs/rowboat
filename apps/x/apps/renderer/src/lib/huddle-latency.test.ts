import { describe, expect, it } from 'vitest'
import { LatencyMeter, latencyText } from './huddle-latency'

/** Plays out a call at 50 ms a tick: each span is [ms, mic, voice]. */
function play(spans: Array<[number, number, number]>) {
    const meter = new LatencyMeter()
    let now = 1_000
    for (const [ms, mic, voice] of spans) {
        for (let t = 0; t < ms; t += 50) {
            meter.tick(now, mic, voice)
            now += 50
        }
    }
    return meter.report()
}

describe('LatencyMeter', () => {
    it('measures from the person going quiet to the agent’s first sound', () => {
        const r = play([[2000, 0.4, 0], [800, 0, 0], [1500, 0, 0.3], [1000, 0, 0], [1500, 0.4, 0], [1200, 0, 0], [1000, 0, 0.3]])
        // Measured from the last loud tick, so one tick (50 ms) more than the quiet span.
        expect(r.replies).toBe(2)
        expect(r.p90Ms).toBe(1250)
        expect(r.medianMs).toBe(1250)
        expect(latencyText(r)).toBe('silence → first sound: median 1250ms, p90 1250ms over 2 replies')
    })

    it('does not count a voice heard while the person is still talking, or a second burst of the same reply', () => {
        // "mm-hm" over them, then a reply with a pause in the middle of it.
        const r = play([[1000, 0.4, 0], [300, 0.4, 0.3], [1000, 0.4, 0], [600, 0, 0], [800, 0, 0.3], [300, 0, 0], [800, 0, 0.3]])
        expect(r.replies).toBe(1)
        expect(r.medianMs).toBe(650)
    })

    it('does not count the agent speaking up after a long quiet as a wait', () => {
        expect(play([[1000, 0.4, 0], [20_000, 0, 0], [500, 0, 0.3]]).replies).toBe(0)
    })

    it('reports nothing for a call with no replies', () => {
        expect(play([[1000, 0.4, 0]])).toEqual({ replies: 0, medianMs: null, p90Ms: null })
    })
})
