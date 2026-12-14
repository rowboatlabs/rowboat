import { useCallback, useEffect } from 'react'
import type { useChatRunState } from '@/app/use-chat-run-state'
import type { useChatTabs } from '@/app/use-chat-tabs'

// Switching the active chat's session (moved out of App.tsx, 2026-12-12,
// "splitting App.tsx" step 4b). The old runtime's runs:events handler lived
// here too; it went with the legacy run state on 2026-12-13 ("remove legacy
// stuff"): only the Mini Apps copilot still starts old-runtime runs, and none
// of them is ever a chat tab's session, so the handler showed nothing.

type ChatRunArgs = {
  runState: Pick<ReturnType<typeof useChatRunState>,
    'setMessage' | 'setConversation' | 'runId' | 'setRunId' | 'runIdRef' | 'loadRunRequestIdRef' | 'setIsStopping' | 'setStopClickedAt'>
  tabs: Pick<ReturnType<typeof useChatTabs>, 'activeChatTabIdRef' | 'chatTabsRef' | 'loadRunWorkDir' | 'setWorkDirByTab'>
}

export function useChatRun({ runState, tabs }: ChatRunArgs) {
  const { setMessage, setConversation, runId, setRunId, runIdRef, loadRunRequestIdRef, setIsStopping, setStopClickedAt } = runState
  const { activeChatTabIdRef, chatTabsRef, loadRunWorkDir, setWorkDirByTab } = tabs

  // Keep runIdRef in sync with runId state (for use in event handlers to avoid stale closures)
  useEffect(() => {
    runIdRef.current = runId
  }, [runId, runIdRef])

  // A change of run ends a stop in progress. This is what remains of the
  // effect that synced the legacy streaming state with the run; the rest only
  // ever held old-runtime runs.
  useEffect(() => {
    setIsStopping(false)
    setStopClickedAt(null)
  }, [runId, setIsStopping, setStopClickedAt])

  // Switch the active session. The useSessionChat hook loads and follows the
  // conversation; this only resets composer/tab state.
  const loadRun = useCallback(async (id: string) => {
    const requestId = (loadRunRequestIdRef.current += 1)
    setConversation([])
    setRunId(id)
    setMessage('')
    setIsStopping(false)
    setStopClickedAt(null)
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
  }, [loadRunWorkDir, activeChatTabIdRef, chatTabsRef, setWorkDirByTab, loadRunRequestIdRef, setConversation, setIsStopping, setMessage, setRunId, setStopClickedAt])

  return { loadRun }
}
