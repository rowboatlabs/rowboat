import { useEffect, useSyncExternalStore } from 'react'
import { sidebarSections } from '@x/shared'

// Optional local sidebar sections (2026-12-17, local-app huddle Task 1).
// The main process owns the setting (config/app_settings.json); this store
// mirrors it so the sidebar and Settings › Sidebar update together. Until
// the first load answers, every section reads as off, the default.

export type SidebarSectionId = sidebarSections.SidebarSectionId
export type SidebarSections = sidebarSections.SidebarSections

let current: SidebarSections = { ...sidebarSections.DEFAULT_SIDEBAR_SECTIONS }
let loaded = false
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function publish(next: SidebarSections): void {
  current = next
  loaded = true
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function loadSidebarSections(): Promise<void> {
  if (!loading) {
    loading = window.ipc.invoke('app:getSidebarSections', null)
      .then((sections) => publish(sidebarSections.normalizeSidebarSections(sections)))
      .catch(() => { loading = null })
  }
  return loading
}

/** Turns one section on or off. Rolls back and rethrows if main refuses. */
export async function setSidebarSection(section: SidebarSectionId, enabled: boolean): Promise<void> {
  const previous = current
  publish({ ...current, [section]: enabled })
  try {
    publish(await window.ipc.invoke('app:setSidebarSection', { section, enabled }))
  } catch (err) {
    publish(previous)
    throw err
  }
}

export function useSidebarSections(): { sections: SidebarSections; loaded: boolean } {
  useEffect(() => { void loadSidebarSections() }, [])
  const sections = useSyncExternalStore(subscribe, () => current)
  const isLoaded = useSyncExternalStore(subscribe, () => loaded)
  return { sections, loaded: isLoaded }
}
