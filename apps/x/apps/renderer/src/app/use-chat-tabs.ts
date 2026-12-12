import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { z } from 'zod'
import type { AskHumanRequestEvent, ToolPermissionAutoDecisionEvent, ToolPermissionRequestEvent } from '@x/shared/src/runs.js'
import type { SessionOrigin } from '@x/shared/src/origins.js'
import { isChatListSession } from '@x/shared/src/sessions.js'
import type { ChatTab } from '@/components/tab-bar'
import type { useSessionChat } from '@/hooks/useSessionChat'
import { ASSISTANT_TABS_KEY, readAssistantPreference, restoreAssistantTabs, writeAssistantPreference } from '@/lib/assistant-dock'
import { ASSISTANT_LAYOUT_KEY, chatLocation, restoreAssistantLayout, useAssistantLayout } from '@/lib/assistant-layout'
import {
  createEmptyChatTabViewState,
  type ChatTabViewState,
  type ChatViewportAnchorState,
  type ConversationItem,
} from '@/lib/chat-conversation'
import { subscribeSessionFeed } from '@/lib/session-chat/feed'

// The chat tabs (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step 4):
// the sessions list, the open chats and where each one is placed (the Assistant
// page, the sidebar, a floating window), the active one, and what each chat
// keeps for itself (its draft, model selection, work directory, open tool cards,
// scroll anchor and a view-state snapshot for when it is not on screen).

type ChatTabsArgs = {
  /** The run on screen (App's legacy run state and the session chat), mirrored into the active tab's view state. */
  activeRun: {
    runId: string | null
    conversation: ConversationItem[]
    currentAssistantMessage: string
    sessionChat: Pick<ReturnType<typeof useSessionChat>, 'chatState' | 'sessionId'>
    pendingAskHumanRequests: Map<string, z.infer<typeof AskHumanRequestEvent>>
    allPermissionRequests: Map<string, z.infer<typeof ToolPermissionRequestEvent>>
    permissionResponses: Map<string, 'approve' | 'deny'>
    autoPermissionDecisions: Map<string, z.infer<typeof ToolPermissionAutoDecisionEvent>>
  }
}

export function useChatTabs({ activeRun }: ChatTabsArgs) {
  const {
    runId, conversation, currentAssistantMessage, sessionChat,
    pendingAskHumanRequests, allPermissionRequests, permissionResponses, autoPermissionDecisions,
  } = activeRun

  // Runs history state
  // origin: what owns the session when something outside the runtime does
  // (a space thread). Lists that show "your chats" filter on it via
  // isChatListSession; lookups by id (tab titles, hover) use the full list.
  type RunListItem = { id: string; title?: string; createdAt: string; modifiedAt: string; agentId: string; useCase?: string; origin?: SessionOrigin }
  const [runs, setRuns] = useState<RunListItem[]>([])

  // Chat tab state
  const [chatTabs, setChatTabs] = useState<ChatTab[]>(() => {
    // Only chats that were showing somewhere come back; a chat has no
    // identity of its own until its first message, and a hidden sent one is
    // reachable from history.
    const restored = restoreAssistantTabs(readAssistantPreference(ASSISTANT_TABS_KEY))
    const layout = restoreAssistantLayout(readAssistantPreference(ASSISTANT_LAYOUT_KEY), restored.map((tab) => tab.id))
    const placed = restored.filter((tab) => chatLocation(layout, tab.id))
    if (placed.length) return placed
    return [{ id: 'default-chat-tab', runId: null, chatId: crypto.randomUUID() }]
  })
  const { layout: assistantLayout, dispatch: dispatchAssistantLayout, place: placeAssistantChat } = useAssistantLayout(chatTabs.map((tab) => tab.id))
  const [assistantPageHost, setAssistantPageHost] = useState<HTMLDivElement | null>(null)
  const [assistantHeaderHost, setAssistantHeaderHost] = useState<HTMLDivElement | null>(null)
  const chatTabsRef = useRef(chatTabs)
  // Filled during render on purpose, so callbacks read the latest (the React
  // Compiler lint first saw this when it moved out of App.tsx, 2026-12-12).
  // eslint-disable-next-line react-hooks/refs
  chatTabsRef.current = chatTabs
  // A tab's current chat identity (see ChatTab.chatId). Session-scoped maps
  // below are keyed by chatId, not tab id, so rebinding a tab to another
  // session can never leak the previous chat's draft/model/effort into it.
  const chatIdForTab = useCallback((tabId: string) => (
    chatTabsRef.current.find((t) => t.id === tabId)?.chatId ?? tabId
  ), [])
  const [activeChatTabId, setActiveChatTabId] = useState(() => {
    const saved = readAssistantPreference('rowboat-assistant-active-tab')
    if (saved && chatTabs.some((tab) => tab.id === saved)) return saved
    return assistantLayout.focused ?? assistantLayout.assistant ?? chatTabs[0].id
  })
  useEffect(() => {
    writeAssistantPreference(ASSISTANT_TABS_KEY, JSON.stringify(chatTabs))
    writeAssistantPreference('rowboat-assistant-active-tab', activeChatTabId)
  }, [chatTabs, activeChatTabId])
  const [chatViewStateByTab, setChatViewStateByTab] = useState<Record<string, ChatTabViewState>>({
    'default-chat-tab': createEmptyChatTabViewState(),
  })
  const chatViewStateByTabRef = useRef(chatViewStateByTab)
  const chatDraftsRef = useRef(new Map<string, string>())
  const draftsRestoredRef = useRef(false)
  // Saved drafts come back once, during the first render, so the first frame's
  // composer already shows them (moved as it was; see chatTabsRef above).
  /* eslint-disable react-hooks/refs */
  if (!draftsRestoredRef.current) {
    draftsRestoredRef.current = true
    for (const tab of chatTabs) {
      const draft = readAssistantPreference(`rowboat-assistant-draft:${tab.chatId}`)
      if (draft) chatDraftsRef.current.set(tab.chatId, draft)
    }
  }
  /* eslint-enable react-hooks/refs */

  const creatingSessionByChatRef = useRef(new Map<string, Promise<{ sessionId: string }>>())
  // Per-tab selection (model + effort as ONE value) — the composer reports
  // every change (settings seed included) and reads it back on remount, so
  // a tab's selection survives tab switches for the life of the app.
  const selectionByTabRef = useRef(new Map<string, { provider: string; model: string; effort?: 'low' | 'medium' | 'high' }>())
  // Work directory is per-chat. Keyed by tab id; null/absent means none set.
  const [workDirByTab, setWorkDirByTab] = useState<Record<string, string | null>>({})
  const workDirByTabRef = useRef(workDirByTab)
  // Filled during render, like chatTabsRef above.
  // eslint-disable-next-line react-hooks/refs
  workDirByTabRef.current = workDirByTab
  const [toolOpenByTab, setToolOpenByTab] = useState<Record<string, Record<string, boolean>>>({})
  const [chatViewportAnchorByTab, setChatViewportAnchorByTab] = useState<Record<string, ChatViewportAnchorState>>({})
  const activeChatTabIdRef = useRef(activeChatTabId)
  // Filled during render, like chatTabsRef above.
  // eslint-disable-next-line react-hooks/refs
  activeChatTabIdRef.current = activeChatTabId
  const setChatDraftForTab = useCallback((tabId: string, text: string) => {
    const chatId = chatIdForTab(tabId)
    if (text) {
      chatDraftsRef.current.set(chatId, text)
    } else {
      chatDraftsRef.current.delete(chatId)
    }
    writeAssistantPreference(`rowboat-assistant-draft:${chatId}`, text || null)
  }, [chatIdForTab])
  // Persist a run's work directory to its per-run sidecar config file. The agent
  // runtime reads this same file (config/workdir-<runId>.json) on each turn.
  const persistRunWorkDir = useCallback(async (runId: string, value: string | null) => {
    try {
      await window.ipc.invoke('workspace:writeFile', {
        path: `config/workdir-${runId}.json`,
        data: JSON.stringify(value ? { path: value } : {}, null, 2),
      })
    } catch (err) {
      // Best effort: the chat still runs in the folder; only remembering it for next time failed.
      console.error('Failed to persist work directory for run', runId, err)
    }
  }, [])
  // Read a run's persisted work directory (used when (re)opening a run into a tab).
  const loadRunWorkDir = useCallback(async (runId: string): Promise<string | null> => {
    try {
      const result = await window.ipc.invoke('workspace:readFile', { path: `config/workdir-${runId}.json` })
      const parsed = JSON.parse(result.data)
      const value = typeof parsed?.path === 'string' ? parsed.path.trim() : ''
      return value || null
    } catch {
      return null
    }
  }, [])
  const setTabWorkDir = useCallback((tabId: string, value: string | null) => {
    setWorkDirByTab((prev) => ({ ...prev, [tabId]: value }))
    // If the tab is already bound to a run, persist immediately so the change
    // applies to that chat's subsequent messages.
    const runId = chatTabsRef.current.find((t) => t.id === tabId)?.runId
    if (runId) void persistRunWorkDir(runId, value)
  }, [persistRunWorkDir])
  // `undefined` = no explicit user choice — TurnConversation then applies the
  // per-tool default (coding-run cards open, everything else closed).
  const isToolOpenForTab = useCallback((tabId: string, toolId: string): boolean | undefined => {
    return toolOpenByTab[tabId]?.[toolId]
  }, [toolOpenByTab])
  const setToolOpenForTab = useCallback((tabId: string, toolId: string, open: boolean) => {
    setToolOpenByTab((prev) => {
      const prevForTab = prev[tabId] ?? {}
      if (prevForTab[toolId] === open) return prev
      return {
        ...prev,
        [tabId]: {
          ...prevForTab,
          [toolId]: open,
        },
      }
    })
  }, [])
  const setChatViewportAnchor = useCallback((tabId: string, messageId: string | null) => {
    setChatViewportAnchorByTab((prev) => {
      const prevForTab = prev[tabId]
      return {
        ...prev,
        [tabId]: {
          messageId,
          requestKey: (prevForTab?.requestKey ?? 0) + 1,
        },
      }
    })
  }, [])
  const getChatTabTitle = useCallback((tab: ChatTab) => {
    if (!tab.runId) {
      const draft = chatDraftsRef.current.get(tab.chatId)?.trim()
      return draft ? `Draft: ${draft.slice(0, 48)}` : 'New chat'
    }
    return runs.find(r => r.id === tab.runId)?.title || '(Untitled chat)'
  }, [runs])


  useEffect(() => {
    chatViewStateByTabRef.current = chatViewStateByTab
  }, [chatViewStateByTab])

  useEffect(() => {
    const snapshot: ChatTabViewState = {
      runId,
      conversation,
      currentAssistantMessage,
      // The legacy mirrors this snapshot is built from never carried usage,
      // so inactive tabs showed zero tokens; take it from the live session
      // store instead.
      sessionUsage: sessionChat.chatState?.sessionUsage ?? {},
      pendingAskHumanRequests: new Map(pendingAskHumanRequests),
      allPermissionRequests: new Map(allPermissionRequests),
      permissionResponses: new Map(permissionResponses),
      autoPermissionDecisions: new Map(autoPermissionDecisions),
    }
    const liveSnapshot = sessionChat.sessionId === runId && sessionChat.chatState
      ? { runId, ...sessionChat.chatState } : snapshot
    setChatViewStateByTab((prev) => ({ ...prev, [activeChatTabId]: liveSnapshot }))
  }, [
    activeChatTabId,
    runId,
    conversation,
    currentAssistantMessage,
    sessionChat.chatState,
    sessionChat.sessionId,
    pendingAskHumanRequests,
    allPermissionRequests,
    permissionResponses,
    autoPermissionDecisions,
  ])

  useEffect(() => {
    const tabIds = new Set(chatTabs.map((tab) => tab.id))
    setChatViewStateByTab((prev) => {
      let changed = false
      const next: Record<string, ChatTabViewState> = {}
      for (const [tabId, state] of Object.entries(prev)) {
        if (tabIds.has(tabId)) {
          next[tabId] = state
        } else {
          changed = true
        }
      }
      for (const tabId of tabIds) {
        if (!next[tabId]) {
          next[tabId] = createEmptyChatTabViewState()
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [chatTabs])

  useEffect(() => {
    const tabIds = new Set(chatTabs.map((tab) => tab.id))
    setChatViewportAnchorByTab((prev) => {
      let changed = false
      const next: Record<string, ChatViewportAnchorState> = {}
      for (const [tabId, state] of Object.entries(prev)) {
        if (tabIds.has(tabId)) {
          next[tabId] = state
        } else {
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [chatTabs])

  // Load runs list (all pages)
  const loadRuns = useCallback(async () => {
    try {
      const { sessions } = await window.ipc.invoke('sessions:list', {})
      setRuns(sessions.map((entry) => ({
        id: entry.sessionId,
        title: entry.title ?? 'New chat',
        createdAt: entry.createdAt,
        modifiedAt: entry.updatedAt,
        agentId: entry.lastAgentId ?? 'copilot',
        ...(entry.origin ? { origin: entry.origin } : {}),
      })))
    } catch (err) {
      console.error('Failed to load sessions:', err)
    }
  }, [])

  // Load runs on mount
  useEffect(() => {
    loadRuns()
  }, [loadRuns])

  // Keep the runs list live: the session index publishes index-changed on
  // every write (session created, turn settled, title change, delete), so the
  // list stays current without re-fetching.
  useEffect(() => {
    return subscribeSessionFeed((event) => {
      if (event.kind !== 'index-changed') return
      setRuns((prev) => {
        if (event.entry === null) {
          return prev.filter((run) => run.id !== event.sessionId)
        }
        const next: RunListItem = {
          id: event.entry.sessionId,
          title: event.entry.title ?? 'New chat',
          createdAt: event.entry.createdAt,
          modifiedAt: event.entry.updatedAt,
          agentId: event.entry.lastAgentId ?? 'copilot',
          ...(event.entry.origin ? { origin: event.entry.origin } : {}),
        }
        // Re-sort: chat-header slices the top of this list without sorting,
        // so it must stay newest-first like sessions:list.
        const recency = (run: RunListItem) => {
          const ms = new Date(run.modifiedAt).getTime()
          return Number.isNaN(ms) ? 0 : ms
        }
        return [...prev.filter((run) => run.id !== next.id), next]
          .sort((a, b) => recency(b) - recency(a))
      })
    })
  }, [])

  // The person's own chats — what every "recent chats" surface lists. Space
  // threads and other owned sessions stay in `runs` (tab titles, the history
  // pane's explicit filter) but out of these. One predicate, applied to the
  // seed and to every feed event above, so seed and feed never disagree.
  const chatRuns = useMemo(() => runs.filter(isChatListSession), [runs])

  return {
    runs, setRuns, chatRuns, loadRuns, chatTabs, setChatTabs, chatTabsRef,
    assistantLayout, dispatchAssistantLayout, placeAssistantChat,
    assistantPageHost, setAssistantPageHost, assistantHeaderHost, setAssistantHeaderHost, chatIdForTab,
    activeChatTabId, setActiveChatTabId, activeChatTabIdRef, chatViewStateByTab, chatDraftsRef, creatingSessionByChatRef,
    selectionByTabRef, workDirByTab, setWorkDirByTab, workDirByTabRef, setChatDraftForTab, persistRunWorkDir, loadRunWorkDir,
    setTabWorkDir, isToolOpenForTab, setToolOpenForTab, chatViewportAnchorByTab, setChatViewportAnchor, getChatTabTitle,
  }
}
