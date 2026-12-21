// The rail's off-screen unread pills (2026-12-21, "shifting sidebar channel
// positions" in rowboat): spaces keep their place by name, so an unread row
// can sit out of view. The rail's top or bottom edge says so, as Slack's
// sidebar does, and a click scrolls the nearest one in.

export type RailUnreadKind = 'mention' | 'unread'

export interface RailRow {
    /** The row's top and bottom, in the scroller's content coordinates. */
    top: number
    bottom: number
    kind: RailUnreadKind
}

export interface OffscreenSide {
    /** Any of them for you: the pill says "Unread mentions" and goes red. */
    mention: boolean
    /** Where to scroll to bring the nearest one in. */
    target: number
}

export interface Offscreen {
    above: OffscreenSide | null
    below: OffscreenSide | null
}

/** Pixels of breathing room above a row scrolled in from the pill, so the pill does not cover it. */
const SCROLL_MARGIN = 32

/**
 * Which unread rows are wholly out of the view `[viewTop, viewBottom)`, per
 * side. A row partly in view counts as seen.
 */
export function offscreenUnreads(rows: readonly RailRow[], viewTop: number, viewBottom: number): Offscreen {
    const result: Offscreen = { above: null, below: null }
    const add = (side: keyof Offscreen, row: RailRow, target: number, nearer: (a: number, b: number) => number) => {
        const prev = result[side]
        result[side] = { mention: (prev?.mention ?? false) || row.kind === 'mention', target: prev ? nearer(prev.target, target) : target }
    }
    for (const row of rows) {
        // The nearest above is the lowest one: scroll so it sits under the top pill.
        if (row.bottom <= viewTop) add('above', row, Math.max(0, row.top - SCROLL_MARGIN), Math.max)
        // The nearest below is the highest one: scroll so it sits over the bottom pill.
        else if (row.top >= viewBottom) add('below', row, row.bottom + SCROLL_MARGIN - (viewBottom - viewTop), Math.min)
    }
    return result
}
