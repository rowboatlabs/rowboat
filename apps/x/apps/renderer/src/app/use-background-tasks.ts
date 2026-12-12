import { useCallback, useEffect, useState } from 'react'
import type { z } from 'zod'
import type { AgentScheduleConfig } from '@x/shared/dist/agent-schedule.js'
import type { AgentScheduleState } from '@x/shared/dist/agent-schedule-state.js'
import { sayFailed } from '@/lib/say-failed'

// Background tasks (moved out of App.tsx, 2026-12-12, "splitting App.tsx" step
// 1): the bg-task summaries the sidebar and Background agents list, and the
// scheduled agents (config/agent-schedule.json) with their on/off switch. Both
// load on mount; the workspace watcher in App reloads them when their files change.

export type BackgroundTaskItem = {
  name: string
  description?: string
  schedule: z.infer<typeof AgentScheduleConfig>["agents"][string]["schedule"]
  enabled: boolean
  startingMessage?: string
  status?: z.infer<typeof AgentScheduleState>["agents"][string]["status"]
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastError?: string | null
  runCount?: number
}

type BgTaskSummary = {
  slug: string
  name: string
  active: boolean
  createdAt: string
  lastAttemptAt?: string
  lastRunAt?: string
  lastRunError?: string
}

async function fetchBgTaskSummaries(): Promise<BgTaskSummary[]> {
  const result = await window.ipc.invoke('bg-task:list', { limit: 200 })
  return result.items.map((it) => ({
    slug: it.slug,
    name: it.name,
    active: it.active,
    createdAt: it.createdAt,
    lastAttemptAt: it.lastAttemptAt,
    lastRunAt: it.lastRunAt,
    lastRunError: it.lastRunError,
  }))
}

async function fetchBackgroundTasks(): Promise<BackgroundTaskItem[]> {
  const [configResult, stateResult] = await Promise.all([
    window.ipc.invoke('agent-schedule:getConfig', null),
    window.ipc.invoke('agent-schedule:getState', null),
  ])

  return Object.entries(configResult.agents).map(([name, entry]) => {
    const state = stateResult.agents[name]
    return {
      name,
      description: entry.description,
      schedule: entry.schedule,
      enabled: entry.enabled ?? true,
      startingMessage: entry.startingMessage,
      status: state?.status,
      nextRunAt: state?.nextRunAt,
      lastRunAt: state?.lastRunAt,
      lastError: state?.lastError,
      runCount: state?.runCount ?? 0,
    }
  })
}

export function useBackgroundTasks() {
  const [backgroundTasks, setBackgroundTasks] = useState<BackgroundTaskItem[]>([])
  const [bgTaskSummaries, setBgTaskSummaries] = useState<BgTaskSummary[]>([])

  const loadBgTaskSummaries = useCallback(async () => {
    try {
      setBgTaskSummaries(await fetchBgTaskSummaries())
    } catch (err) {
      console.error('Failed to load bg-task summaries:', err)
    }
  }, [])

  // The mount loads set state from the fetch's answer rather than through the
  // load callbacks: the React Compiler lint reads a callback that sets state,
  // called from an effect, as a cascading render. In App.tsx the lint skipped
  // the whole component, so this only showed once the code moved here.
  useEffect(() => {
    fetchBgTaskSummaries().then(setBgTaskSummaries, (err) => console.error('Failed to load bg-task summaries:', err))
  }, [])

  // Load background tasks
  const loadBackgroundTasks = useCallback(async () => {
    try {
      setBackgroundTasks(await fetchBackgroundTasks())
    } catch (err) {
      console.error('Failed to load background tasks:', err)
    }
  }, [])

  // Load background tasks on mount
  useEffect(() => {
    fetchBackgroundTasks().then(setBackgroundTasks, (err) => console.error('Failed to load background tasks:', err))
  }, [])

  // Handle toggling background task enabled state
  const handleToggleBackgroundTask = useCallback(async (taskName: string, enabled: boolean) => {
    const task = backgroundTasks.find(t => t.name === taskName)
    if (!task) return

    try {
      await window.ipc.invoke('agent-schedule:updateAgent', {
        agentName: taskName,
        entry: {
          schedule: task.schedule,
          enabled,
          startingMessage: task.startingMessage,
          description: task.description,
        },
      })
      // Reload to get updated state
      await loadBackgroundTasks()
    } catch (err) {
      sayFailed('Could not update the background task', err)
    }
  }, [backgroundTasks, loadBackgroundTasks])

  return { backgroundTasks, bgTaskSummaries, loadBgTaskSummaries, loadBackgroundTasks, handleToggleBackgroundTask }
}
