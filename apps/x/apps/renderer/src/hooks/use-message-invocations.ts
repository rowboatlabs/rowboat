import { createContext, useContext, useState } from 'react'
import type { spaces } from '@x/shared'
import { canActInSpace, useSpaceAccess } from '@/lib/spaces-access'
import { noteInvocations, useAgentCapabilities } from '@/hooks/use-space-invocations'
import { toast } from '@/lib/toast'

// What a space's agents are doing, for whatever shows it: the line under a
// message (invocation-lines.tsx) and a huddle's task card (2026-12-01).

export interface InvocationsContextValue {
    byMessage: ReadonlyMap<string, spaces.Invocation[]>
    orgId: string
    selfId: string | null
    isAdmin: boolean
}

export const InvocationsContext = createContext<InvocationsContextValue>({ byMessage: new Map(), orgId: '', selfId: null, isAdmin: false })

export const RUNNING: readonly spaces.InvocationState[] = ['working', 'waiting']

export type InvocationAct = { label: 'Cancel' | 'Stop' | 'Stopping…'; stops: boolean; disabled: boolean; run: () => void }

/**
 * Ending one of these. The invoker can cancel a queued one; the invoker or an
 * admin can stop a running one when the agent's connector declared it can
 * stop. Null when there is nothing this person can do.
 */
export function useInvocationAct(list: readonly spaces.Invocation[]): (invocation: spaces.Invocation) => InvocationAct | null {
    const { orgId, selfId, isAdmin } = useContext(InvocationsContext)
    const { writable } = useSpaceAccess()
    const running = list.filter((i) => RUNNING.includes(i.state)).map((i) => i.agentId)
    const caps = useAgentCapabilities(orgId || undefined, running)
    const [busy, setBusy] = useState<string | null>(null)

    const cancel = async (invocation: spaces.Invocation) => {
        if (!canActInSpace(orgId, invocation.conversation.spaceId)) return
        setBusy(invocation.id)
        try {
            const { invocation: updated } = await window.ipc.invoke('spaces:cancelInvocation', { orgId, invocationId: invocation.id })
            noteInvocations(orgId, invocation.conversation.spaceId, [updated])
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not stop it', 'error')
        } finally {
            setBusy(null)
        }
    }

    return (invocation) => {
        const mine = invocation.trigger.authorId === selfId
        const run = () => void cancel(invocation)
        if (writable && mine && (invocation.state === 'queued' || invocation.state === 'pending')) {
            return { label: 'Cancel', stops: false, disabled: busy === invocation.id, run }
        }
        // A folded steer is stopped with its turn (2026-11-05): Stop sits on the turn's own line.
        if (writable && RUNNING.includes(invocation.state) && !invocation.steers && (mine || isAdmin) && caps.get(invocation.agentId)?.stop === true) {
            return { label: invocation.stopRequested ? 'Stopping…' : 'Stop', stops: true, disabled: busy === invocation.id || !!invocation.stopRequested, run }
        }
        return null
    }
}
