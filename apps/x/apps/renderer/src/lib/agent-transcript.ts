import type { z } from 'zod'
import { reduceTurn, type TurnEvent, type TurnState } from '@x/shared/src/turns.js'
import type { ConversationItem } from '@/lib/chat-conversation'
import { buildTurnConversation } from '@/lib/session-chat/turn-view'

// Read model for a headless agent run's transcript: a turn's (background
// tasks and live notes run as headless turns). Used by the background-tasks
// and live-note history views. Runs recorded before the turn-runtime migration
// (files under $WorkDir/runs/) were read here too, until the legacy runtime
// went (2026-12-14).

export interface AgentRunTranscript {
  id: string
  createdAt?: string
  summary?: string
  error?: string
  items: ConversationItem[]
}

export function turnToTranscript(
  turnId: string,
  events: Array<z.infer<typeof TurnEvent>>,
): AgentRunTranscript {
  return turnStateToTranscript(turnId, reduceTurn(events))
}

// Reduced-state variant for consumers that already hold a live TurnState
// (useTurn) and should not re-reduce the event log.
export function turnStateToTranscript(
  turnId: string,
  state: TurnState,
): AgentRunTranscript {
  const out: AgentRunTranscript = {
    id: turnId,
    createdAt: state.definition.ts,
    items: buildTurnConversation(state),
  }
  if (state.terminal?.type === 'turn_failed') {
    out.error = state.terminal.error
  }
  for (let i = state.modelCalls.length - 1; i >= 0; i--) {
    const response = state.modelCalls[i].response
    if (!response) continue
    const content = response.content
    const text =
      typeof content === 'string'
        ? content
        : content.map((p) => (p.type === 'text' ? p.text : '')).join('')
    if (text) {
      out.summary = text
      break
    }
  }
  return out
}

export async function fetchAgentRunTranscript(id: string): Promise<AgentRunTranscript> {
  const turn = await window.ipc.invoke('sessions:getTurn', { turnId: id })
  return turnToTranscript(id, turn.events)
}
