import { useCallback, useEffect } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Mention, PromptInputMessage } from '@/components/ai-elements/prompt-input'
import type { PermissionMode, StagedAttachment } from '@/components/chat-input-with-mentions'
import { toast } from '@/components/kit/toast'
import { queuedMessageText } from '@/components/chat-session'
import { isToolCall } from '@/lib/chat-conversation'
import { COMPOSIO_DISPLAY_NAMES as composioDisplayNames } from '@x/shared/src/composio.js'
import type { useVoiceTTS } from '@/hooks/useVoiceTTS'
import type { useChatRunState } from '@/app/use-chat-run-state'
import type { useChatTabs } from '@/app/use-chat-tabs'

// What the user does to the active run (moved out of App.tsx, 2026-12-12,
// "splitting App.tsx" step 4b): stop it (its queued messages come back into
// the composer), take a queued message back or drop it, answer a permission,
// code-permission or ask-human request, and continue after a Composio
// toolkit connects.

type ChatControlsArgs = {
  runState: Pick<ReturnType<typeof useChatRunState>,
    'runId' | 'sessionChat' | 'setConversation' | 'setIsStopping' | 'setStopClickedAt' | 'setPresetMessage'>
  /** Composio's continue sends through the composer's submit (App's handlePromptSubmit, late-bound). */
  handlePromptSubmitRef: RefObject<((message: PromptInputMessage, mentions?: Mention[], stagedAttachments?: StagedAttachment[], searchEnabled?: boolean, codeMode?: 'claude' | 'codex', permissionMode?: PermissionMode) => Promise<void>) | null>
  tabs: Pick<ReturnType<typeof useChatTabs>, 'activeChatTabId' | 'activeChatTabIdRef' | 'chatIdForTab' | 'chatDraftsRef'>
  /** Stopping a run silences it. */
  voice: {
    ttsRef: RefObject<ReturnType<typeof useVoiceTTS>>
    setAssistantCaption: Dispatch<SetStateAction<string>>
  }
}

export function useChatControls({ runState, handlePromptSubmitRef, tabs, voice }: ChatControlsArgs) {
  const { runId, sessionChat, setConversation, setIsStopping, setStopClickedAt, setPresetMessage } = runState
  const { activeChatTabId, activeChatTabIdRef, chatIdForTab, chatDraftsRef } = tabs
  const { ttsRef, setAssistantCaption } = voice

  const handleComposioConnected = useCallback((toolkitSlug: string, tabId = activeChatTabId) => {
    // Auto-send a continuation message when a Composio toolkit connects
    const name = composioDisplayNames[toolkitSlug] || toolkitSlug
    if (tabId !== activeChatTabIdRef.current) {
      toast(`${name} connected successfully`, { description: 'Return to the original chat to continue.' })
      return
    }
    handlePromptSubmitRef.current?.({ text: `${name} connected successfully.`, files: [] })
  }, [activeChatTabId, activeChatTabIdRef, handlePromptSubmitRef])

  // The composer's stop state clears when the active turn settles.
  useEffect(() => {
    if (sessionChat.chatState && !sessionChat.chatState.isProcessing) {
      setIsStopping(false)
      setStopClickedAt(null)
    }
  }, [sessionChat.chatState, setIsStopping, setStopClickedAt])

  const handleStop = useCallback(async () => {
    if (!runId) return
    const stoppedTabId = activeChatTabIdRef.current
    const stoppedChatId = chatIdForTab(stoppedTabId)
    setStopClickedAt(Date.now())
    setIsStopping(true)
    // Stopping the run must also silence it — the TTS queue holds segments
    // that were already extracted from the stream and would keep playing
    // long after the turn is aborted.
    ttsRef.current.cancel()
    setAssistantCaption('')
    try {
      // Stop drains the pending queue (queued messages must not auto-start
      // after an explicit stop) — restore their text into the composer so
      // nothing the user typed is lost.
      const dequeued = await sessionChat.stop()
      const drainedText = dequeued
        .map((entry) => queuedMessageText(entry.message))
        .filter(Boolean)
        .join('\n\n')
      if (drainedText) {
        const draft = chatDraftsRef.current.get(stoppedChatId)?.trim()
        const restored = draft ? `${draft}\n\n${drainedText}` : drainedText
        chatDraftsRef.current.set(stoppedChatId, restored)
        if (activeChatTabIdRef.current === stoppedTabId) setPresetMessage(restored)
      }
    } catch (error) {
      console.error('Failed to stop turn:', error)
    }
  }, [runId, sessionChat, chatIdForTab, activeChatTabIdRef, chatDraftsRef, setAssistantCaption, setIsStopping, setPresetMessage, setStopClickedAt, ttsRef])

  // Pending-queue chips (messages sent while the turn was running): ✕
  // discards the message; clicking the chip body pulls it back out of the
  // queue and into the composer for editing.
  const handleRemoveQueued = useCallback((queueId: string) => {
    sessionChat.removeQueued(queueId).catch((error) => {
      console.error('Failed to remove queued message:', error)
    })
  }, [sessionChat])

  const handlePullQueued = useCallback(async (queueId: string) => {
    const targetTabId = activeChatTabIdRef.current
    const targetChatId = chatIdForTab(targetTabId)
    try {
      const removed = await sessionChat.removeQueued(queueId)
      const text = removed ? queuedMessageText(removed.message) : ''
      if (text) {
        const draft = chatDraftsRef.current.get(targetChatId)?.trim()
        const restored = draft ? `${draft}\n\n${text}` : text
        chatDraftsRef.current.set(targetChatId, restored)
        if (activeChatTabIdRef.current === targetTabId) setPresetMessage(restored)
      }
    } catch (error) {
      console.error('Failed to pull back queued message:', error)
    }
  }, [sessionChat, chatIdForTab, activeChatTabIdRef, chatDraftsRef, setPresetMessage])

  const handlePermissionResponse = useCallback(async (
    toolCallId: string,
    subflow: string[],
    response: 'approve' | 'deny',
  ) => {
    if (!runId) return

    void subflow // subflows retired with the runs runtime
    try {
      await sessionChat.respondToPermission(
        toolCallId,
        response === 'approve' ? 'allow' : 'deny',
      )
    } catch (error) {
      console.error('Failed to authorize permission:', error)
    }
  }, [runId, sessionChat])

  // Answer a mid-run permission request from a code_agent_run coding turn. The
  // pending ask lives on the tool call itself, so we optimistically clear it and
  // tell main which decision the user picked (keyed by the request id).
  const handleCodePermissionResponse = useCallback(async (
    toolCallId: string,
    requestId: string,
    decision: 'allow_once' | 'allow_always' | 'reject',
  ) => {
    setConversation(prev => prev.map(item =>
      isToolCall(item) && item.id === toolCallId
        ? { ...item, pendingCodePermission: null }
        : item
    ))
    try {
      await window.ipc.invoke('codeRun:resolvePermission', { requestId, decision })
    } catch (error) {
      console.error('Failed to resolve code permission:', error)
    }
  }, [setConversation])

  const handleAskHumanResponse = useCallback(async (toolCallId: string, subflow: string[], response: string) => {
    if (!runId) return
    void subflow // subflows retired with the runs runtime
    try {
      await sessionChat.answerAskHuman(toolCallId, response)
    } catch (error) {
      console.error('Failed to provide human input:', error)
    }
  }, [runId, sessionChat])

  return {
    handleComposioConnected, handleStop, handleRemoveQueued, handlePullQueued,
    handlePermissionResponse, handleCodePermissionResponse, handleAskHumanResponse,
  }
}
