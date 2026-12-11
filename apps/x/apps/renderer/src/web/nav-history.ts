// The browser's history, counted (2026-12-11, "navigation history" in
// rowboat): the top bar's ← → are history.back() and history.forward(), and
// greying one out needs to know whether there is anywhere to go, which the
// History API doesn't say. Each entry this app pushes carries its position
// (`navIndex`); the furthest position pushed lives in sessionStorage, so a
// reload keeps Forward. Entry 0 is wherever the tab arrived: Back stops there
// rather than leaving the app.

const TOP_KEY = 'rowboat.spaces.web.nav-top.v1'

type State = Record<string, unknown> | null

function indexOf(state: unknown): number {
    const i = (state as { navIndex?: unknown } | null)?.navIndex
    return typeof i === 'number' && Number.isInteger(i) && i >= 0 ? i : 0
}

function readTop(): number {
    try {
        const n = Number(sessionStorage.getItem(TOP_KEY))
        return Number.isInteger(n) && n >= 0 ? n : 0
    } catch {
        return 0
    }
}

function writeTop(n: number): void {
    try {
        sessionStorage.setItem(TOP_KEY, String(n))
    } catch {
        // unavailable: Forward stays disabled after a reload, nothing worse
    }
}

/** A new entry after this one; anything forward of here is gone, as the browser drops it. */
export function pushEntry(state: State, path: string): void {
    const navIndex = indexOf(window.history.state) + 1
    window.history.pushState({ ...state, navIndex }, '', path)
    writeTop(navIndex)
}

/** This entry, changed in place: same position. */
export function replaceEntry(state: State, path: string): void {
    window.history.replaceState({ ...state, navIndex: indexOf(window.history.state) }, '', path)
}

export interface NavPosition {
    canBack: boolean
    canForward: boolean
}

/** Where the tab is in what this app pushed. Read after each navigation and popstate. */
export function navPosition(): NavPosition {
    const i = indexOf(window.history.state)
    return { canBack: i > 0, canForward: i < readTop() }
}
