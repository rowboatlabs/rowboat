import { describe, expect, it } from 'vitest'
import { offscreenUnreads, type RailRow } from './spaces-rail-offscreen'

const row = (top: number, kind: RailRow['kind'] = 'unread'): RailRow => ({ top, bottom: top + 28, kind })

describe('offscreenUnreads', () => {
    it('says nothing when every unread row is in view, or partly in view', () => {
        expect(offscreenUnreads([row(100), row(390)], 0, 400)).toEqual({ above: null, below: null })
    })

    it('flags rows wholly above and below, and whether any is for you', () => {
        const result = offscreenUnreads([row(0), row(500, 'mention'), row(900)], 200, 400)
        expect(result.above).toEqual({ mention: false, target: 0 })
        expect(result.below?.mention).toBe(true)
    })

    it('targets the nearest row on each side', () => {
        const result = offscreenUnreads([row(0), row(100), row(600), row(900)], 300, 500)
        // Nearest above is the row at 100: it lands under the top pill.
        expect(result.above?.target).toBe(100 - 32)
        // Nearest below is the row at 600: its bottom lands over the bottom pill.
        expect(result.below?.target).toBe(600 + 28 + 32 - 200)
    })
})
