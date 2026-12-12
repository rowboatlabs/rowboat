import { useCallback, useEffect } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { z } from 'zod'
import type { AskHumanRequestEvent, ToolPermissionAutoDecisionEvent, ToolPermissionRequestEvent } from '@x/shared/src/runs.js'
import type { ModelSelection } from '@/components/chat-input-with-mentions'
import type { ChatTab } from '@/components/tab-bar'
import { createAssistantTab } from '@/lib/assistant-dock'
import { chatLocation, defaultWindowSize, type ChatLocation } from '@/lib/assistant-layout'
import type { ConversationItem } from '@/lib/chat-conversation'
import { closeTabs } from '@/lib/close-tabs'
import type { useChatTabs } from '@/app/use-chat-tabs'
import type { Section } from '@/app/view-state'

// Which chat is active and where each chat shows (moved out of App.tsx,
// 2026-12-12, "splitting App.tsx" step 4): activating, adding, switching and
// closing chats, binding one to a session, a new chat in a given place,
// moving a chat between the Assistant page and the sidebar, the sidebar's
// toggle, and opening the browser beside a chat.

type PermissionMaps = {
  setPendingAskHumanRequests: Dispatch<SetStateAction<Map<string, z.infer<typeof AskHumanRequestEvent>>>>
  setAllPermissionRequests: Dispatch<SetStateAction<Map<string, z.infer<typeof ToolPermissionRequestEvent>>>>
  setPermissionResponses: Dispatch<SetStateAction<Map<string, 'approve' | 'deny'>>>
  setAutoPermissionDecisions: Dispatch<SetStateAction<Map<string, z.infer<typeof ToolPermissionAutoDecisionEvent>>>>
}

type ChatPlacementArgs = {
  tabs: Pick<ReturnType<typeof useChatTabs>,
    'chatTabs' | 'setChatTabs' | 'chatTabsRef' | 'activeChatTabIdRef' | 'setActiveChatTabId' | 'chatDraftsRef' |
    'selectionByTabRef' | 'assistantLayout' | 'dispatchAssistantLayout' | 'placeAssistantChat' | 'setChatDraftForTab' | 'setRuns'>
  /** Activating a chat loads its run, or clears App's legacy run state for an empty one. */
  run: PermissionMaps & {
    loadRun: (id: string) => Promise<void>
    loadRunRequestIdRef: RefObject<number>
    setRunId: Dispatch<SetStateAction<string | null>>
    setConversation: Dispatch<SetStateAction<ConversationItem[]>>
    setCurrentAssistantMessage: Dispatch<SetStateAction<string>>
    setIsProcessing: Dispatch<SetStateAction<boolean>>
    setIsStopping: Dispatch<SetStateAction<boolean>>
  }
  /** Switching chats ends a push-to-talk recording in progress. */
  cancelRecordingIfActive: () => void
  /** The composer shows the activated chat's draft. */
  setPresetMessage: Dispatch<SetStateAction<string | undefined>>
  /** A deleted chat unbinds the companion too. */
  hoverRunIdRef: RefObject<string | null>
  setHoverRunId: Dispatch<SetStateAction<string | null>>
  closeAllSections: () => void
  section: Section | null
  isFullScreenChat: boolean
  isBrowserOpen: boolean
  setIsBrowserOpen: Dispatch<SetStateAction<boolean>>
  setIsRightPaneMaximized: Dispatch<SetStateAction<boolean>>
}

export function useChatPlacement({
  tabs, run, cancelRecordingIfActive, setPresetMessage, hoverRunIdRef, setHoverRunId,
  closeAllSections, section, isFullScreenChat, isBrowserOpen, setIsBrowserOpen, setIsRightPaneMaximized,
}: ChatPlacementArgs) {
  const {
    chatTabs, setChatTabs, chatTabsRef, activeChatTabIdRef, setActiveChatTabId, chatDraftsRef, selectionByTabRef,
    assistantLayout, dispatchAssistantLayout, placeAssistantChat, setChatDraftForTab, setRuns,
  } = tabs
  const {
    loadRun, loadRunRequestIdRef, setRunId, setConversation, setCurrentAssistantMessage, setIsProcessing, setIsStopping,
    setPendingAskHumanRequests, setAllPermissionRequests, setPermissionResponses, setAutoPermissionDecisions,
  } = run
  const dismissBrowserOverlay = useCallback(() => {
    setIsBrowserOpen(false)
  }, [setIsBrowserOpen])

  const activateAssistantTab = useCallback((tab: ChatTab) => {
    cancelRecordingIfActive()
    setPresetMessage(chatDraftsRef.current.get(tab.chatId))
    activeChatTabIdRef.current = tab.id
    setActiveChatTabId(tab.id)
    if (tab.runId) void loadRun(tab.runId)
    else {
      loadRunRequestIdRef.current += 1
      setRunId(null)
      setConversation([])
      setCurrentAssistantMessage('')
      setIsProcessing(false)
      setIsStopping(false)
      setPendingAskHumanRequests(new Map())
      setAllPermissionRequests(new Map())
      setPermissionResponses(new Map())
      setAutoPermissionDecisions(new Map())
    }
  }, [cancelRecordingIfActive, loadRun, activeChatTabIdRef, chatDraftsRef, loadRunRequestIdRef, setActiveChatTabId, setAllPermissionRequests, setAutoPermissionDecisions, setConversation, setCurrentAssistantMessage, setIsProcessing, setIsStopping, setPendingAskHumanRequests, setPermissionResponses, setPresetMessage, setRunId])

  useEffect(() => {
    const initialTab = chatTabsRef.current.find((tab) => tab.id === activeChatTabIdRef.current)
    if (initialTab?.runId) activateAssistantTab(initialTab)
  }, [activateAssistantTab, activeChatTabIdRef, chatTabsRef])

  const addAssistantTab = useCallback((initialSelection?: ModelSelection | null, activate = true) => {
    const tab = createAssistantTab()
    if (initialSelection) selectionByTabRef.current.set(tab.chatId, initialSelection)
    chatTabsRef.current = [...chatTabsRef.current, tab]
    setChatTabs(chatTabsRef.current)
    if (activate) activateAssistantTab(tab)
    return tab
  }, [activateAssistantTab, chatTabsRef, selectionByTabRef, setChatTabs])

  const switchChatTab = useCallback((tabId: string) => {
    const tab = chatTabsRef.current.find((entry) => entry.id === tabId)
    if (!tab || tabId === activeChatTabIdRef.current) return
    activateAssistantTab(tab)
  }, [activateAssistantTab, activeChatTabIdRef, chatTabsRef])

  const closeChatTabs = useCallback((ids: string[]) => {
    for (const id of ids) dispatchAssistantLayout({ type: 'close', id })
    const next = closeTabs(chatTabsRef.current, activeChatTabIdRef.current, ids, (tab) => tab.id)
    if (!next.activeId) return // Keep one chat, matching the tab strip's close rules.
    switchChatTab(next.activeId)
    chatTabsRef.current = next.tabs
    setChatTabs(next.tabs)
  }, [switchChatTab, dispatchAssistantLayout, activeChatTabIdRef, chatTabsRef, setChatTabs])

  // Closing a chat from a container drops its tab: a sent conversation lives
  // on in history; an unsent one had no identity to keep.
  const closeAssistantChat = useCallback((id: string) => {
    const tab = chatTabsRef.current.find((entry) => entry.id === id)
    if (tab && !tab.runId) setChatDraftForTab(tab.id, '')
    closeChatTabs([id])
  }, [closeChatTabs, setChatDraftForTab, chatTabsRef])

  // Reuse an existing session tab, or open a new one without replacing a draft.
  const bindChatToRun = useCallback((rid: string) => {
    const existing = chatTabsRef.current.find((tab) => tab.runId === rid)
    if (existing) { switchChatTab(existing.id); return }
    const active = chatTabsRef.current.find((t) => t.id === activeChatTabIdRef.current)
    if (active?.runId === rid) return
    const tab = createAssistantTab(rid)
    chatTabsRef.current = [...chatTabsRef.current, tab]
    setChatTabs(chatTabsRef.current)
    activateAssistantTab(tab)
  }, [switchChatTab, activateAssistantTab, activeChatTabIdRef, chatTabsRef, setChatTabs])

  const newChatAt = useCallback((location: ChatLocation, replacing?: string, selection?: ModelSelection | null, activate = true) => {
    const tab = addAssistantTab(selection, activate)
    dispatchAssistantLayout({ type: 'place', id: tab.id, location, replacing, size: defaultWindowSize() })
    return tab
  }, [addAssistantTab, dispatchAssistantLayout])

  // The Assistant page always holds a conversation — a fresh one when its
  // chat was moved out before the last quit.
  useEffect(() => {
    if (!assistantLayout.assistant) newChatAt('assistant', undefined, undefined, false)
  }, [assistantLayout.assistant, newChatAt])

  const handleNewChatTab = useCallback(() => {
    newChatAt('assistant')
    dismissBrowserOverlay()
    closeAllSections()
  }, [newChatAt, dismissBrowserOverlay, closeAllSections])

  const handleNewChatTabInSidebar = useCallback((selection?: ModelSelection | null) => {
    newChatAt('sidebar', undefined, selection)
  }, [newChatAt])

  // A chat was deleted (sessions:delete succeeded): drop it from the recents
  // list, and if it was the one on screen, reset the chat surface in place to
  // a fresh conversation so a dead transcript never stays visible.
  const handleRunDeleted = useCallback((rid: string) => {
    setRuns((prev) => prev.filter((r) => r.id !== rid))
    // The companion must not keep pointing at a deleted conversation.
    if (hoverRunIdRef.current === rid) {
      hoverRunIdRef.current = null
      setHoverRunId(null)
    }
    const openTab = chatTabs.find((t) => t.runId === rid)
    if (!openTab) return
    // The Assistant page always shows a conversation, so a fresh one takes the
    // dead transcript's place there — and anywhere when it was the last chat.
    const location = chatLocation(assistantLayout, openTab.id)
    if (location === 'assistant' || chatTabs.length === 1) newChatAt(location ?? 'assistant', openTab.id)
    closeChatTabs([openTab.id])
  }, [chatTabs, assistantLayout, newChatAt, closeChatTabs, hoverRunIdRef, setHoverRunId, setRuns])

  const handleCloseBrowser = useCallback(() => {
    setIsBrowserOpen(false)
  }, [setIsBrowserOpen])

  const moveAssistantChat = useCallback((id: string, location: ChatLocation) => {
    const tab = chatTabsRef.current.find((entry) => entry.id === id)
    if (!tab) return
    // Moving the Assistant page's chat out leaves a fresh one behind (placed
    // first so the moved chat keeps focus).
    if (assistantLayout.assistant === id && location !== 'assistant') newChatAt('assistant', undefined, undefined, false)
    dispatchAssistantLayout({ type: 'place', id, location, size: defaultWindowSize() })
    if (location === 'assistant') { dismissBrowserOverlay(); closeAllSections() }
    activateAssistantTab(tab)
  }, [assistantLayout.assistant, newChatAt, activateAssistantTab, dismissBrowserOverlay, closeAllSections, dispatchAssistantLayout, chatTabsRef])

  const handleOpenBrowser = useCallback(() => {
    if (isFullScreenChat && assistantLayout.assistant) {
      moveAssistantChat(assistantLayout.assistant, 'sidebar')
    } else if (assistantLayout.sidebar) {
      dispatchAssistantLayout({ type: 'show-sidebar' })
      switchChatTab(assistantLayout.sidebar)
    } else {
      newChatAt('sidebar')
    }
    setIsRightPaneMaximized(false)
    setIsBrowserOpen(true)
  }, [isFullScreenChat, assistantLayout.assistant, assistantLayout.sidebar, moveAssistantChat, dispatchAssistantLayout, switchChatTab, newChatAt, setIsBrowserOpen, setIsRightPaneMaximized])

  const handleToggleBrowser = useCallback(() => {
    if (isBrowserOpen) handleCloseBrowser()
    else handleOpenBrowser()
  }, [isBrowserOpen, handleCloseBrowser, handleOpenBrowser])

  // Surfaces that hand a conversation to the sidebar (quick-ask, email
  // drafts, Home items). Projects keeps its own session-bound pane,
  // so the request is a no-op there.
  const showChatInSidebar = useCallback((tabId: string) => {
    if (section === 'code') return
    placeAssistantChat(tabId, 'sidebar')
  }, [section, placeAssistantChat])
  const openRunInSidebar = useCallback((rid: string) => {
    bindChatToRun(rid)
    const tab = chatTabsRef.current.find((entry) => entry.runId === rid)
    if (tab) showChatInSidebar(tab.id)
  }, [bindChatToRun, showChatInSidebar, chatTabsRef])

  // Cmd+L hides the sidebar without closing its chat. The same tab and session
  // return when it is reopened, just as the Assistant page does after navigation.
  const toggleChatSidebar = useCallback(() => {
    if (assistantLayout.sidebar && assistantLayout.sidebarVisible) dispatchAssistantLayout({ type: 'hide-sidebar' })
    else if (assistantLayout.sidebar) {
      dispatchAssistantLayout({ type: 'show-sidebar' })
      switchChatTab(assistantLayout.sidebar)
    }
    else if (isFullScreenChat && assistantLayout.assistant) moveAssistantChat(assistantLayout.assistant, 'sidebar')
    else newChatAt('sidebar')
  }, [assistantLayout.sidebar, assistantLayout.sidebarVisible, assistantLayout.assistant, isFullScreenChat, switchChatTab, moveAssistantChat, newChatAt, dispatchAssistantLayout])

  const selectChatAt = useCallback((id: string, location: ChatLocation, replacing?: string) => {
    let tab = chatTabsRef.current.find((entry) => entry.id === id || entry.runId === id)
    if (!tab) {
      tab = createAssistantTab(id)
      chatTabsRef.current = [...chatTabsRef.current, tab]
      setChatTabs(chatTabsRef.current)
    }
    placeAssistantChat(tab.id, location, replacing)
    activateAssistantTab(tab)
  }, [placeAssistantChat, activateAssistantTab, chatTabsRef, setChatTabs])

  return {
    dismissBrowserOverlay, activateAssistantTab, addAssistantTab, switchChatTab, closeChatTabs, closeAssistantChat,
    bindChatToRun, newChatAt, handleNewChatTab, handleNewChatTabInSidebar, handleRunDeleted, handleCloseBrowser,
    moveAssistantChat, handleOpenBrowser, handleToggleBrowser, showChatInSidebar, openRunInSidebar, toggleChatSidebar, selectChatAt,
  }
}
