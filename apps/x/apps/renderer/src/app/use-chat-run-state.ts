import { useRef, useState } from 'react'
import * as React from 'react'
import type { z } from 'zod'
import type { AskHumanRequestEvent, ToolPermissionAutoDecisionEvent, ToolPermissionRequestEvent } from '@x/shared/src/runs.js'
import { useSessionChat } from '@/hooks/useSessionChat'
import type { ConversationItem } from '@/lib/chat-conversation'

// The active chat's run (moved out of App.tsx, 2026-12-12, "splitting App.tsx"
// step 4b): the session chat for the active session, the conversation that
// holds a first message's bubble until its session loads, the stopping flag,
// and the composer's preset text. It is its own hook because the voice code,
// the chat tabs and the billing watch read it from the top of App; useChatRun
// and useChatControls change it. The legacy run state the old runs:events
// handler filled (streamed reply, processing flags, permission and ask-human
// requests) went with that handler on 2026-12-13; a chat that has not loaded
// shows none of them, as before.

type AskHumanRequests = Map<string, z.infer<typeof AskHumanRequestEvent>>
type PermissionRequests = Map<string, z.infer<typeof ToolPermissionRequestEvent>>
type AutoPermissionDecisions = Map<string, z.infer<typeof ToolPermissionAutoDecisionEvent>>

/** What a chat shows of its requests before its session loads: none. */
export const NO_PENDING_REQUESTS: {
  pendingAskHumanRequests: AskHumanRequests
  allPermissionRequests: PermissionRequests
  permissionResponses: Map<string, 'approve' | 'deny'>
  autoPermissionDecisions: AutoPermissionDecisions
} = {
  pendingAskHumanRequests: new Map(),
  allPermissionRequests: new Map(),
  permissionResponses: new Map(),
  autoPermissionDecisions: new Map(),
}

export function useChatRunState() {
  // Chat state
  const [, setMessage] = useState<string>('')
  const [conversation, setConversation] = useState<ConversationItem[]>([])
  const [runId, setRunId] = useState<string | null>(null)
  // New runtime: the active session's chat data + actions. All logic lives in
  // SessionChatStore (tested headlessly); the hook is a thin subscription.
  // runId IS the session id in the sessions runtime.
  const sessionChat = useSessionChat(runId)

  const runIdRef = useRef<string | null>(null)
  const loadRunRequestIdRef = useRef(0)
  const [isStopping, setIsStopping] = useState(false)
  const [, setStopClickedAt] = useState<number | null>(null)
  // Sessions runtime: whole-turn liveness drives the composer Stop control
  // and running indicator. Model reasoning is a narrower state used only to
  // label that indicator "Thinking..." while reasoning is actually streaming.
  const activeIsProcessing = sessionChat.chatState?.isProcessing ?? false
  const activeIsReasoning = sessionChat.chatState?.isReasoning ?? false
  const activeIsWaitingOnHuman = sessionChat.chatState?.isWaitingOnHuman ?? false
  // (The in-flight-reply mirrors — pill response panel, fallback speech,
  // quick-ask state — read the HOVER session's store, declared above.)
  // A failed session load must be visible, not a blank chat.
  const sessionLoadErrorItems = React.useMemo<ConversationItem[]>(() => (
    sessionChat.error
      ? [{ id: 'session-load-error', kind: 'error', message: `Failed to load chat: ${sessionChat.error}`, timestamp: 0 }]
      : []
  ), [sessionChat.error])
  const [agentId] = useState<string>('copilot')
  const [presetMessage, setPresetMessage] = useState<string | undefined>(undefined)

  return {
    setMessage, conversation, setConversation, runId, setRunId, sessionChat, runIdRef, loadRunRequestIdRef,
    isStopping, setIsStopping, setStopClickedAt, activeIsProcessing, activeIsReasoning, activeIsWaitingOnHuman,
    sessionLoadErrorItems, agentId, presetMessage, setPresetMessage,
  }
}
