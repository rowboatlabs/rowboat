// What's selected inside a space: the stream, a thread (by its root message —
// annotated or plain, the pane is the same), a file, or a whiteboard. Part of
// the app's navigation history, so the top ‹ › retrace it. Replying never
// creates anything, so there is no draft state: a thread with zero replies is
// just a thread.
//
// Files and boards are named by their ASSET ID (2026-09-14): the id is what
// every operation takes, the path is the record's display name and is looked
// up from the space's listing wherever it shows. A rename is a display
// change — the selection, the open column and any draft survive it.

import { isBlobAppUrl } from './spaces-presentation'

export type RailSelection =
    | { kind: 'general' }
    | { kind: 'settings' }
    | { kind: 'discussions'; rootMessageId?: string }
    /** `folder`: the folder the Files tab is browsing, "plans/qa" (2026-12-17); absent = the root. */
    | { kind: 'files'; folder?: string }
    // The space graph (2026-11-12): what the space's threads are about.
    | { kind: 'graph' }
    // The space calendar (2026-11-28): what is planned here. `entryId` opens it on one event, from that event's card.
    | { kind: 'calendar'; entryId?: string }
    // The space's tasks (2026-12-01, "pods, org charts and tasks"): who is doing what here. `taskId` is one task opened in the tab, from its card.
    | { kind: 'tasks'; taskId?: string }
    // `focus`: the thread alone in the main pane, opened from the rail's tree (2026-12-07); otherwise beside the stream when it fits.
    | { kind: 'thread'; rootMessageId: string; focus?: boolean }
    /**
     * `fromThreadRootId` = opened from a thread (an artifact link) — the file view shows a crumb back to it.
     * `inFiles` = opened from the Files tab: file mode, with the tree beside it (2026-12-17).
     */
    | { kind: 'file'; assetId: string; fromThreadRootId?: string; inFiles?: boolean }
    /** A message attachment previewed in the document column: the original blob URL (app://space-blob/…?name=…). */
    | { kind: 'attachment'; src: string; fromThreadRootId?: string }
    /** A shared board, full-bleed. `assetId` is the board's asset id (its path is whiteboards/<name>.excalidraw). */
    | { kind: 'whiteboard'; assetId: string }

/** Stable key for history comparisons. */
export function railKey(sel: RailSelection | undefined): string {
    if (!sel || sel.kind === 'general') return 'general'
    if (sel.kind === 'discussions') return sel.rootMessageId ? `discussions:${sel.rootMessageId}` : 'discussions'
    if (sel.kind === 'settings') return sel.kind
    if (sel.kind === 'files') return sel.folder ? `files:${sel.folder}` : 'files'
    if (sel.kind === 'graph') return sel.kind
    if (sel.kind === 'calendar') return sel.entryId ? `calendar:${sel.entryId}` : 'calendar'
    if (sel.kind === 'tasks') return sel.taskId ? `tasks:${sel.taskId}` : 'tasks'
    if (sel.kind === 'thread') return `thread:${sel.rootMessageId}${sel.focus ? ':focus' : ''}`
    if (sel.kind === 'attachment') return `attachment:${sel.src}`
    if (sel.kind === 'whiteboard') return `whiteboard:${sel.assetId}`
    return `file:${sel.assetId}${sel.inFiles ? ':files' : ''}`
}

/**
 * Shape-check a selection that arrived from outside the typed in-session
 * record (JSON from storage, an older history entry). Anything that is not a
 * selection this build understands — including the pre-2026-09-14 shape that
 * named files and boards by PATH — degrades to the stream: never a crash,
 * never a server call with a path where an id belongs.
 */
export function readRailSelection(raw: unknown): RailSelection {
    if (!raw || typeof raw !== 'object') return { kind: 'general' }
    const sel = raw as Record<string, unknown>
    const from = typeof sel.fromThreadRootId === 'string' ? { fromThreadRootId: sel.fromThreadRootId } : {}
    switch (sel.kind) {
        case 'discussions':
            return { kind: 'discussions', ...(typeof sel.rootMessageId === 'string' && sel.rootMessageId ? { rootMessageId: sel.rootMessageId } : {}) }
        case 'settings':
            return { kind: 'settings' }
        case 'files':
            return { kind: 'files', ...(typeof sel.folder === 'string' && sel.folder ? { folder: sel.folder } : {}) }
        case 'graph':
            return { kind: 'graph' }
        case 'calendar':
            return { kind: 'calendar', ...(typeof sel.entryId === 'string' && sel.entryId ? { entryId: sel.entryId } : {}) }
        case 'tasks':
            return { kind: 'tasks', ...(typeof sel.taskId === 'string' && sel.taskId ? { taskId: sel.taskId } : {}) }
        case 'general':
            return { kind: 'general' }
        case 'thread':
            return typeof sel.rootMessageId === 'string' && sel.rootMessageId ? { kind: 'thread', rootMessageId: sel.rootMessageId, ...(sel.focus === true ? { focus: true } : {}) } : { kind: 'general' }
        case 'file':
            return typeof sel.assetId === 'string' && sel.assetId ? { kind: 'file', assetId: sel.assetId, ...from, ...(sel.inFiles === true ? { inFiles: true } : {}) } : { kind: 'general' }
        case 'whiteboard':
            return typeof sel.assetId === 'string' && sel.assetId ? { kind: 'whiteboard', assetId: sel.assetId } : { kind: 'general' }
        case 'attachment':
            return typeof sel.src === 'string' && isBlobAppUrl(sel.src) ? { kind: 'attachment', src: sel.src, ...from } : { kind: 'general' }
        default:
            return { kind: 'general' }
    }
}
