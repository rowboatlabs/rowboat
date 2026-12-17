import { useCallback, useSyncExternalStore } from 'react'

// Where the Files page is looking, per space (2026-12-17, the Files view's
// list and gallery). The folder lives in memory, so the tree beside an open
// file and the page's breadcrumb agree, and Back lands where you were. The
// layout (List or Gallery) is a per-viewer preference kept in browser storage.

export type FilesLayout = 'list' | 'gallery'

const folders = new Map<string, string>()
const layouts = new Map<string, FilesLayout>()
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => listeners.delete(l)
}

const layoutKey = (spaceId: string) => `spaces:filesLayout:${spaceId}`

function readLayout(spaceId: string): FilesLayout {
    const known = layouts.get(spaceId)
    if (known) return known
    let stored: string | null = null
    try { stored = window.localStorage.getItem(layoutKey(spaceId)) } catch { /* storage blocked: the default */ }
    const layout: FilesLayout = stored === 'gallery' ? 'gallery' : 'list'
    layouts.set(spaceId, layout)
    return layout
}

export function setFilesFolder(spaceId: string, folder: string): void {
    if ((folders.get(spaceId) ?? '') === folder) return
    folders.set(spaceId, folder)
    emit()
}

export function useFilesFolder(spaceId: string): [string, (folder: string) => void] {
    const folder = useSyncExternalStore(subscribe, () => folders.get(spaceId) ?? '')
    return [folder, useCallback((next: string) => setFilesFolder(spaceId, next), [spaceId])]
}

export function useFilesLayout(spaceId: string): [FilesLayout, (layout: FilesLayout) => void] {
    const layout = useSyncExternalStore(subscribe, () => readLayout(spaceId))
    const set = useCallback((next: FilesLayout) => {
        layouts.set(spaceId, next)
        try { window.localStorage.setItem(layoutKey(spaceId), next) } catch { /* the choice lasts this session */ }
        emit()
    }, [spaceId])
    return [layout, set]
}

/** The folder a file sits in: "plans/launch.md" → "plans"; a root file → "". */
export function folderOf(path: string): string {
    const slash = path.lastIndexOf('/')
    return slash < 0 ? '' : path.slice(0, slash)
}

// File mode's tree can be folded away (2026-12-17, spaces-ux
// plans/files-view-two-modes.md), and stays folded or open across files,
// spaces and reloads: one per-viewer choice in browser storage.
const SIDEBAR_KEY = 'spaces:filesSidebarCollapsed'
let sidebarCollapsed: boolean | null = null

function readSidebarCollapsed(): boolean {
    if (sidebarCollapsed !== null) return sidebarCollapsed
    try { sidebarCollapsed = window.localStorage.getItem(SIDEBAR_KEY) === '1' } catch { sidebarCollapsed = false }
    return sidebarCollapsed
}

export function useFilesSidebarCollapsed(): [boolean, (collapsed: boolean) => void] {
    const collapsed = useSyncExternalStore(subscribe, readSidebarCollapsed)
    const set = useCallback((next: boolean) => {
        sidebarCollapsed = next
        try { window.localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0') } catch { /* the choice lasts this session */ }
        emit()
    }, [])
    return [collapsed, set]
}

/** Forget the in-memory copy: tests, and nothing else. */
export function resetFilesSidebar(): void {
    sidebarCollapsed = null
}
