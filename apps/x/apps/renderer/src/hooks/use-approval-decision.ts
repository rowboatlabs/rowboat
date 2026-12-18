import { useState } from 'react'
import type { spaces } from '@x/shared'
import { toast } from '@/components/kit/toast'

/** Deciding an agent's approval: the card in the thread, and a huddle's task card (2026-12-01). */
export function useApprovalDecision(approval: spaces.Approval | undefined, orgId: string | undefined, onDecided?: () => void) {
    // The decision's own response, until the refetch brings it (or something newer).
    const [local, setLocal] = useState<spaces.Approval | null>(null)
    const shown = approval && local && local.id === approval.id && local.updatedAt >= approval.updatedAt ? local : approval
    const [busy, setBusy] = useState<spaces.ApprovalChoice | null>(null)

    const decide = async (decision: spaces.ApprovalChoice, noteText?: string) => {
        if (!orgId || busy || !shown) return
        setBusy(decision)
        try {
            const res = await window.ipc.invoke('spaces:decideApproval', {
                orgId,
                spaceId: shown.conversation.spaceId,
                approvalId: shown.id,
                decision,
                ...(noteText ? { note: noteText } : {}),
            })
            setLocal(res.approval)
            onDecided?.()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not send the decision')
        } finally {
            setBusy(null)
        }
    }
    return { shown, busy, decide }
}
