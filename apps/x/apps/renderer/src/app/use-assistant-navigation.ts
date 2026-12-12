import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import { DEFAULT_BASE_CONFIG } from '@/components/bases-view'
import type { useSessionChat } from '@/hooks/useSessionChat'
import { isToolCall, type ToolCall } from '@/lib/chat-conversation'
import { BASES_DEFAULT_TAB_PATH, isBaseFilePath } from '@/app/files'
import type { useBackgroundTasks } from '@/app/use-background-tasks'
import type { useFileEditor } from '@/app/use-file-editor'
import type { useNavigation } from '@/app/use-navigation'
import type { useViewState } from '@/app/use-view-state'

// The assistant opening things (moved out of App.tsx, 2026-12-12, "splitting
// App.tsx" step 3): its app-navigation results (open a note, a view, an item,
// an app; update or create a base), from the legacy runs:events path and the
// session chat alike, and the decks and spreadsheets it writes, opened when new.

type AssistantNavigationArgs = {
  view: Pick<ReturnType<typeof useViewState>,
    'selectedPath' | 'setBgTaskInitialSlug' | 'setBgTaskSlugVersion' | 'setAppInitialId' | 'setAppIdVersion'>
  navigation: Pick<ReturnType<typeof useNavigation>,
    'navigateToView' | 'navigateToFile' | 'openProjects' | 'openAppsGrid' | 'openSpaces' | 'openBgTasksView' | 'openAppsView'>
  editor: Pick<ReturnType<typeof useFileEditor>, 'setBaseConfigByPath'>
  /** The session chat on screen: its completed tool calls are what the assistant did. */
  sessionChat: Pick<ReturnType<typeof useSessionChat>, 'chatState'>
  runId: string | null
  /** Where the legacy runs:events path leaves a result (App's handleRunEvent). */
  pendingAppNavRef: RefObject<Record<string, unknown> | null>
  /** During a call, a navigation the user must see minimizes the call view. */
  inCallRef: RefObject<boolean>
  setCallMinimized: Dispatch<SetStateAction<boolean>>
  /** An open-item for a background task named only by its name is matched here. */
  bgTaskSummaries: ReturnType<typeof useBackgroundTasks>['bgTaskSummaries']
}

export function useAssistantNavigation({
  view, navigation, editor, sessionChat, runId, pendingAppNavRef, inCallRef, setCallMinimized, bgTaskSummaries,
}: AssistantNavigationArgs) {
  const { selectedPath, setBgTaskInitialSlug, setBgTaskSlugVersion, setAppInitialId, setAppIdVersion } = view
  const { navigateToView, navigateToFile, openProjects, openAppsGrid, openSpaces, openBgTasksView, openAppsView } = navigation
  const { setBaseConfigByPath } = editor
  // External search set by app-navigation tool (passed to BasesView)
  const [externalBaseSearch, setExternalBaseSearch] = useState<string | undefined>(undefined)

  // Apply an app-navigation tool result to the UI. Shared by both event
  // paths (legacy runs:events and the session-chat turn runtime).
  const applyAppNavigation = useCallback((result: Record<string, unknown>) => {
    // During a call, navigation must be VISIBLE: the full-screen call view
    // would cover the very thing being shown — collapse it to the pill —
    // and if the user is in another app, bring Rowboat forward.
    const visibleActions = ['open-note', 'open-view', 'read-view', 'open-item', 'update-base-view', 'create-base']
    if (inCallRef.current && visibleActions.includes(result.action as string)) {
      setCallMinimized(true)
      void window.ipc.invoke('app:focusMainWindow', null).catch(() => {})
    }

    // Views the assistant can open (or auto-open while reading them via
    // read-view — the user should SEE what's being read).
    const navigateToNamedView = (view: string) => {
      switch (view) {
        case 'graph': void navigateToView({ type: 'graph' }); break
        case 'bases': void navigateToView({ type: 'file', path: BASES_DEFAULT_TAB_PATH }); break
        case 'home': void navigateToView({ type: 'home' }); break
        case 'email': void navigateToView({ type: 'email' }); break
        case 'meetings': void navigateToView({ type: 'meetings' }); break
        case 'live-notes': void navigateToView({ type: 'live-notes' }); break
        case 'bg-tasks': void navigateToView({ type: 'bg-tasks' }); break
        case 'chat-history': void navigateToView({ type: 'chat-history' }); break
        case 'knowledge': void navigateToView({ type: 'knowledge-view' }); break
        case 'workspace': openProjects(); break
        case 'code': void navigateToView({ type: 'code' }); break
        case 'apps': openAppsGrid(); break
        // Through openSpaces, like the nav item: a bare spaces view state would
        // reset the rail and close whatever discussion was open.
        case 'spaces': void openSpaces(); break
      }
    }

    switch (result.action) {
      case 'open-note':
        navigateToFile(result.path as string)
        break
      case 'open-view':
      case 'read-view':
        // A read-view email search runs against the whole mailbox, so drive
        // the email view's own search box with the same query — matched
        // threads get real rows even when they're outside the synced inbox
        // (and a follow-up open-item can then select them).
        if (result.action === 'read-view' && result.view === 'email' && typeof result.query === 'string' && result.query.trim()) {
          void navigateToView({ type: 'email', searchQuery: result.query.trim() })
        } else {
          navigateToNamedView(result.view as string)
        }
        break
      case 'open-item': {
        switch (result.kind) {
          case 'email-thread':
            void navigateToView({ type: 'email', threadId: result.threadId as string })
            break
          case 'note':
            navigateToFile(result.path as string)
            break
          case 'bg-task': {
            // A background task opens on the Background tasks page (2026-12-10): the 'task' view
            // looks it up in the old agent-schedule list, where a task made since is not, so it
            // fell back to the chat. A result from before taskSlug existed is matched by name.
            const slug = (result.taskSlug as string | undefined)
              ?? bgTaskSummaries.find((t) => t.name === result.taskName)?.slug
              ?? null
            setBgTaskInitialSlug(slug)
            setBgTaskSlugVersion((v) => v + 1)
            openBgTasksView()
            break
          }
          case 'session':
            void navigateToView({ type: 'chat', runId: result.sessionId as string })
            break
        }
        break
      }
      case 'open-app':
        if (result.appId) {
          setAppInitialId(result.appId as string)
          setAppIdVersion((v) => v + 1)
          openAppsView()
        }
        break
      case 'update-base-view': {
        // Navigate to bases if not already there
        const targetPath = selectedPath && isBaseFilePath(selectedPath) ? selectedPath : BASES_DEFAULT_TAB_PATH
        if (!selectedPath || !isBaseFilePath(selectedPath)) {
          void navigateToView({ type: 'file', path: BASES_DEFAULT_TAB_PATH })
        }

        // Apply updates to the base config
        const updates = result.updates as Record<string, unknown> | undefined
        if (updates) {
          setBaseConfigByPath(prev => {
            const current = prev[targetPath] ?? { ...DEFAULT_BASE_CONFIG }
            const next = { ...current }

            // Apply filter updates
            const filterUpdates = updates.filters as Record<string, unknown> | undefined
            if (filterUpdates) {
              if (filterUpdates.clear) {
                next.filters = []
              }
              if (filterUpdates.set) {
                next.filters = filterUpdates.set as Array<{ category: string; value: string }>
              }
              if (filterUpdates.add) {
                const toAdd = filterUpdates.add as Array<{ category: string; value: string }>
                const existing = next.filters
                for (const f of toAdd) {
                  if (!existing.some(e => e.category === f.category && e.value === f.value)) {
                    existing.push(f)
                  }
                }
              }
              if (filterUpdates.remove) {
                const toRemove = filterUpdates.remove as Array<{ category: string; value: string }>
                next.filters = next.filters.filter(
                  e => !toRemove.some(r => r.category === e.category && r.value === e.value)
                )
              }
            }

            // Apply column updates
            const colUpdates = updates.columns as Record<string, unknown> | undefined
            if (colUpdates) {
              if (colUpdates.set) {
                next.visibleColumns = colUpdates.set as string[]
              }
              if (colUpdates.add) {
                const toAdd = colUpdates.add as string[]
                for (const col of toAdd) {
                  if (!next.visibleColumns.includes(col)) next.visibleColumns.push(col)
                }
              }
              if (colUpdates.remove) {
                const toRemove = new Set(colUpdates.remove as string[])
                next.visibleColumns = next.visibleColumns.filter(c => !toRemove.has(c))
              }
            }

            // Apply sort
            if (updates.sort) {
              next.sort = updates.sort as { field: string; dir: 'asc' | 'desc' }
            }

            return { ...prev, [targetPath]: next }
          })

          // Apply search externally
          if (updates.search !== undefined) {
            setExternalBaseSearch(updates.search as string || undefined)
          }
        }
        break
      }
      case 'create-base':
        if (result.path) {
          navigateToFile(result.path as string)
        }
        break
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bgTaskSummaries, navigateToFile, navigateToView, openAppsGrid, openBgTasksView, openProjects, openSpaces, selectedPath])

  // Legacy runs:events path: handleRunEvent stashes the result in a ref;
  // polled every render (the triggering event always causes one).
  useEffect(() => {
    const result = pendingAppNavRef.current
    if (!result) return
    pendingAppNavRef.current = null
    applyAppNavigation(result)
  })

  // Turn-runtime path: the session-chat store surfaces tool results in the
  // conversation; apply newly completed app-navigation calls exactly once.
  // On session switch/load, everything already in the transcript happened in
  // the past — seed as processed without replaying navigations.
  const processedAppNavRef = useRef<{ key: string | null; ids: Set<string> }>({ key: null, ids: new Set() })
  useEffect(() => {
    const conversation = sessionChat.chatState?.conversation
    if (!conversation) return
    const completed = conversation.filter(
      (item): item is ToolCall => isToolCall(item) && item.name === 'app-navigation' && item.status === 'completed'
    )
    if (processedAppNavRef.current.key !== runId) {
      processedAppNavRef.current = { key: runId, ids: new Set(completed.map((t) => t.id)) }
      return
    }
    for (const tool of completed) {
      if (processedAppNavRef.current.ids.has(tool.id)) continue
      processedAppNavRef.current.ids.add(tool.id)
      const result = tool.result as Record<string, unknown> | undefined
      if (result && result.success) applyAppNavigation(result)
    }
  }, [sessionChat.chatState?.conversation, runId, applyAppNavigation])

  // Deck auto-open / refresh: when the assistant writes a .pptx inside the
  // workspace, open the editor on a brand-new deck (deck-create) and tell an
  // already-open editor the file changed underneath it. Same seeding semantics
  // as app-navigation above: transcript entries present on session switch are
  // marked processed without replaying.
  const processedDeckToolsRef = useRef<{ key: string | null; ids: Set<string> }>({ key: null, ids: new Set() })
  useEffect(() => {
    const conversation = sessionChat.chatState?.conversation
    if (!conversation) return
    const completed = conversation.filter(
      (item): item is ToolCall =>
        isToolCall(item) &&
        (item.name === 'deck-create' ||
          item.name === 'deck-add-slide' ||
          item.name === 'deck-edit-slide' ||
          item.name === 'deck-restructure' ||
          item.name === 'deck-restyle') &&
        item.status === 'completed'
    )
    if (processedDeckToolsRef.current.key !== runId) {
      processedDeckToolsRef.current = { key: runId, ids: new Set(completed.map((t) => t.id)) }
      return
    }
    for (const tool of completed) {
      if (processedDeckToolsRef.current.ids.has(tool.id)) continue
      processedDeckToolsRef.current.ids.add(tool.id)
      const result = tool.result as Record<string, unknown> | undefined
      if (result && result.success && typeof result.workspaceRelPath === 'string') {
        // Only a brand-new deck steals the view; edits to an existing one
        // must not yank the user away from what they are doing.
        if (tool.name === 'deck-create') {
          void navigateToView({ type: 'file', path: result.workspaceRelPath })
        }
        // If the editor is already open on this file the navigation is a
        // no-op, and the workspace watcher only covers allowlisted roots —
        // so tell the editor directly that the file changed.
        window.dispatchEvent(new CustomEvent('rowboat:deck-touched', { detail: { path: result.workspaceRelPath } }))
      }
    }
  }, [sessionChat.chatState?.conversation, runId, navigateToView])

  // Spreadsheet auto-open / refresh: when the assistant writes a spreadsheet
  // inside the workspace, open the viewer on a brand-new file
  // (spreadsheet-create) and tell an already-open viewer the file changed
  // underneath it. Same seeding semantics as app-navigation above: transcript
  // entries present on session switch are marked processed without replaying.
  const processedSpreadsheetToolsRef = useRef<{ key: string | null; ids: Set<string> }>({ key: null, ids: new Set() })
  useEffect(() => {
    const conversation = sessionChat.chatState?.conversation
    if (!conversation) return
    const completed = conversation.filter(
      (item): item is ToolCall =>
        isToolCall(item) &&
        (item.name === 'spreadsheet-create' || item.name === 'spreadsheet-edit') &&
        item.status === 'completed'
    )
    if (processedSpreadsheetToolsRef.current.key !== runId) {
      processedSpreadsheetToolsRef.current = { key: runId, ids: new Set(completed.map((t) => t.id)) }
      return
    }
    for (const tool of completed) {
      if (processedSpreadsheetToolsRef.current.ids.has(tool.id)) continue
      processedSpreadsheetToolsRef.current.ids.add(tool.id)
      const result = tool.result as Record<string, unknown> | undefined
      if (result && result.success && typeof result.workspaceRelPath === 'string') {
        // Only a brand-new spreadsheet steals the view; edits to an existing
        // one must not yank the user away from what they are doing.
        if (tool.name === 'spreadsheet-create') {
          void navigateToView({ type: 'file', path: result.workspaceRelPath })
        }
        // If the viewer is already open on this file the navigation is a
        // no-op, and the workspace watcher only covers allowlisted roots —
        // so tell the viewer directly that the file changed.
        window.dispatchEvent(new CustomEvent('rowboat:spreadsheet-touched', { detail: { path: result.workspaceRelPath } }))
      }
    }
  }, [sessionChat.chatState?.conversation, runId, navigateToView])

  return { externalBaseSearch, setExternalBaseSearch }
}
