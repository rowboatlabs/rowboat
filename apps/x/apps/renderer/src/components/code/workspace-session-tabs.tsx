import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from '@/components/kit/toast'
import { codeWorkspaceKey, type CodeSession } from '@x/shared/src/code-sessions.js'
import { IconButton, RowButton } from '@/components/kit/button'
import { cn } from '@/lib/utils'
import { useCodeSessions } from './use-code-sessions'
import { useUnreadCodeSessions } from './session-read-state'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { PaneHeader } from '@/components/kit/page'

export function WorkspaceSessionTabs({ session, onSelect }: { session: CodeSession; onSelect: (id: string) => void }) {
  const { sessions, statusOf, refresh } = useCodeSessions()
  const unreadSessions = useUnreadCodeSessions()
  const creatingRef = useRef(false)
  const [creating, setCreating] = useState(false)
  const members = sessions.filter((s) => codeWorkspaceKey(s) === codeWorkspaceKey(session))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  const create = async () => {
    if (creatingRef.current) return
    creatingRef.current = true
    setCreating(true)
    try {
      const result = await window.ipc.invoke('codeSession:create', {
        projectId: session.projectId, agent: session.agent, codeModeEnabled: session.codeModeEnabled,
        isolation: session.worktree ? 'worktree' : 'in-repo', workspaceSessionId: session.id,
        ...(session.agentModel ? { agentModel: session.agentModel } : {}),
        ...(session.agentEffort ? { agentEffort: session.agentEffort } : {}),
      })
      await refresh()
      onSelect(result.session.id)
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to create session') }
    finally { creatingRef.current = false; setCreating(false) }
  }
  return <PaneHeader className="min-w-0 items-stretch px-0">
    <div role="tablist" aria-label="Thread sessions" className="flex min-w-0 flex-1 overflow-x-auto">
      {members.map((member) => <RowButton key={member.id} type="button" role="tab" aria-selected={member.id === session.id}
        selected={member.id === session.id}
        onClick={() => onSelect(member.id)} title={`${member.title} · ${statusOf(member.id)}${member.doneAt ? ' · Done' : ''}`}
        className={cn('flex w-auto max-w-60 shrink-0 items-center gap-2 px-3 text-sm', member.id === session.id ? 'text-foreground' : 'text-muted-foreground')}>
        {statusOf(member.id) !== 'idle' && <span className={cn('size-1.5 shrink-0 rounded-full', statusOf(member.id) === 'working' ? 'working-dot bg-progress' : 'animate-pulse bg-warning')} />}
        <span className="truncate">{member.title}</span>
        {unreadSessions.has(member.id) && <UnreadBadge badge={{ unread: 1, forYou: 1 }} direct />}
      </RowButton>)}
    </div>
    <IconButton variant="ghost" size="xl" className="shrink-0 self-center" disabled={creating || !!session.worktree?.removedAt}
      label="New session in this thread" tooltip="New session in this thread" onClick={() => void create()}><Plus className="size-4" /></IconButton>
  </PaneHeader>
}
