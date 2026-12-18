import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { refreshOrgRoster } from '@/hooks/use-space-members'
import { LOCAL_CONNECTION } from '@/lib/agent-kinds'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { toast } from '@/components/kit/toast'

// Delete an agent you own (2026-11-13): opened from the agent card's ⋯ menu,
// which replaced the agent page's Danger zone. Like deleting a space, it asks
// for the name: the server does not confirm on its own.

export function DeleteAgentDialog({ orgId, agent, hosted, open, onOpenChange, onDeleted }: {
    orgId: string
    agent: spaces.Member
    /** Runs on Maritime: its VM goes too. Unknown (the Agents page) reads as "if". */
    hosted?: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
    onDeleted?: () => Promise<void> | void
}) {
    const local = agent.agentConnection === LOCAL_CONNECTION
    // The kit's ConfirmDialog (2026-12-10): it asks for the name, stays busy while the
    // server works, and says a failure on itself, open to try again.
    const remove = async () => {
        await window.ipc.invoke('spaces:deleteAgent', { orgId, agentId: agent.id })
        // A local agent's key and folder live on this computer: they go with it.
        if (local && LOCAL_RUNTIME) await window.ipc.invoke('spaces:forgetLocalAgent', { orgId, agentId: agent.id }).catch(() => { /* Best effort: the agent is deleted; a stale local key is harmless */ })
        refreshOrgRoster(orgId)
        toast.success(`Deleted ${agent.displayName}`)
        await onDeleted?.()
    }
    const what = local
        ? 'It stops on this computer, leaves every space and loses its keys. Its messages and your folder stay.'
        : `It leaves every space and loses its keys${hosted ? ', and its Maritime VM is deleted' : hosted === undefined ? ' (a Maritime VM goes too)' : ''}. Its messages stay.`
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
            title={`Delete ${agent.displayName}?`}
            description={`${what} Type its name to confirm.`}
            typeToConfirm={agent.displayName} confirmLabel={`Delete ${agent.displayName}`} destructive />
    )
}
