import { useCallback, useEffect } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { ToolUIPart } from 'ai'
import type { z } from 'zod'
import type { RunEvent } from '@x/shared/src/runs.js'
import { toast } from '@/components/kit/toast'
import { matchBillingError } from '@/lib/billing-error'
import { inferRunTitleFromMessage, isToolCall, normalizeToolInput } from '@/lib/chat-conversation'
import { dispatchCreditReplenished } from '@/lib/credit-status'
import type { useVoiceTTS } from '@/hooks/useVoiceTTS'
import { normalizeUsage, type useChatRunState } from '@/app/use-chat-run-state'
import type { useChatTabs } from '@/app/use-chat-tabs'

// The active run's lifecycle (moved out of App.tsx, 2026-12-12, "splitting
// App.tsx" step 4b): switching the active session, keeping the run refs and
// the processing flags in step, and the old runtime's runs:events handler,
// which streams the reply (and its spoken segments), tool calls, permission
// and ask-human requests into the legacy run state.

type RunEventType = z.infer<typeof RunEvent>

type ChatRunArgs = {
  runState: ReturnType<typeof useChatRunState>
  /** The legacy path leaves an app-navigation result here for useAssistantNavigation. */
  pendingAppNavRef: RefObject<Record<string, unknown> | null>
  tabs: Pick<ReturnType<typeof useChatTabs>,
    'setToolOpenForTab' | 'activeChatTabIdRef' | 'chatTabsRef' | 'setRuns' | 'loadRuns' | 'loadRunWorkDir' | 'setWorkDirByTab'>
  /** The legacy stream speaks its reply (App's voice state). */
  voice: {
    voiceTextBufferRef: RefObject<string>
    spokenIndexRef: RefObject<number>
    ttsRef: RefObject<ReturnType<typeof useVoiceTTS>>
    ttsEnabledRef: RefObject<boolean>
    setAssistantCaption: Dispatch<SetStateAction<string>>
  }
}

export function useChatRun({ runState, pendingAppNavRef, tabs, voice }: ChatRunArgs) {
  const {
    setMessage, setConversation, setCurrentAssistantMessage, setModelUsage, runId, setRunId, runIdRef, loadRunRequestIdRef,
    setIsProcessing, processingRunIds, setProcessingRunIds, processingRunIdsRef, streamingBuffersRef, setIsStopping, setStopClickedAt,
    setPendingPermissionRequests, setPendingAskHumanRequests, setAllPermissionRequests, setPermissionResponses, setAutoPermissionDecisions,
  } = runState
  const { setToolOpenForTab, activeChatTabIdRef, chatTabsRef, setRuns, loadRuns, loadRunWorkDir, setWorkDirByTab } = tabs
  const { voiceTextBufferRef, spokenIndexRef, ttsRef, ttsEnabledRef, setAssistantCaption } = voice

  // Keep runIdRef in sync with runId state (for use in event handlers to avoid stale closures)
  useEffect(() => {
    runIdRef.current = runId
  }, [runId, runIdRef])

  // Keep processingRunIdsRef in sync for use in async callbacks
  useEffect(() => {
    processingRunIdsRef.current = processingRunIds
  }, [processingRunIds, processingRunIdsRef])

  // Sync active run streaming UI with background processing tracking.
  // Depend on both runId and processingRunIds so we don't miss late/early event ordering.
  useEffect(() => {
    if (!runId) {
      setIsProcessing(false)
      setIsStopping(false)
      setStopClickedAt(null)
      setCurrentAssistantMessage('')
      return
    }
    const isRunProcessing = processingRunIds.has(runId)
    setIsProcessing(isRunProcessing)
    if (isRunProcessing) {
      const buffer = streamingBuffersRef.current.get(runId)
      setCurrentAssistantMessage(buffer?.assistant ?? '')
    } else {
      setIsStopping(false)
      setStopClickedAt(null)
      setCurrentAssistantMessage('')
      streamingBuffersRef.current.delete(runId)
    }
  }, [runId, processingRunIds, setCurrentAssistantMessage, setIsProcessing, setIsStopping, setStopClickedAt, streamingBuffersRef])

  // Switch the active session. The useSessionChat hook loads and follows the
  // conversation; this only resets composer/tab state.
  const loadRun = useCallback(async (id: string) => {
    const requestId = (loadRunRequestIdRef.current += 1)
    setConversation([])
    setCurrentAssistantMessage('')
    setRunId(id)
    setMessage('')
    setIsProcessing(false)
    setIsStopping(false)
    setStopClickedAt(null)
    setPendingPermissionRequests(new Map())
    setPendingAskHumanRequests(new Map())
    setAllPermissionRequests(new Map())
    setPermissionResponses(new Map())
    setAutoPermissionDecisions(new Map())
    try {
      // Restore the session's per-chat work directory into the tab BOUND to
      // this run when one exists — targeting the active tab is racy under
      // fast switching (the guard below narrows but can't close the gap).
      const tabId = chatTabsRef.current.find((t) => t.runId === id)?.id
        ?? activeChatTabIdRef.current
      const wd = await loadRunWorkDir(id)
      if (loadRunRequestIdRef.current !== requestId) return
      setWorkDirByTab((prev) => ({ ...prev, [tabId]: wd }))
    } catch (err) {
      console.error('Failed to load session work dir:', err)
    }
  }, [loadRunWorkDir, activeChatTabIdRef, chatTabsRef, setWorkDirByTab, loadRunRequestIdRef, setAllPermissionRequests, setAutoPermissionDecisions, setConversation, setCurrentAssistantMessage, setIsProcessing, setIsStopping, setMessage, setPendingAskHumanRequests, setPendingPermissionRequests, setPermissionResponses, setRunId, setStopClickedAt])

  const getStreamingBuffer = useCallback((id: string) => {
    const existing = streamingBuffersRef.current.get(id)
    if (existing) return existing
    const next = { assistant: '' }
    streamingBuffersRef.current.set(id, next)
    return next
  }, [streamingBuffersRef])

  const appendStreamingBuffer = useCallback((id: string, delta: string) => {
    if (!delta) return
    const buffer = getStreamingBuffer(id)
    buffer.assistant += delta
  }, [getStreamingBuffer])

  const clearStreamingBuffer = useCallback((id: string) => {
    streamingBuffersRef.current.delete(id)
  }, [streamingBuffersRef])

  const handleRunEvent = useCallback((event: RunEventType) => {
    const activeRunId = runIdRef.current
    const isActiveRun = event.runId === activeRunId

    console.log('Run event:', event.type, event)

    switch (event.type) {
      case 'run-processing-start':
        setProcessingRunIds(prev => {
          const next = new Set(prev)
          next.add(event.runId)
          return next
        })
        if (!isActiveRun) return
        setIsProcessing(true)
        setModelUsage(null)
        // Reset voice buffer for new response
        voiceTextBufferRef.current = ''
        spokenIndexRef.current = 0
        break

      case 'run-processing-end':
        setProcessingRunIds(prev => {
          const next = new Set(prev)
          next.delete(event.runId)
          return next
        })
        void loadRuns()
        clearStreamingBuffer(event.runId)
        if (!isActiveRun) return
        setIsProcessing(false)
        setIsStopping(false)
        setStopClickedAt(null)
        break

      case 'start':
        // Run creation alone isn't a turn. Code-session runs are created when
        // the session is (no message follows until the user sends one), so
        // marking them processing here would never be cleared — and wedge the
        // composer (Stop shown, send blocked) once the session binds a chat tab.
        if (event.useCase === 'code_session') return
        setProcessingRunIds(prev => {
          if (prev.has(event.runId)) return prev
          const next = new Set(prev)
          next.add(event.runId)
          return next
        })
        if (!isActiveRun) return
        setIsProcessing(true)
        setCurrentAssistantMessage('')
        setModelUsage(null)
        break

      case 'llm-stream-event':
        {
          const llmEvent = event.event
          // Fallback: if processing-start is missed/out-of-order, stream activity still means run is active.
          setProcessingRunIds(prev => {
            if (prev.has(event.runId)) return prev
            const next = new Set(prev)
            next.add(event.runId)
            return next
          })
          if (!isActiveRun) {
            if (llmEvent.type === 'text-delta' && llmEvent.delta) {
              appendStreamingBuffer(event.runId, llmEvent.delta)
            }
            return
          }
          setIsProcessing(true)
          if (llmEvent.type === 'text-delta' && llmEvent.delta) {
            appendStreamingBuffer(event.runId, llmEvent.delta)
            setCurrentAssistantMessage(prev => prev + llmEvent.delta)

            // Extract <voice> tags and send to TTS when enabled
            voiceTextBufferRef.current += llmEvent.delta
            const remaining = voiceTextBufferRef.current.substring(spokenIndexRef.current)
            const voiceRegex = /<voice>([\s\S]*?)<\/voice>/g
            let voiceMatch: RegExpExecArray | null
            while ((voiceMatch = voiceRegex.exec(remaining)) !== null) {
              const voiceContent = voiceMatch[1].trim()
              console.log('[voice] extracted voice tag:', voiceContent)
              if (voiceContent && ttsEnabledRef.current) {
                ttsRef.current.speak(voiceContent)
                setAssistantCaption(voiceContent)
              }
              spokenIndexRef.current += voiceMatch.index + voiceMatch[0].length
            }
          } else if (llmEvent.type === 'tool-call') {
            setConversation(prev => [...prev, {
              id: llmEvent.toolCallId || `tool-${Date.now()}`,
              name: llmEvent.toolName || 'tool',
              input: normalizeToolInput(llmEvent.input as ToolUIPart['input']),
              status: 'running',
              timestamp: Date.now(),
            }])
          } else if (llmEvent.type === 'finish-step') {
            const nextUsage = normalizeUsage(llmEvent.usage)
            if (nextUsage) {
              setModelUsage(nextUsage)
              dispatchCreditReplenished()
            }
          }
        }
        break

      case 'message':
        {
          const msg = event.message
          if (msg.role === 'user' && typeof msg.content === 'string') {
            const inferredTitle = inferRunTitleFromMessage(msg.content)
            if (inferredTitle) {
              setRuns(prev => prev.map(run => (
                run.id === event.runId && !run.title
                  ? { ...run, title: inferredTitle }
                  : run
              )))
            }
          }
          if (!isActiveRun) {
            if (msg.role === 'assistant') {
              clearStreamingBuffer(event.runId)
            }
            return
          }
          if (msg.role === 'assistant') {
            setCurrentAssistantMessage(currentMsg => {
              if (currentMsg) {
                const cleanedContent = currentMsg.replace(/<\/?voice>/g, '')
                setConversation(prev => {
                  const exists = prev.some(m =>
                    m.id === event.messageId && 'role' in m && m.role === 'assistant'
                  )
                  if (exists) return prev
                  return [...prev, {
                    id: event.messageId,
                    role: 'assistant',
                    content: cleanedContent,
                    timestamp: Date.now(),
                  }]
                })
              }
              return ''
            })
            clearStreamingBuffer(event.runId)
          }
        }
        break

      case 'tool-invocation':
        {
          if (!isActiveRun) return
          const parsedInput = normalizeToolInput(event.input)
          setConversation(prev => {
            let matched = false
            const next = prev.map(item => {
              if (
                isToolCall(item)
                && (event.toolCallId ? item.id === event.toolCallId : item.name === event.toolName)
              ) {
                matched = true
                return { ...item, input: parsedInput, status: 'running' as const }
              }
              return item
            })
            if (!matched) {
              next.push({
                id: event.toolCallId ?? `tool-${Date.now()}`,
                name: event.toolName,
                input: parsedInput,
                status: 'running',
                timestamp: Date.now(),
              })
            }
            return next
          })
          break
        }

      case 'tool-result':
        {
          if (!isActiveRun) return
          setConversation(prev => {
            let matched = false
            const next = prev.map(item => {
              if (
                isToolCall(item)
                && (event.toolCallId ? item.id === event.toolCallId : item.name === event.toolName)
              ) {
                matched = true
                return {
                  ...item,
                  result: event.result as ToolUIPart['output'],
                  status: 'completed' as const,
                  // a code_agent_run finished — drop any lingering permission card
                  pendingCodePermission: null,
                }
              }
              return item
            })
            if (!matched) {
              next.push({
                id: event.toolCallId ?? `tool-${Date.now()}`,
                name: event.toolName,
                input: {},
                result: event.result as ToolUIPart['output'],
                status: 'completed',
                timestamp: Date.now(),
              })
            }
            return next
          })

          // Coding-run cards stay expanded after the run settles — the card is
          // the primary output surface (the assistant only confirms in a line).
          if (event.toolCallId && event.toolName !== 'code_agent_run') {
            setToolOpenForTab(activeChatTabIdRef.current, event.toolCallId, false)
          }

          // Handle app-navigation tool results — trigger UI side effects
          if (event.toolName === 'app-navigation') {
            const result = event.result as { success?: boolean; action?: string; [key: string]: unknown } | undefined
            if (result?.success) {
              pendingAppNavRef.current = result
            }
          }

          break
        }

      case 'tool-output-stream': {
        if (!isActiveRun) return
        setConversation(prev => prev.map(item => {
          if (
            isToolCall(item)
            && item.id === event.toolCallId
          ) {
            if (!item.streamingOutput) {
              setToolOpenForTab(activeChatTabIdRef.current, item.id, true)
            }
            return { ...item, streamingOutput: (item.streamingOutput ?? '') + event.output }
          }
          return item
        }))
        break
      }

      case 'tool-permission-request': {
        if (!isActiveRun) return
        const key = event.toolCall.toolCallId
        setPendingPermissionRequests(prev => {
          const next = new Map(prev)
          next.set(key, event)
          return next
        })
        setAllPermissionRequests(prev => {
          const next = new Map(prev)
          next.set(key, event)
          return next
        })
        break
      }

      case 'tool-permission-response': {
        if (!isActiveRun) return
        setPendingPermissionRequests(prev => {
          const next = new Map(prev)
          next.delete(event.toolCallId)
          return next
        })
        setPermissionResponses(prev => {
          const next = new Map(prev)
          next.set(event.toolCallId, event.response)
          return next
        })
        break
      }

      case 'code-run-event': {
        if (!isActiveRun) return
        setConversation(prev => prev.map(item => {
          if (isToolCall(item) && item.id === event.toolCallId) {
            const existing = item.codeRunEvents ?? []
            if (existing.length === 0) {
              setToolOpenForTab(activeChatTabIdRef.current, item.id, true)
            }
            return { ...item, codeRunEvents: [...existing, event.event] }
          }
          return item
        }))
        break
      }

      case 'code-run-permission-request': {
        if (!isActiveRun) return
        setConversation(prev => prev.map(item => {
          if (isToolCall(item) && item.id === event.toolCallId) {
            setToolOpenForTab(activeChatTabIdRef.current, item.id, true)
            return { ...item, pendingCodePermission: { requestId: event.requestId, ask: event.ask } }
          }
          return item
        }))
        break
      }

      case 'tool-permission-auto-decision': {
        if (!isActiveRun) return
        setAutoPermissionDecisions(prev => {
          const next = new Map(prev)
          next.set(event.toolCallId, event)
          return next
        })
        break
      }

      case 'ask-human-request': {
        if (!isActiveRun) return
        const key = event.toolCallId
        setPendingAskHumanRequests(prev => {
          const next = new Map(prev)
          next.set(key, event)
          return next
        })
        break
      }

      case 'ask-human-response': {
        if (!isActiveRun) return
        setPendingAskHumanRequests(prev => {
          const next = new Map(prev)
          next.delete(event.toolCallId)
          return next
        })
        break
      }

      case 'run-stopped':
        setProcessingRunIds(prev => {
          const next = new Set(prev)
          next.delete(event.runId)
          return next
        })
        clearStreamingBuffer(event.runId)
        if (!isActiveRun) return
        setIsProcessing(false)
        setIsStopping(false)
        setStopClickedAt(null)
        // Clear pending requests since they've been aborted
        setPendingPermissionRequests(new Map())
        setPendingAskHumanRequests(new Map())
        // Flush any streaming content as a message
        setCurrentAssistantMessage(currentMsg => {
          if (currentMsg) {
            setConversation(prev => [...prev, {
              id: `assistant-stopped-${Date.now()}`,
              role: 'assistant',
              content: currentMsg,
              timestamp: Date.now(),
            }])
          }
          return ''
        })
        break

      case 'error':
        setProcessingRunIds(prev => {
          const next = new Set(prev)
          next.delete(event.runId)
          return next
        })
        clearStreamingBuffer(event.runId)
        if (!isActiveRun) return
        setIsProcessing(false)
        setIsStopping(false)
        setStopClickedAt(null)
        setConversation(prev => [...prev, {
          id: `error-${Date.now()}`,
          kind: 'error',
          message: event.error,
          timestamp: Date.now(),
        }])
        if (!matchBillingError(event.error)) {
          toast.error(event.error.split('\n')[0] || 'Model error')
        }
        console.error('Run error:', event.error)
        break
    }
  }, [appendStreamingBuffer, clearStreamingBuffer, loadRuns, activeChatTabIdRef, setRuns, setToolOpenForTab, pendingAppNavRef, runIdRef, setAllPermissionRequests, setAssistantCaption, setAutoPermissionDecisions, setConversation, setCurrentAssistantMessage, setIsProcessing, setIsStopping, setModelUsage, setPendingAskHumanRequests, setPendingPermissionRequests, setPermissionResponses, setProcessingRunIds, setStopClickedAt, spokenIndexRef, ttsEnabledRef, ttsRef, voiceTextBufferRef])

  // Listen to run events - use refs/callbacks to avoid stale closure issues.
  useEffect(() => {
    const cleanup = window.ipc.on('runs:events', ((event: unknown) => {
      handleRunEvent(event as RunEventType)
    }) as (event: null) => void)
    return cleanup
  }, [handleRunEvent])

  return { loadRun }
}
