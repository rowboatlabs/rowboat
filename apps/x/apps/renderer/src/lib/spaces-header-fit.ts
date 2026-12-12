// The space header's overflow (2026-12-07, "this top bar is too crowded" in
// rowboat): how many view tabs fit beside the space's name, and when the search
// box and Huddle rest as their icons. The tabs measure; this decides. See space-content-tabs.tsx.

/** The search box's resting widths in spaces-header.css; the header trades the difference for tabs. */
export const SEARCH_FULL_WIDTH = 200
export const SEARCH_COMPACT_WIDTH = 36
/** The Huddle button without its label: the kit's `lg` IconButton, 2rem at the 17px root. */
export const HUDDLE_COMPACT_WIDTH = 34
/** The kit's segmented track (segmentedTrack in kit/segmented-parts.tsx): p-0.5, 0.125rem a side at the
 *  17px root, and no gap between tabs (2026-12-12; it was its own 3px and 2px). */
const TRACK_PADDING = 4.25
const TAB_GAP = 0
/** Messages and Threads never fold. */
export const ALWAYS_SHOWN = 2

export type HeaderFit = { shown: number; compactSearch: boolean }

/**
 * How many tabs show and whether search is compact, for `room`: the width the
 * tabs' slot would have with search and Huddle at full width. Folds go from the right;
 * search and Huddle compact, giving back `compactSaving`, only when folding down to
 * the tab at `compactAfter` is not enough.
 */
export function fitHeader({ room, widths, moreWidth, compactAfter, compactSaving }: {
    room: number
    widths: number[]
    /** The More chip's width when `shown` tabs show: it carries the open view's name when that view has folded. */
    moreWidth: (shown: number) => number
    compactAfter: number
    compactSaving: number
}): HeaderFit {
    const n = widths.length
    const need = (shown: number) => TRACK_PADDING
        + widths.slice(0, shown).reduce((sum, width) => sum + width, 0) + TAB_GAP * (shown - 1)
        + (shown < n ? TAB_GAP + moreWidth(shown) : 0)
    // Full-size search and Huddle are kept while only the tabs from `compactAfter` on have folded. Once they
    // compact, the room they give back goes to tabs again, so a tab folded to keep them may come back.
    const states: HeaderFit[] = []
    for (let shown = n; shown >= Math.min(compactAfter, n); shown--) states.push({ shown, compactSearch: false })
    for (let shown = n; shown >= Math.min(ALWAYS_SHOWN, n); shown--) states.push({ shown, compactSearch: true })
    return states.find((state) => need(state.shown) <= room + (state.compactSearch ? compactSaving : 0)) ?? states[states.length - 1]
}

/** The smallest the slot may get: Messages, Threads and More. Below it, the name gives. */
export function minimumWidth(widths: number[], moreWidth: (shown: number) => number) {
    const kept = widths.slice(0, ALWAYS_SHOWN)
    return TRACK_PADDING + kept.reduce((sum, width) => sum + width, 0) + TAB_GAP * kept.length + moreWidth(ALWAYS_SHOWN)
}
