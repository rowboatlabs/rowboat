import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from '@/components/kit/toast'
import { codeWorkspaceKey, type CodeSession } from '@x/shared/src/code-sessions.js'
import { IconButton } from '@/components/kit/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/kit/tabs'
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
    <Tabs value={session.id} onValueChange={onSelect} className="flex min-w-0 flex-1">
      <TabsList size="sm" onBar aria-label="Thread sessions">
        {members.map((member) => <TabsTrigger key={member.id} value={member.id} className="max-w-60"
          icon={statusOf(member.id) !== 'idle' ? <span className={cn('size-1.5 shrink-0 rounded-full', statusOf(member.id) === 'working' ? 'working-dot bg-progress' : 'animate-pulse bg-warning')} /> : undefined}>
          <span className="truncate" title={`${member.title} · ${statusOf(member.id)}${member.doneAt ? ' · Done' : ''}`}>{member.title}</span>
          {unreadSessions.has(member.id) && <UnreadBadge badge={{ unread: 1, forYou: 1 }} direct />}
        </TabsTrigger>)}
      </TabsList>
    </Tabs>
    <IconButton variant="ghost" size="xl" className="shrink-0 self-center" disabled={creating || !!session.worktree?.removedAt}
      label="New session in this thread" tooltip="New session in this thread" onClick={() => void create()}><Plus className="size-4" /></IconButton>
  </PaneHeader>
}
