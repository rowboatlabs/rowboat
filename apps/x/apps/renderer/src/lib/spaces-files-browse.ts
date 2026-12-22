import { useCallback, useSyncExternalStore } from 'react'

// How the Files tab is shown, per viewer, kept in browser storage: the
// layout of browse mode (List or Gallery, per space), and whether an open
// file's details panel is open (2026-12-21). Which folder is open is
// not here: it is the address (…/files/<folder>), so a reload and Back keep it.

export type FilesLayout = 'list' | 'gallery'

const layouts = new Map<string, FilesLayout>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
}

function read(key: string): string | null {
    try { return window.localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string): void {
    try { window.localStorage.setItem(key, value) } catch { /* the choice lasts this session */ }
}

const layoutKey = (spaceId: string) => `spaces:filesLayout:${spaceId}`

function readLayout(spaceId: string): FilesLayout {
    const known = layouts.get(spaceId)
    if (known) return known
    const layout: FilesLayout = read(layoutKey(spaceId)) === 'gallery' ? 'gallery' : 'list'
    layouts.set(spaceId, layout)
    return layout
}

export function useFilesLayout(spaceId: string): [FilesLayout, (layout: FilesLayout) => void] {
    const layout = useSyncExternalStore(subscribe, () => readLayout(spaceId))
    const set = useCallback((next: FilesLayout) => {
        layouts.set(spaceId, next)
        write(layoutKey(spaceId), next)
        emit()
    }, [spaceId])
    return [layout, set]
}

// The details panel beside an open file (2026-12-21, Gagan in rowboat: "the side panel should be
// visible, if the user closes, then dont open it for the next file open"): open until it is closed,
// then closed for every file after, until it is opened again. One choice for every space.
const DETAILS_KEY = 'spaces:filesDetailsOpen'
let detailsOpen: boolean | null = null

export function useFilesDetailsOpen(): [boolean, (open: boolean) => void] {
    const open = useSyncExternalStore(subscribe, () => {
        if (detailsOpen === null) detailsOpen = read(DETAILS_KEY) !== '0'
        return detailsOpen
    })
    const set = useCallback((next: boolean) => {
        detailsOpen = next
        write(DETAILS_KEY, next ? '1' : '0')
        emit()
    }, [])
    return [open, set]
}

/** The folder a file sits in: "plans/launch.md" → "plans"; a root file → "". */
export function folderOf(path: string): string {
    const slash = path.lastIndexOf('/')
    return slash < 0 ? '' : path.slice(0, slash)
}
