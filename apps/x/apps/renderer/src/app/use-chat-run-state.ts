import { useRef, useState } from 'react'
import * as React from 'react'
import type { z } from 'zod'
import type { AskHumanRequestEvent, ToolPermissionAutoDecisionEvent, ToolPermissionRequestEvent } from '@x/shared/src/runs.js'
import { useSessionChat } from '@/hooks/useSessionChat'
import type { ConversationItem } from '@/lib/chat-conversation'

// The active chat's run (moved out of App.tsx, 2026-12-12, "splitting App.tsx"
// step 4b): the session chat for the active session, and the legacy run state
// the old runs:events path still fills (its conversation, streaming reply,
// processing and stopping flags, permission and ask-human requests), with the
// composer's preset text. It is its own hook because the voice code, the chat
// tabs and the billing watch read it from the top of App; useChatRun and
// useChatControls change it.

// The renderer displays our internal (flat) usage shape that arrives over IPC,
// not the AI SDK's restructured LanguageModelUsage (nested token details).
export type UsageSummary = {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  reasoningTokens?: number
  cachedInputTokens?: number
}

export const normalizeUsage = (usage?: UsageSummary | null): UsageSummary | null => {
  if (!usage) return null
  const hasNumbers = Object.values(usage).some((value) => typeof value === 'number')
  if (!hasNumbers) return null
  const inputTokens = usage.inputTokens ?? 0
  const outputTokens = usage.outputTokens ?? 0
  const reasoningTokens = usage.reasoningTokens ?? 0
  const totalTokens = usage.totalTokens ?? inputTokens + outputTokens + reasoningTokens
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens: usage.cachedInputTokens ?? 0,
    reasoningTokens,
  }
}

export function useChatRunState() {
  // Chat state
  const [, setMessage] = useState<string>('')
  const [conversation, setConversation] = useState<ConversationItem[]>([])
  const [currentAssistantMessage, setCurrentAssistantMessage] = useState<string>('')
  const [, setModelUsage] = useState<UsageSummary | null>(null)
  const [runId, setRunId] = useState<string | null>(null)
  // New runtime: the active session's chat data + actions. All logic lives in
  // SessionChatStore (tested headlessly); the hook is a thin subscription.
  // runId IS the session id in the sessions runtime.
  const sessionChat = useSessionChat(runId)

  const runIdRef = useRef<string | null>(null)
  const loadRunRequestIdRef = useRef(0)
  const [isProcessing, setIsProcessing] = useState(false)
  const [processingRunIds, setProcessingRunIds] = useState<Set<string>>(new Set())
  const processingRunIdsRef = useRef<Set<string>>(new Set())
  const streamingBuffersRef = useRef<Map<string, { assistant: string }>>(new Map())
  const [isStopping, setIsStopping] = useState(false)
  const [, setStopClickedAt] = useState<number | null>(null)
  // Sessions runtime: whole-turn liveness drives the composer Stop control
  // and running indicator. Model reasoning is a narrower state used only to
  // label that indicator "Thinking..." while reasoning is actually streaming.
  const activeIsProcessing = sessionChat.chatState?.isProcessing ?? isProcessing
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

  // Pending requests state
  const [, setPendingPermissionRequests] = useState<Map<string, z.infer<typeof ToolPermissionRequestEvent>>>(new Map())
  const [pendingAskHumanRequests, setPendingAskHumanRequests] = useState<Map<string, z.infer<typeof AskHumanRequestEvent>>>(new Map())
  // Track ALL permission requests (for rendering with response status)
  const [allPermissionRequests, setAllPermissionRequests] = useState<Map<string, z.infer<typeof ToolPermissionRequestEvent>>>(new Map())
  // Track permission responses (toolCallId -> response)
  const [permissionResponses, setPermissionResponses] = useState<Map<string, 'approve' | 'deny'>>(new Map())
  const [autoPermissionDecisions, setAutoPermissionDecisions] = useState<Map<string, z.infer<typeof ToolPermissionAutoDecisionEvent>>>(new Map())

  return {
    setMessage, conversation, setConversation, currentAssistantMessage, setCurrentAssistantMessage, setModelUsage,
    runId, setRunId, sessionChat, runIdRef, loadRunRequestIdRef, isProcessing, setIsProcessing,
    processingRunIds, setProcessingRunIds, processingRunIdsRef, streamingBuffersRef, isStopping, setIsStopping, setStopClickedAt,
    activeIsProcessing, activeIsReasoning, activeIsWaitingOnHuman, sessionLoadErrorItems, agentId, presetMessage, setPresetMessage,
    setPendingPermissionRequests, pendingAskHumanRequests, setPendingAskHumanRequests, allPermissionRequests, setAllPermissionRequests,
    permissionResponses, setPermissionResponses, autoPermissionDecisions, setAutoPermissionDecisions,
  }
}
