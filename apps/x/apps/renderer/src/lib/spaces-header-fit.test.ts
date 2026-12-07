import { describe, expect, it } from 'vitest'
import { fitHeader } from './spaces-header-fit'

describe('fitHeader', () => {
    // Messages, Threads, Files, Calendar, Tasks, Graph.
    const widths = [92, 100, 60, 84, 64, 66]
    const fit = (room: number, w = widths) => fitHeader({ room, widths: w, moreWidth: () => 80, compactAfter: 4, compactSaving: 164 })

    it.each([
        [500, { shown: 6, compactSearch: false }],
        // Graph and Tasks fold before search and Huddle give up their labels.
        [450, { shown: 4, compactSearch: false }],
        // Once they have, the room they give back brings the tabs back.
        [400, { shown: 6, compactSearch: true }],
        [300, { shown: 4, compactSearch: true }],
        // Messages and Threads stay however short the room.
        [150, { shown: 2, compactSearch: true }],
        [10, { shown: 2, compactSearch: true }],
    ])('at %ipx of room shows %o', (room, expected) => {
        expect(fit(room)).toEqual(expected)
    })

    it('compacts rather than fold a lone Tasks when the space has no graph', () => {
        expect(fit(420, widths.slice(0, 5))).toEqual({ shown: 5, compactSearch: false })
        expect(fit(380, widths.slice(0, 5))).toEqual({ shown: 5, compactSearch: true })
    })
})
