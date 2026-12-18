import { useMemo } from 'react'
import { turnStateToTranscript, type AgentRunTranscript } from '@/lib/agent-transcript'
import { useTurn } from '@/hooks/use-turn'

export interface UseAgentRunTranscriptResult {
  transcript: AgentRunTranscript | null
  loading: boolean
  error: string | null
}

// Live transcript of a headless agent run (background task, live note) by
// run id. Run ids are turn ids, so useTurn keeps the transcript live via the
// turns:events spine. Callers open this for runs that already exist, so a
// failed snapshot means the run can't be read (a run recorded before the
// turn-runtime migration, whose legacy reader went 2026-12-14), not "not
// created yet": maxRetries 0 says so at once.
export function useAgentRunTranscript(
  runId: string | undefined | null,
): UseAgentRunTranscriptResult {
  const id = runId ?? undefined
  const { state, error: turnError, snapshotFailed } = useTurn(id, { maxRetries: 0 })

  const transcript = useMemo(() => (id && state ? turnStateToTranscript(id, state) : null), [id, state])
  const error = transcript ? null : (turnError ?? (snapshotFailed ? 'run not found' : null))
  const loading = !!id && !transcript && !error

  return { transcript, loading, error }
}
