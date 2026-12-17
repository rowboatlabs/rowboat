import { useCallback, useEffect, useState } from 'react'
import { RadioIcon } from 'lucide-react'

import { Button } from '@/components/kit/button'
import { stripKnowledgePrefix, wikiLabel } from '@/lib/wiki-links'
import { toast } from '@/components/kit/toast'
import * as analytics from '@/lib/analytics'
import { useLiveNoteAgentStatus } from '@/hooks/use-live-note-agent-status'
import { EmptyState, ErrorState, LoadingState, Page } from '@/components/kit/page'
import { List, ListHeader, ListRow } from '@/components/kit/list'
import { AgentRowName, AgentRowState } from '@/components/agent-rows'
import { formatLastRanLabel } from '@/lib/relative-time'

type LiveNoteRow = {
  path: string
  createdAt: string | null
  lastRunAt: string | null
  isActive: boolean
  objective: string
  lastRunError?: string | null
  lastAttemptAt?: string | null
}

type LiveNotesViewProps = {
  onOpenNote: (path: string) => void
  onAddNewLiveNote: () => void
}

function formatDateLabel(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

// The list's columns, its header's and its rows' (the table's 50 / 15 / 15 / 20%).
const LIVE_NOTE_COLUMNS = 'grid grid-cols-[minmax(0,10fr)_minmax(0,3fr)_minmax(0,3fr)_minmax(0,4fr)] gap-x-6'

function isKnowledgeMarkdownPath(path: string | undefined): boolean {
  return typeof path === 'string' && path.startsWith('knowledge/') && path.endsWith('.md')
}

export function LiveNotesView({ onOpenNote, onAddNewLiveNote }: LiveNotesViewProps) {
  const [notes, setNotes] = useState<LiveNoteRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [updatingPaths, setUpdatingPaths] = useState<Set<string>>(new Set())
  const [stoppingPaths, setStoppingPaths] = useState<Set<string>>(new Set())

  const agentStatus = useLiveNoteAgentStatus()

  const loadNotes = useCallback(async () => {
    setLoading(true)
    try {
      const result = await window.ipc.invoke('live-note:listNotes', null)
      // listNotes returns the summary fields; we also want lastRunError +
      // lastAttemptAt so the rows can render the error/running state. The
      // current IPC summary doesn't include them — fetch those per-note in
      // parallel so the rows can render fully.
      const enriched = await Promise.all(result.notes.map(async (n) => {
        const knowledgeRel = n.path.replace(/^knowledge\//, '')
        try {
          const detail = await window.ipc.invoke('live-note:get', { filePath: knowledgeRel })
          if (detail.success && detail.live) {
            return {
              ...n,
              lastRunError: detail.live.lastRunError ?? null,
              lastAttemptAt: detail.live.lastAttemptAt ?? null,
            } satisfies LiveNoteRow
          }
        } catch {
          // fall through
        }
        return n satisfies LiveNoteRow
      }))
      setNotes(enriched)
      setError(null)
    } catch (err) {
      console.error('Failed to load live notes:', err)
      setError('Could not load live notes.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadNotes()
  }, [loadNotes])

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | null = null

    const scheduleReload = () => {
      if (timeout) clearTimeout(timeout)
      timeout = setTimeout(() => {
        timeout = null
        void loadNotes()
      }, 200)
    }

    const cleanupWorkspace = window.ipc.on('workspace:didChange', (event) => {
      switch (event.type) {
        case 'created':
        case 'changed':
        case 'deleted':
          if (isKnowledgeMarkdownPath(event.path)) scheduleReload()
          break
        case 'moved':
          if (isKnowledgeMarkdownPath(event.from) || isKnowledgeMarkdownPath(event.to)) {
            scheduleReload()
          }
          break
        case 'bulkChanged':
          if (!event.paths || event.paths.some(isKnowledgeMarkdownPath)) {
            scheduleReload()
          }
          break
      }
    })

    const cleanupAgentEvents = window.ipc.on('live-note-agent:events', () => {
      scheduleReload()
    })

    return () => {
      cleanupWorkspace()
      cleanupAgentEvents()
      if (timeout) clearTimeout(timeout)
    }
  }, [loadNotes])

  const handleToggleState = useCallback(async (note: LiveNoteRow, active: boolean) => {
    setUpdatingPaths((prev) => new Set(prev).add(note.path))
    try {
      const knowledgeRelative = note.path.replace(/^knowledge\//, '')
      const result = await window.ipc.invoke('live-note:setActive', {
        filePath: knowledgeRelative,
        active,
      })

      if (!result.success || !result.live) {
        throw new Error(result.error ?? 'Failed to update live-note state')
      }

      analytics.liveNoteToggled(active)
      setNotes((prev) => prev.map((entry) => (
        entry.path === note.path
          ? {
              ...entry,
              isActive: result.live!.active !== false,
              lastRunAt: result.live!.lastRunAt ?? entry.lastRunAt,
              lastRunError: result.live!.lastRunError ?? null,
              lastAttemptAt: result.live!.lastAttemptAt ?? entry.lastAttemptAt,
            }
          : entry
      )))
    } catch (err) {
      console.error('Failed to update live-note state:', err)
      toast.error(err instanceof Error ? err.message : 'Failed to update live-note state')
    } finally {
      setUpdatingPaths((prev) => {
        const next = new Set(prev)
        next.delete(note.path)
        return next
      })
    }
  }, [])

  const handleStop = useCallback(async (note: LiveNoteRow) => {
    setStoppingPaths((prev) => new Set(prev).add(note.path))
    try {
      const knowledgeRelative = note.path.replace(/^knowledge\//, '')
      const result = await window.ipc.invoke('live-note:stop', { filePath: knowledgeRelative })
      if (result.success) analytics.liveNoteStopped()
      if (!result.success && result.error) {
        toast.error(result.error)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to stop run')
    } finally {
      setStoppingPaths((prev) => {
        const next = new Set(prev)
        next.delete(note.path)
        return next
      })
    }
  }, [])

  return (
    // The page every page is (2026-12-10, "pages look the same"; it was a bordered strip).
    <Page
      title="Live notes"
      description="Notes whose body is kept current by an agent. Toggle a note inactive to pause its agent."
      actions={
        <Button type="button" size="sm" onClick={onAddNewLiveNote}>
          New live note
        </Button>
      }
    >
        {/* The kit's states, at the page's edge (2026-12-10, "pages look the same"): an
            error was an empty state with the error for its title. */}
        {loading ? (
          <LoadingState />
        ) : error ? (
          <ErrorState title="Could not load live notes" onRetry={() => void loadNotes()}>{error}</ErrorState>
        ) : notes.length === 0 ? (
          <EmptyState icon={<RadioIcon />} title="No live notes yet">A live note's body is kept current by an agent. Make one with New live note.</EmptyState>
        ) : (
          // The kit's list (2026-12-10, "pages look the same"), with Background tasks'
          // rows: a click anywhere on a row opens the note.
          <List aria-label="Live notes">
            <ListHeader className={LIVE_NOTE_COLUMNS}><span>Note</span><span>Created</span><span>Last ran</span><span>State</span></ListHeader>
            {notes.map((note) => {
              const isUpdating = updatingPaths.has(note.path)
              const isStopping = stoppingPaths.has(note.path)
              const runState = agentStatus.get(note.path.replace(/^knowledge\//, ''))
              const isRunning = runState?.status === 'running'
              const hasError = !isRunning && !!note.lastRunError
              return (
                <ListRow key={note.path} className={LIVE_NOTE_COLUMNS}>
                  <AgentRowName name={wikiLabel(note.path)} onOpen={() => onOpenNote(note.path)}
                    detail={stripKnowledgePrefix(note.path)}
                    preview={note.objective.split('\n')[0].trim()}
                    {...(hasError && note.lastRunError ? { error: note.lastRunError } : {})} />
                  <span className="text-foreground">{formatDateLabel(note.createdAt)}</span>
                  <span className="text-foreground">{formatLastRanLabel(note.lastRunAt)}</span>
                  <AgentRowState label={`Live: ${wikiLabel(note.path)}`} running={isRunning} stopping={isStopping} updating={isUpdating}
                    active={note.isActive} onStop={() => handleStop(note)} onToggle={(checked) => { void handleToggleState(note, checked) }} />
                </ListRow>
              )
            })}
          </List>
        )}
    </Page>
  )
}
