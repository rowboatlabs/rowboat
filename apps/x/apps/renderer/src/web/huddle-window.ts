import type { HuddleWindowPayload } from '@x/shared/dist/huddle.js'

// The huddle's window on the web (2026-12-01): a small window of its own, as
// on the desktop, so the person goes on using Spaces beside the call. It runs
// the desktop's huddle screens; this is what Electron's main process does for
// them (main's huddle-window.ts). The tab that opened it hands over what the
// huddle starts from, and opens the threads it names; both over a channel
// only this site's own pages can use.

export const HUDDLE_PATH = '/_huddle'
const WINDOW_NAME = 'rowboat-huddle'
const CHANNEL = 'rowboat-huddle'
const PAYLOAD_WAIT_MS = 3000
const OPEN_WAIT_MS = 600
// Long enough for a closing window to be gone.
const CLOSE_WAIT_MS = 400
// The huddle this tab opened, kept across a reload of it.
const OPENED_KEY = 'rowboat.web.huddle'

type Place = { orgId: string; spaceId: string; rootMessageId: string }
type Note =
    | { kind: 'want'; id: string }
    | { kind: 'payload'; id: string; payload: HuddleWindowPayload }
    | { kind: 'open'; id: string; ask: string; place: Place }
    | { kind: 'opened'; ask: string }

const SIZES = { lobby: [400, 720], call: [400, 720], review: [600, 760] } as const
export type HuddleLayout = keyof typeof SIZES

// --- the tab --------------------------------------------------------------------

let waiting: { id: string; payload: HuddleWindowPayload } | null = null

function rememberOpened(id: string): void {
    try {
        sessionStorage.setItem(OPENED_KEY, id)
    } catch {
        // Kept only until this tab reloads.
    }
}

function openedId(): string | null {
    if (waiting) return waiting.id
    try {
        return sessionStorage.getItem(OPENED_KEY)
    } catch {
        return null
    }
}

/** Opens the huddle, or brings forward the one that is going. False when the browser blocks it. */
export function openHuddleWindow(payload: HuddleWindowPayload): boolean {
    const [width, height] = SIZES.lobby
    const left = window.screenX + Math.max(0, window.outerWidth - width - 24)
    const features = `popup,width=${width},height=${height},left=${left},top=${window.screenY + 80}`
    // By name and with no address: the one already open comes back as it is, call and all.
    const opened = window.open('', WINDOW_NAME, features)
    if (!opened) return false
    if (isHuddle(opened)) {
        opened.focus()
        return true
    }
    const id = crypto.randomUUID()
    waiting = { id, payload }
    rememberOpened(id)
    opened.location.replace(`${HUDDLE_PATH}#${id}`)
    opened.focus()
    return true
}

function isHuddle(opened: Window): boolean {
    try {
        return opened.location.pathname === HUDDLE_PATH
    } catch {
        return false
    }
}

/** This tab's side: hands over the huddle it opened, and opens its threads. Returns a stop. */
export function serveHuddleWindow(open: (place: Place) => void): () => void {
    if (typeof BroadcastChannel === 'undefined') return () => {}
    const channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = ({ data }: MessageEvent<Note>) => {
        // Only the tab that opened it answers.
        if (!('id' in data) || data.id !== openedId()) return
        if (data.kind === 'want' && waiting) channel.postMessage({ kind: 'payload', id: data.id, payload: waiting.payload } satisfies Note)
        if (data.kind === 'open') {
            channel.postMessage({ kind: 'opened', ask: data.ask } satisfies Note)
            open(data.place)
            window.focus()
        }
    }
    return () => channel.close()
}

// --- the huddle's window ----------------------------------------------------------

/** Asks `note` and waits for the answer `match` takes; null when none comes. */
function ask<T>(note: Note, match: (data: Note) => T | undefined, waitMs: number): Promise<T | null> {
    if (typeof BroadcastChannel === 'undefined') return Promise.resolve(null)
    return new Promise((resolve) => {
        const channel = new BroadcastChannel(CHANNEL)
        const end = (value: T | null) => {
            clearTimeout(timer)
            channel.close()
            resolve(value)
        }
        const timer = setTimeout(() => end(null), waitMs)
        channel.onmessage = ({ data }: MessageEvent<Note>) => {
            const value = match(data)
            if (value !== undefined) end(value)
        }
        channel.postMessage(note)
    })
}

const huddleId = () => window.location.hash.slice(1)

/** What the huddle starts from, or null when the tab that opened it is gone. */
export function huddlePayload(): Promise<HuddleWindowPayload | null> {
    const id = huddleId()
    if (!id) return Promise.resolve(null)
    return ask<HuddleWindowPayload>({ kind: 'want', id }, (d) => (d.kind === 'payload' && d.id === id ? d.payload : undefined), PAYLOAD_WAIT_MS)
}

/** Opens a thread in the tab; false when that tab is gone. */
export async function openInTab(place: Place): Promise<boolean> {
    const asked = crypto.randomUUID()
    return (await ask<true>({ kind: 'open', id: huddleId(), ask: asked, place }, (d) => (d.kind === 'opened' && d.ask === asked ? true : undefined), OPEN_WAIT_MS)) === true
}

/**
 * The huddle is over: back to the tab it came from (2026-12-01, the user:
 * "after ending it should redirect to the spaces tab"). Some browsers open the
 * huddle as a tab, and closing one doesn't always land there. Where this can't
 * be closed, it becomes the app at `path`.
 */
export function leaveHuddle(path: () => Promise<string> | string, close: () => void = () => window.close()): void {
    const tab = window.opener as Window | null
    try {
        if (tab && !tab.closed) tab.focus()
    } catch {
        // It has gone to another site.
    }
    close()
    setTimeout(() => {
        if (!window.closed) void Promise.resolve(path()).then((to) => window.location.assign(to))
    }, CLOSE_WAIT_MS)
}

let layout: HuddleLayout = 'lobby'

const resize = (width: number, height: number) => {
    // The browser's own bar is outside the page.
    window.resizeTo(width + (window.outerWidth - window.innerWidth), height + (window.outerHeight - window.innerHeight))
}

/** Fits the window to a step; one the person made large keeps its size. */
export function setHuddleLayout(next: HuddleLayout): void {
    layout = next
    if (window.innerWidth < 880) fit()
}

export function setHuddleExpanded(expanded: boolean): void {
    if (!expanded) {
        fit()
        return
    }
    const screen = window.screen as Screen & { availLeft?: number; availTop?: number }
    window.moveTo(screen.availLeft ?? 0, screen.availTop ?? 0)
    window.resizeTo(screen.availWidth, screen.availHeight)
}

function fit(): void {
    const [width, height] = SIZES[layout]
    resize(width, height)
}
