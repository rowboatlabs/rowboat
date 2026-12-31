import { useCallback, useEffect, useRef } from 'react'
import * as React from 'react'
import type { RefObject } from 'react'
import type { ModelSelection } from '@/components/chat-input-with-mentions'
import { toast } from '@/components/kit/toast'
import type { ChatTab } from '@/components/tab-bar'
import { findSpace, getSpacesOrgs, refreshSpacesOrgs, type useSpacesOrgs } from '@/hooks/use-spaces'
import * as analytics from '@/lib/analytics'
import type { ChatLocation, useAssistantLayout } from '@/lib/assistant-layout'
import { closeTabs } from '@/lib/close-tabs'
import { SPACES_ENABLED } from '@/lib/feature-flags'
import { openServerDialog } from '@/lib/server-dialog'
import { spaceDisplayName } from '@/lib/spaces-direct'
import { resolveSpacesLink } from '@/lib/spaces-link-open'
import { parseSpacesLink, readLastSpace, resolveSpacesLocation, type ActivitySection, type SpacesLinkTarget } from '@/lib/spaces-navigation'
import { railForOpening, rememberRail } from '@/lib/spaces-rail-memory'
import { notePlaceVisit } from '@/lib/spaces-recents'
import { readRailSelection, type RailSelection } from '@/lib/spaces-selection'
import { noteSpaceVisit } from '@/lib/spaces-visits'
import { BASES_DEFAULT_TAB_PATH } from '@/app/files'
import type { useViewState } from '@/app/use-view-state'
import { parseDeepLink, requestViewJump, viewStatesEqual, type AppMode, type ViewState } from '@/app/view-state'

// How the app moves (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step
// 3): the current view state and its title, applying a view, navigating with
// history, back and forward, the section entry points, Local | Spaces, the
// first landing in Spaces, file tabs, and deep links. It changes the state
// useViewState holds, and opening the Assistant page binds a chat, so App calls
// it after the chat-tab functions it is given.

type AssistantLayout = ReturnType<typeof useAssistantLayout>

type NavigationArgs = {
  view: ReturnType<typeof useViewState>
  /** The Assistant page's view state names its chat. */
  runId: string | null
  isBrowserOpen: boolean
  spacesOrgs: ReturnType<typeof useSpacesOrgs>['orgs']
  spacesLoading: boolean
  /** A navigation ends a push-to-talk recording in progress. */
  cancelRecordingIfActive: () => void
  /** Switching or closing file tabs saves them first (useFileEditor). */
  saveTabMarkdown: (paths: string[]) => Promise<void>
  /** Opening the Assistant page binds and places a chat (App's chat-tab functions). */
  chat: {
    dismissBrowserOverlay: () => void
    bindChatToRun: (rid: string) => void
    placeAssistantChat: AssistantLayout['place']
    assistantLayout: AssistantLayout['layout']
    activateAssistantTab: (tab: ChatTab) => void
    newChatAt: (location: ChatLocation, replacing?: string, selection?: ModelSelection | null, activate?: boolean) => ChatTab
    dispatchAssistantLayout: AssistantLayout['dispatch']
    chatTabsRef: RefObject<ChatTab[]>
  }
}

export function useNavigation({
  view, runId, isBrowserOpen, spacesOrgs, spacesLoading, cancelRecordingIfActive, saveTabMarkdown, chat,
}: NavigationArgs) {
  const {
    page, setPage, section, selectedPathRef, openFilePathsRef, setOpenFilePaths, fileTabNavigationRef,
    historyRef, viewHistory, setHistory, spaceSelection, setSpaceSelection, railSelection, setRailSelection,
    knowledgeViewMode, setKnowledgeViewMode, knowledgeViewFolderPath, setKnowledgeViewFolderPath,
    setEmailInitialThreadId, setEmailThreadIdVersion, setEmailInitialSearchQuery, setEmailSearchQueryVersion,
    setCodeFocusSessionId, setCodeFocusProjectPath, setAppInitialId, setAppIdVersion,
    closeAllSections, openSection,
  } = view
  const {
    dismissBrowserOverlay, bindChatToRun, placeAssistantChat, assistantLayout, activateAssistantTab, newChatAt,
    dispatchAssistantLayout, chatTabsRef,
  } = chat

  const currentViewState = React.useMemo<ViewState>(() => {
    if (!page) return { type: 'chat', runId }
    if (page.kind === 'task') return { type: 'task', name: page.name }
    if (page.kind === 'file') return { type: 'file', path: page.path }
    switch (page.section) {
      case 'knowledge': return { type: 'knowledge-view', folderPath: knowledgeViewFolderPath ?? undefined, mode: knowledgeViewMode }
      // The org-level surface (Activity) belongs in here too: without it, history
      // records Activity as a plain space view and ‹ lands somewhere else.
      case 'spaces': return spaceSelection ? { type: 'spaces', orgId: spaceSelection.orgId, spaceId: spaceSelection.spaceId, rail: railSelection, ...(spaceSelection.view ? { view: spaceSelection.view } : {}) } : { type: 'spaces' }
      default: return { type: page.section }
    }
  }, [page, spaceSelection, railSelection, knowledgeViewFolderPath, knowledgeViewMode, runId])

  // Navigation handlers can be invoked from closures frozen in older renders
  // (Spaces' MessageRow memoizes by data and ignores handler identity), so
  // dedupe/history logic must read the view state through this render-filled
  // ref — a captured `currentViewState` can be stale, making "already there"
  // checks eat real navigations.
  const currentViewStateRef = useRef(currentViewState)
  // Filled during render on purpose, as above (the React Compiler lint first
  // saw it when it moved out of App.tsx, 2026-12-12).
  // eslint-disable-next-line react-hooks/refs
  currentViewStateRef.current = currentViewState

  // Header title for the current view (the tab strip is gone — the header
  // names where you are instead).
  const currentViewTitle = React.useMemo(() => {
    switch (currentViewState.type) {
      case 'home': return 'Todo'
      case 'chat': return 'Chat'
      case 'chat-history': return 'Chat history'
      case 'code': return 'Projects'
      case 'email': return 'Email'
      case 'meetings': return 'Meetings'
      case 'live-notes': return 'Live notes'
      case 'bg-tasks': return 'Background tasks'
      case 'apps': return 'Apps'
      case 'spaces': {
        const org = spacesOrgs.find((o) => o.id === currentViewState.orgId)
        if (org && currentViewState.view) return currentViewState.view === 'browse' ? 'Browse spaces' : currentViewState.view === 'agents' ? 'Agents' : currentViewState.view === 'chart' ? 'Org chart' : currentViewState.view === 'apps' ? 'Apps' : 'Activity'
        const space = org ? findSpace(org, currentViewState.spaceId) : undefined
        return org && space ? spaceDisplayName(org, space) : 'Spaces'
      }
      case 'workspace': return 'Projects'
      case 'knowledge-view': return 'Brain'
      case 'graph': return 'Graph View'
      case 'suggested-topics': return 'Suggested Topics'
      case 'task': return currentViewState.name
      case 'file': {
        const path = currentViewState.path
        if (path === BASES_DEFAULT_TAB_PATH) return 'Bases'
        if (path.endsWith('.base')) return path.split('/').pop()?.replace(/\.base$/i, '') || 'Base'
        return path.split('/').pop()?.replace(/\.md$/i, '') || path
      }
    }
  }, [currentViewState, spacesOrgs])

  // Feature-importance funnel: one event per view the user lands on. Keyed on
  // the view *type* so switching files/threads inside a view doesn't re-fire.
  useEffect(() => {
    analytics.viewOpened(currentViewState.type)
  }, [currentViewState.type])

  // Safety net: Radix modal dialogs set `pointer-events: none` on <body> and
  // restore it on close — but a navigation that unmounts the dialog's owner
  // (deep link, assistant navigation, tour) skips the restore and leaves the
  // whole window inert. Any view change clears the lock.
  useEffect(() => {
    if (document.body.style.pointerEvents === 'none') {
      document.body.style.pointerEvents = ''
    }
    // Keyed on the whole view state (not just .type): file→file navigation
    // must also clear the lock.
  }, [currentViewState])

  const appendUnique = useCallback((stack: ViewState[], entry: ViewState) => {
    const last = stack[stack.length - 1]
    if (last && viewStatesEqual(last, entry)) return stack
    return [...stack, entry]
  }, [])

  // Make a ViewState the world: close every section, then open the one the
  // view names. Because closeAllSections resets everything (including Code,
  // which used to live outside this system as a sentinel tab), applying a
  // view can never strand a stale section on screen.
  const applyViewState = useCallback(async (view: ViewState) => {
    // Whether this navigation ENTERS Spaces (vs a click within it) — read
    // before closeAllSections resets the flag.
    closeAllSections()
    switch (view.type) {
      case 'file':
        setPage({ kind: 'file', path: view.path })
        return
      case 'graph':
        openSection('graph')
        return
      case 'task':
        setPage({ kind: 'task', name: view.name })
        return
      case 'suggested-topics':
        openSection('suggested-topics')
        return
      case 'meetings':
        openSection('meetings')
        return
      case 'live-notes':
        openSection('live-notes')
        return
      case 'email':
        openSection('email')
        // Deep links (e.g. a new-email notification) carry the thread to open;
        // bump the version so EmailView re-selects it even if email is already open.
        if (view.threadId) {
          setEmailInitialThreadId(view.threadId)
          setEmailThreadIdVersion((v) => v + 1)
        }
        if (view.searchQuery) {
          setEmailInitialSearchQuery(view.searchQuery)
          setEmailSearchQueryVersion((v) => v + 1)
        } else {
          // Otherwise a past assistant-driven search would be re-applied on
          // every re-entry, even after the user cleared the search box.
          setEmailInitialSearchQuery(null)
        }
        return
      case 'workspace':
        openSection('code')
        if (view.runId) setCodeFocusSessionId(view.runId)
        else if (view.path) setCodeFocusProjectPath(view.path)
        return
      case 'knowledge-view':
        openSection('knowledge')
        setKnowledgeViewMode(view.mode ?? (view.folderPath ? 'files' : 'graph'))
        setKnowledgeViewFolderPath(view.folderPath ?? null)
        return
      case 'chat-history':
        openSection('chat-history')
        return
      case 'home':
        openSection('home')
        return
      case 'code':
        openSection('code')
        return
      case 'bg-tasks':
        openSection('bg-tasks')
        return
      case 'apps':
        openSection('apps')
        return
      case 'spaces': {
        // Feature-flag gate: every route into Spaces (sidebar, palette, deep
        // links, notification clicks, history, relaunch restore) funnels
        // through here. With the flag off, closeAllSections has already run,
        // so the app lands on the default full-screen chat.
        if (!SPACES_ENABLED) return
        if (view.orgId) setSpaceSelection({ orgId: view.orgId, spaceId: view.spaceId ?? '', ...(view.view ? { view: view.view } : {}) })
        // Checked, not trusted: a history entry from before files were named by
        // id degrades to the stream rather than reaching the org with a path.
        const rail = view.rail ? readRailSelection(view.rail) : { kind: 'general' as const }
        setRailSelection(rail)
        // A navigation IS the visit the sidebar's working set remembers, and
        // the place the space is left in — the Spaces view correcting its own
        // selection goes through selectSpace instead and does not count.
        if (view.orgId && view.spaceId) {
          noteSpaceVisit(view.orgId, view.spaceId)
          notePlaceVisit(view.orgId, view.spaceId, rail)
          rememberRail(view.orgId, view.spaceId, rail)
        }
        requestViewJump(view)
        // Spaces carries its own conversation surface, so entering it
        // collapses the assistant chat pane by default; in-space navigation
        // (topics, files, history within Spaces) leaves it as the user set it.
        openSection('spaces')
        return
      }
      case 'chat': {
        dismissBrowserOverlay()
        if (view.runId) {
          // A specific conversation: it becomes the Assistant page's chat.
          bindChatToRun(view.runId)
          const tab = chatTabsRef.current.find((entry) => entry.runId === view.runId)
          if (tab) placeAssistantChat(tab.id, 'assistant')
        } else {
          // The Assistant page resumes its own chat; only an empty page
          // starts a fresh one.
          const tab = chatTabsRef.current.find((entry) => entry.id === assistantLayout.assistant)
          if (tab) { activateAssistantTab(tab); dispatchAssistantLayout({ type: 'focus', id: tab.id }) }
          else newChatAt('assistant')
        }
        return
      }
    }
  }, [closeAllSections, openSection, dismissBrowserOverlay, bindChatToRun, placeAssistantChat, assistantLayout.assistant, activateAssistantTab, newChatAt, dispatchAssistantLayout, chatTabsRef, setCodeFocusProjectPath, setCodeFocusSessionId, setEmailInitialSearchQuery, setEmailInitialThreadId, setEmailSearchQueryVersion, setEmailThreadIdVersion, setKnowledgeViewFolderPath, setKnowledgeViewMode, setPage, setRailSelection, setSpaceSelection])

  const navigateToView = useCallback(async (nextView: ViewState) => {
    const current = currentViewStateRef.current
    if (current.type === 'workspace' && nextView.type === 'file') {
      nextView = { ...current, filePath: nextView.path }
    }
    if (viewStatesEqual(current, nextView)) {
      if (isBrowserOpen) {
        dismissBrowserOverlay()
      }
      // Same view, but a message to land on (a message link or a
      // notification into the space already open): the jump still fires —
      // views compare without it, and the pane consumes it in place.
      requestViewJump(nextView)
      return
    }

    cancelRecordingIfActive()
    const nextHistory = {
      back: appendUnique(historyRef.current.back, current),
      forward: [] as ViewState[],
    }
    setHistory(nextHistory)
    await applyViewState(nextView)
  }, [appendUnique, applyViewState, cancelRecordingIfActive, setHistory, isBrowserOpen, dismissBrowserOverlay, historyRef])

  const openAssistantRun = useCallback((sessionId: string) => {
    void window.ipc.invoke('codeSession:list', null).then(({ sessions }) => {
      if (sessions.some((session) => session.id === sessionId)) {
        setCodeFocusSessionId(sessionId)
        void navigateToView({ type: 'code' })
      } else void navigateToView({ type: 'chat', runId: sessionId })
    }).catch(() => { void navigateToView({ type: 'chat', runId: sessionId }) })
  }, [navigateToView, setCodeFocusSessionId])

  // The sidebar item / tour stop: the Assistant page, resuming its chat. Goes
  // through navigation so Back returns to the section the user came from.
  const openAssistant = useCallback(() => {
    void navigateToView({ type: 'chat', runId: null })
  }, [navigateToView])

  const openProjects = useCallback((path?: string) => {
    void navigateToView(path ? { type: 'workspace', path } : { type: 'code' })
  }, [navigateToView])

  // Section entry points (sidebar items, deep links, the tour). Thin wrappers
  // over navigateToView so every entry records history — the old direct
  // state-twiddling versions didn't, which made Back skip whole sections.
  const openEmailView = useCallback((threadId?: string) => {
    void navigateToView({ type: 'email', ...(threadId ? { threadId } : {}) })
  }, [navigateToView])

  const openBgTasksView = useCallback(() => {
    void navigateToView({ type: 'bg-tasks' })
  }, [navigateToView])

  const openAppsView = useCallback(() => {
    void navigateToView({ type: 'apps' })
  }, [navigateToView])

  // navigateToView early-returns when the apps view is already showing, so
  // `openAppsView` alone is a no-op while an app is open — the sidebar "Apps"
  // item did nothing. Bumping the version with a null folder tells AppsView to
  // drop its selection (mirrors onOpenBgTasks).
  const openAppsGrid = useCallback(() => {
    setAppInitialId(null)
    setAppIdVersion((v) => v + 1)
    openAppsView()
  }, [openAppsView, setAppIdVersion, setAppInitialId])

  /**
   * Open a space. A caller naming what to open inside it wins; one that just
   * names the room — a sidebar row, the server switcher, the palette — gets it
   * back as it was left, discussion and all (railForOpening).
   */
  const openSpace = useCallback((orgId: string, spaceId: string, rail?: RailSelection) => {
    void navigateToView({ type: 'spaces', orgId, spaceId, rail: railForOpening(orgId, spaceId, rail) })
  }, [navigateToView])

  /** The org's Activity surface (layer 3): everything that involves you, newest first. */
  const openBrowse = useCallback((orgId: string) => {
    void navigateToView({ type: 'spaces', orgId, view: 'browse' })
  }, [navigateToView])

  // `section` is one of the page's tabs (2026-12-19, "common cal and tasks"): Messages unless named.
  const openActivity = useCallback((orgId: string, section: ActivitySection = 'activity') => {
    void navigateToView({ type: 'spaces', orgId, view: section })
  }, [navigateToView])

  /** Every agent in the org (2026-10-21). */
  const openAgents = useCallback((orgId: string) => {
    void navigateToView({ type: 'spaces', orgId, view: 'agents' })
  }, [navigateToView])

  /** The org chart (2026-12-01, "pods, org charts and tasks"). */
  const openChart = useCallback((orgId: string) => {
    void navigateToView({ type: 'spaces', orgId, view: 'chart' })
  }, [navigateToView])

  /** The server's own apps (2026-12-26, harbor spec §8 Server apps). */
  const openApps = useCallback((orgId: string) => {
    void navigateToView({ type: 'spaces', orgId, view: 'apps' })
  }, [navigateToView])

  /**
   * Re-entering the section (the nav item, the ⌥Tab switcher, the assistant)
   * lands exactly where Spaces was left: the same space AND what was open
   * inside it — a discussion, a file, a board — or the org's Activity surface.
   * Both selections survive a section switch in state, so the live values ARE
   * the memory; storage only covers the first entry after a relaunch.
   */
  const openSpaces = useCallback(async () => {
    if (spacesLoading) await refreshSpacesOrgs()
    const previous = spaceSelection ? { ...spaceSelection, rail: railSelection } : readLastSpace()
    const target = resolveSpacesLocation(getSpacesOrgs(), previous)
    void navigateToView(target ? { type: 'spaces', ...target } : { type: 'spaces' })
  }, [spacesLoading, spaceSelection, railSelection, navigateToView])

  // Spaces | Local (2026-11-06). Local returns to the last view that wasn't
  // Spaces, so switching back and forth keeps both places.
  const appMode: AppMode = SPACES_ENABLED && section === 'spaces' ? 'spaces' : 'local'
  const lastLocalViewRef = useRef<ViewState>({ type: 'chat', runId: null })
  useEffect(() => {
    if (currentViewState.type !== 'spaces') lastLocalViewRef.current = currentViewState
  }, [currentViewState])
  const selectAppMode = useCallback((mode: AppMode) => {
    if (mode === 'spaces') void openSpaces()
    else void navigateToView(lastLocalViewRef.current)
  }, [openSpaces, navigateToView])

  // Spaces is where the app lands (2026-11-06). It opens on the first frame
  // in the space last left (initialSpace, 2026-11-09); once the servers load,
  // this lands on that space if it's still there, or the first one, unless
  // something already navigated (a deep link, a notification). No history
  // entry, so Back doesn't lead anywhere nobody opened.
  const landedRef = useRef(false)
  useEffect(() => {
    if (landedRef.current || !SPACES_ENABLED || spacesLoading) return
    landedRef.current = true
    const current = currentViewStateRef.current
    if (historyRef.current.back.length > 0 || current.type !== 'spaces') return
    const target = resolveSpacesLocation(getSpacesOrgs(), readLastSpace())
    void applyViewState(target ? { type: 'spaces', ...target } : { type: 'spaces' })
  }, [spacesLoading, applyViewState, historyRef])

  const openMeetingsView = useCallback(() => {
    void navigateToView({ type: 'meetings' })
  }, [navigateToView])

  const openCodeView = useCallback(() => {
    void navigateToView({ type: 'code' })
  }, [navigateToView])

  const navigateBack = useCallback(async () => {
    const current = currentViewStateRef.current
    const { back, forward } = historyRef.current
    if (back.length === 0) return

    let i = back.length - 1
    while (i >= 0 && viewStatesEqual(back[i], current)) i -= 1
    if (i < 0) {
      setHistory({ back: [], forward })
      return
    }

    const target = back[i]
    const nextHistory = {
      back: back.slice(0, i),
      forward: appendUnique(forward, current),
    }
    setHistory(nextHistory)
    await applyViewState(target)
  }, [appendUnique, applyViewState, setHistory, historyRef])

  const navigateForward = useCallback(async () => {
    const current = currentViewStateRef.current
    const { back, forward } = historyRef.current
    if (forward.length === 0) return

    let i = forward.length - 1
    while (i >= 0 && viewStatesEqual(forward[i], current)) i -= 1
    if (i < 0) {
      setHistory({ back, forward: [] })
      return
    }

    const target = forward[i]
    const nextHistory = {
      back: appendUnique(back, current),
      forward: forward.slice(0, i),
    }
    setHistory(nextHistory)
    await applyViewState(target)
  }, [appendUnique, applyViewState, setHistory, historyRef])

  const canNavigateBack = React.useMemo(() => {
    for (let i = viewHistory.back.length - 1; i >= 0; i--) {
      if (!viewStatesEqual(viewHistory.back[i], currentViewState)) return true
    }
    return false
  }, [viewHistory.back, currentViewState])

  const canNavigateForward = React.useMemo(() => {
    for (let i = viewHistory.forward.length - 1; i >= 0; i--) {
      if (!viewStatesEqual(viewHistory.forward[i], currentViewState)) return true
    }
    return false
  }, [viewHistory.forward, currentViewState])

  const navigateToFile = useCallback((path: string) => {
    void navigateToView({ type: 'file', path })
  }, [navigateToView])

  const switchFileTab = useCallback((path: string) => {
    const request = ++fileTabNavigationRef.current
    void (async () => {
      try {
        await saveTabMarkdown(selectedPathRef.current ? [selectedPathRef.current] : [])
        if (request !== fileTabNavigationRef.current) return
        navigateToFile(path)
      } catch { toast.error('Could not save the current file; tab kept open') }
    })()
  }, [saveTabMarkdown, navigateToFile, fileTabNavigationRef, selectedPathRef])

  const closeFileTabs = useCallback((paths: string[]) => {
    ++fileTabNavigationRef.current // A close supersedes an in-flight tab switch.
    void (async () => {
      try {
        await saveTabMarkdown(paths)
        const next = closeTabs(openFilePathsRef.current, selectedPathRef.current, paths, (path) => path)
        openFilePathsRef.current = next.tabs
        setOpenFilePaths(next.tabs)
        if (next.activeId !== selectedPathRef.current) {
          if (next.activeId) navigateToFile(next.activeId)
          else void navigateToView({ type: 'knowledge-view', mode: 'files' })
        }
      } catch { toast.error('Could not save files; tabs kept open') }
    })()
  }, [saveTabMarkdown, navigateToFile, navigateToView, fileTabNavigationRef, openFilePathsRef, selectedPathRef, setOpenFilePaths])

  // Deep-link handler kept in a ref so the useEffect below can register the
  // IPC listener (and run the one-time pending-link drain) just once on mount,
  // rather than re-running on every navigation when navigateToView's identity
  // changes.
  const navigateToViewRef = useRef(navigateToView)
  useEffect(() => { navigateToViewRef.current = navigateToView }, [navigateToView])

  // Stable across navigations (EmailView's memoized rows compare prop
  // identity) — the email view's people-note chips navigate through the ref.
  const openNoteFromEmail = useCallback((path: string) => {
    void navigateToViewRef.current({ type: 'file', path })
  }, [])

  const openSpacesLink = useCallback(async (target: SpacesLinkTarget) => {
    const outcome = await resolveSpacesLink(target)
    const navigate = navigateToViewRef.current
    switch (outcome.kind) {
      case 'invite':
        openServerDialog({ kind: 'join', inviteUrl: outcome.inviteUrl })
        void navigate({ type: 'spaces' })
        return
      case 'unknown-org':
        toast.error(`Sign in to ${outcome.orgAddress} to open this link`)
        void navigate({ type: 'spaces' })
        return
      case 'refused':
        toast.error(outcome.message)
        if (outcome.place) void navigate({ type: 'spaces', ...outcome.place })
        return
      case 'place':
        void navigate({ type: 'spaces', ...outcome.place })
    }
  }, [])

  useEffect(() => {
    const handle = (url: string) => {
      const link = parseSpacesLink(url)
      if (link) {
        void openSpacesLink(link)
        return
      }
      const view = parseDeepLink(url)
      if (view) void navigateToViewRef.current(view)
    }
    void window.ipc.invoke('app:consumePendingDeepLink', null).then(({ url }) => {
      if (url) handle(url)
    })
    return window.ipc.on('app:openUrl', ({ url }) => handle(url))
  }, [openSpacesLink])

  return {
    currentViewState, currentViewTitle, navigateToView, navigateToViewRef, navigateBack, navigateForward,
    canNavigateBack, canNavigateForward, navigateToFile, switchFileTab, closeFileTabs, openNoteFromEmail,
    openAssistantRun, openAssistant, openProjects, openEmailView, openBgTasksView, openAppsView, openAppsGrid,
    openSpace, openBrowse, openActivity, openAgents, openChart, openApps, openSpaces, openMeetingsView, openCodeView,
    appMode, selectAppMode,
  }
}
