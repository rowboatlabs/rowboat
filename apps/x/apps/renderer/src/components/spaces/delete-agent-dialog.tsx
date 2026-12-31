import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { refreshOrgRoster } from '@/hooks/use-space-members'
import { LOCAL_CONNECTION } from '@/lib/agent-kinds'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { toast } from '@/components/kit/toast'
import { useI18n } from '@/i18n'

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
    const { t } = useI18n()
    const local = agent.agentConnection === LOCAL_CONNECTION
    // The kit's ConfirmDialog (2026-12-10): it asks for the name, stays busy while the
    // server works, and says a failure on itself, open to try again.
    const remove = async () => {
        await window.ipc.invoke('spaces:deleteAgent', { orgId, agentId: agent.id })
        // A local agent's key and folder live on this computer: they go with it.
        if (local && LOCAL_RUNTIME) await window.ipc.invoke('spaces:forgetLocalAgent', { orgId, agentId: agent.id }).catch(() => { /* Best effort: the agent is deleted; a stale local key is harmless */ })
        refreshOrgRoster(orgId)
        toast.success(t('spaceAdmin.deletedToast', { name: agent.displayName }))
        await onDeleted?.()
    }
    const what = local
        ? t('agents.deleteLocalDesc')
        : hosted ? t('agents.deleteHostedDesc') : hosted === undefined ? t('agents.deleteMaybeHostedDesc') : t('agents.deleteRemoteDesc')
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
            title={t('spaceAdmin.deleteTitle', { name: agent.displayName })}
            description={t('agents.deleteTypeConfirm', { what })}
            typeToConfirm={agent.displayName} confirmLabel={t('agents.deleteNameBtn', { name: agent.displayName })} destructive />
    )
}
