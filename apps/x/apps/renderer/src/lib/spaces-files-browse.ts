import { useCallback, useSyncExternalStore } from 'react'

// How the Files tab is shown, per viewer, kept in browser storage: the
// layout of browse mode (List or Gallery, per space) and whether the tree
// beside an open file is folded away (2026-12-17). Which folder is open is
// not here: it is the address (…/files/<folder>), so a reload and Back keep it.

export type FilesLayout = 'list' | 'gallery'

const layouts = new Map<string, FilesLayout>()
let sidebarFolded: boolean | null = null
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
const SIDEBAR_KEY = 'spaces:filesSidebarFolded'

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

/** Whether the tree beside an open file is folded away; one choice for every space. */
export function useFilesSidebarFolded(): [boolean, (folded: boolean) => void] {
    const folded = useSyncExternalStore(subscribe, () => {
        if (sidebarFolded === null) sidebarFolded = read(SIDEBAR_KEY) === '1'
        return sidebarFolded
    })
    const set = useCallback((next: boolean) => {
        sidebarFolded = next
        write(SIDEBAR_KEY, next ? '1' : '0')
        emit()
    }, [])
    return [folded, set]
}

/** The folder a file sits in: "plans/launch.md" → "plans"; a root file → "". */
export function folderOf(path: string): string {
    const slash = path.lastIndexOf('/')
    return slash < 0 ? '' : path.slice(0, slash)
}
