import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { LAST_SPACE_STORAGE_KEY } from '@/components/dock-sidebar'
import type { KnowledgeViewMode } from '@/components/knowledge-view'
import type { SpaceSelection } from '@/components/spaces-view'
import { SPACES_ENABLED } from '@/lib/feature-flags'
import { lastSpaceLocation } from '@/lib/spaces-navigation'
import type { RailSelection } from '@/lib/spaces-selection'
import type { Page, Section, ViewState } from '@/app/view-state'

// Where the app is (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step
// 3): the page, the open file tabs, back/forward history, and what each view
// was asked to show (the space and its rail, the Brain's mode and folder, an
// email thread or search, a code session, a background task or Mini App).
// useNavigation changes it; it is its own hook because the files and chat
// code read it from the top of App, before the navigation functions exist.

export function useViewState({ setIsBrowserOpen, setIsRightPaneMaximized }: {
  /** closeAllSections also closes the browser overlay and un-maximizes the chat pane. */
  setIsBrowserOpen: Dispatch<SetStateAction<boolean>>
  setIsRightPaneMaximized: Dispatch<SetStateAction<boolean>>
}) {
  // File browser state (for Knowledge section)
  // The page on screen (see Page in view-state.ts). Spaces is open from the first frame (2026-11-09).
  const [page, setPage] = useState<Page>(() => (SPACES_ENABLED ? { kind: 'section', section: 'spaces' } : null))
  const section = page?.kind === 'section' ? page.section : null
  const selectedPath = page?.kind === 'file' ? page.path : null
  const selectedBackgroundTask = page?.kind === 'task' ? page.name : null
  /** The open file moved or was renamed (`path`), or went away (null). Only a file page follows it:
   *  an event that lands after a switch to a section leaves the section alone. */
  const setSelectedPath = useCallback((path: string | null) => {
    setPage((prev) => (prev?.kind !== 'file' ? prev : path ? { kind: 'file', path } : null))
  }, [])
  const [openFilePaths, setOpenFilePaths] = useState<string[]>([])
  const openFilePathsRef = useRef(openFilePaths)
  // The tabs as of the last render, for closeFileTabs' async close (the React
  // Compiler lint first saw this when it moved out of App.tsx, 2026-12-12).
  // eslint-disable-next-line react-hooks/refs
  openFilePathsRef.current = openFilePaths
  const fileTabNavigationRef = useRef(0)
  useEffect(() => {
    if (selectedPath) setOpenFilePaths((prev) => prev.includes(selectedPath) ? prev : [...prev, selectedPath])
  }, [selectedPath])
  // Spaces opens (the page, above) in the space last left, so a launch never
  // shows Local while the servers load; the landing effect below confirms the
  // space once they have.
  const [initialSpace] = useState(() => SPACES_ENABLED ? lastSpaceLocation() : null)
  // The space open in the Spaces view (org + space); the sidebar highlights it.
  const [spaceSelection, setSpaceSelection] = useState<SpaceSelection>(() =>
    initialSpace ? { orgId: initialSpace.orgId, spaceId: initialSpace.spaceId, ...(initialSpace.view ? { view: initialSpace.view } : {}) } : null)
  // Remember the last space opened (any route in) — the ⌥Tab switcher lands
  // there directly instead of opening the spaces flyout.
  useEffect(() => {
    if (!spaceSelection) return
    try {
      window.localStorage.setItem(LAST_SPACE_STORAGE_KEY, JSON.stringify(spaceSelection))
    } catch { /* ignore */ }
  }, [spaceSelection])
  // What's selected inside the open space (general / topic / file) — part of the history.
  const [railSelection, setRailSelection] = useState<RailSelection>(() => initialSpace?.rail ?? { kind: 'general' })
  /**
   * The Spaces view correcting its own selection (the open space was deleted,
   * or the last server went away). Not a navigation — no history entry. The
   * rail selection goes with it: it names a discussion or a file IN the space
   * it was made in, so it cannot follow to another one, and re-entering the
   * section restores whatever is left here.
   */
  const selectSpace = useCallback((next: SpaceSelection) => {
    setSpaceSelection(next)
    if ((next?.orgId ?? '') !== (spaceSelection?.orgId ?? '') || (next?.spaceId ?? '') !== (spaceSelection?.spaceId ?? '')) {
      setRailSelection({ kind: 'general' })
    }
  }, [spaceSelection])
  const [knowledgeViewMode, setKnowledgeViewMode] = useState<KnowledgeViewMode>('graph')
  // Folder being browsed inside the knowledge view (null = root overview).
  // Lives in ViewState so folder drill-down participates in back/forward history.
  const [knowledgeViewFolderPath, setKnowledgeViewFolderPath] = useState<string | null>(null)
  // Default landing view: the Assistant. No section open means the middle
  // pane falls through to full-screen chat, which IS the Assistant surface —
  // so Todo starts closed and is one click away in the nav.
  // Home surface: the to-do list is the primary tab; the legacy dashboard
  // stays reachable via its Overview toggle.
  const [emailInitialThreadId, setEmailInitialThreadId] = useState<string | null>(null)
  const [emailThreadIdVersion, setEmailThreadIdVersion] = useState(0)
  // Search query pushed into the email view's search box (e.g. the assistant's
  // read-view email query), so threads outside the synced inbox get real rows.
  const [emailInitialSearchQuery, setEmailInitialSearchQuery] = useState<string | null>(null)
  const [emailSearchQueryVersion, setEmailSearchQueryVersion] = useState(0)

  // Keep the latest selected path in a ref (avoids stale async updates when switching rapidly)
  const selectedPathRef = useRef<string | null>(null)

  // Global navigation history (back/forward) across views (chat/file/graph/task)
  const historyRef = useRef<{ back: ViewState[]; forward: ViewState[] }>({ back: [], forward: [] })
  // The same empty history as the ref, read once for the initial state.
  // eslint-disable-next-line react-hooks/refs
  const [viewHistory, setViewHistory] = useState(historyRef.current)
  const setHistory = useCallback((next: { back: ViewState[]; forward: ViewState[] }) => {
    historyRef.current = next
    setViewHistory(next)
  }, [])

  // Deep-link into the Code section (a Home Deck strip's door): select this
  // session when the view opens, then clear.
  const [codeFocusSessionId, setCodeFocusSessionId] = useState<string | null>(null)
  const [codeFocusProjectPath, setCodeFocusProjectPath] = useState<string | null>(null)
  // Which background task or Mini App a navigation asks its view to open.
  const [bgTaskInitialSlug, setBgTaskInitialSlug] = useState<string | null>(null)
  const [bgTaskSlugVersion, setBgTaskSlugVersion] = useState(0)
  // Mini App to auto-open in the Mini Apps view (set by app-navigation open-app).
  const [appInitialId, setAppInitialId] = useState<string | null>(null)
  const [appIdVersion, setAppIdVersion] = useState(0)

  // Clear the page, and what rides on it (the browser overlay, a maximized
  // pane): every navigation funnels through here, via applyViewState. Two
  // sections can no longer both claim the screen: a page is one thing.
  const closeAllSections = useCallback(() => {
    setPage(null)
    setIsBrowserOpen(false)
    setIsRightPaneMaximized(false)
  }, [setIsBrowserOpen, setIsRightPaneMaximized])
  const openSection = useCallback((next: Section) => setPage({ kind: 'section', section: next }), [])

  return {
    page, setPage, section, selectedPath, selectedBackgroundTask, setSelectedPath, selectedPathRef,
    openFilePaths, setOpenFilePaths, openFilePathsRef, fileTabNavigationRef,
    historyRef, viewHistory, setHistory,
    spaceSelection, setSpaceSelection, selectSpace, railSelection, setRailSelection,
    knowledgeViewMode, setKnowledgeViewMode, knowledgeViewFolderPath, setKnowledgeViewFolderPath,
    emailInitialThreadId, setEmailInitialThreadId, emailThreadIdVersion, setEmailThreadIdVersion,
    emailInitialSearchQuery, setEmailInitialSearchQuery, emailSearchQueryVersion, setEmailSearchQueryVersion,
    codeFocusSessionId, setCodeFocusSessionId, codeFocusProjectPath, setCodeFocusProjectPath,
    bgTaskInitialSlug, setBgTaskInitialSlug, bgTaskSlugVersion, setBgTaskSlugVersion,
    appInitialId, setAppInitialId, appIdVersion, setAppIdVersion,
    closeAllSections, openSection,
  }
}
