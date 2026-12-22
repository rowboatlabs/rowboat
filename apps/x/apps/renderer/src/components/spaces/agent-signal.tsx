import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, CircleAlert, CircleDashed } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Spinner } from '@/components/kit/page'
import { toast } from '@/components/kit/toast'
import { ConfirmButton, ScreenHeader } from '@/components/spaces/agent-tabs'
import { freshSignIn, signalStatus } from '@/lib/agent-signal'

// A Muse's connection on its page (2026-12-17, Harshvardhan's plan): whether
// Muse can talk to Rowboat (it signed in with its key) and whether Rowboat can
// reach Muse (it answered a test and keeps checking), with Test, and Copy and
// Replace for the address it checks. Read again every ten seconds while open,
// as often as Muse checks. Its keys are read on the same tick (2026-12-22,
// #1811's simulator check): Muse first signs in while its owner watches this
// page, and "can talk" stayed off until the page was opened again.

const REFRESH_MS = 10_000

export function MuseConnection({ orgId, agentId, lastSignedIn, mine }: {
    orgId: string
    agentId: string
    /** When any of its keys was last used: Muse signing in. */
    lastSignedIn: string | undefined
    mine: boolean
}) {
    const [signal, setSignal] = useState<spaces.AgentSignal | undefined>(undefined)
    const [busy, setBusy] = useState<'test' | 'replace' | null>(null)
    const [now, setNow] = useState(() => Date.now())
    const [listings, setListings] = useState<spaces.AgentListing[] | null>(null)
    const signedIn = freshSignIn(lastSignedIn, listings, agentId)

    const load = useCallback(async () => {
        const [read, listed] = await Promise.allSettled([
            window.ipc.invoke('spaces:getAgentSignal', { orgId, agentId }),
            window.ipc.invoke('spaces:listAgents', { orgId }),
        ])
        // Its owner's to read: someone else sees no address and no status.
        if (read.status === 'fulfilled') setSignal(read.value.signal)
        // A failed listing keeps the last one read.
        if (listed.status === 'fulfilled') setListings(listed.value.agents)
        setNow(Date.now())
    }, [orgId, agentId])

    useEffect(() => {
        if (!mine) return
        void load()
        const timer = setInterval(() => void load(), REFRESH_MS)
        return () => clearInterval(timer)
    }, [mine, load])

    if (!mine) return null

    const act = async (what: 'test' | 'replace') => {
        if (busy) return
        setBusy(what)
        try {
            const channel = what === 'test' ? 'spaces:testAgentSignal' : 'spaces:replaceAgentSignal'
            setSignal((await window.ipc.invoke(channel, { orgId, agentId })).signal)
            setNow(Date.now())
            toast.success(what === 'test' ? 'Test sent. Muse answers at its next check.' : 'New address made. Send Muse the setup message again.')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'That didn’t go through')
        } finally {
            setBusy(null)
        }
    }

    const copy = async () => {
        if (!signal) return
        await navigator.clipboard.writeText(signal.url)
        toast.success('Address copied')
    }

    const status = signalStatus(signal, signedIn, now)
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <ScreenHeader
                title="Connection"
                note="Muse can’t be called, so it checks this agent’s address every 5 seconds. The address says only whether work waits, never what."
            />
            {status.warning && <Card role="status" tone="warning" size="sm" className="text-sm">{status.warning}</Card>}
            {[status.talks, status.reaches].map((s) => (
                <p key={s.line} className={`flex items-start gap-1.5 text-sm ${s.ok ? '' : 'text-muted-foreground'}`}>
                    {s.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" /> : <CircleDashed className="mt-0.5 size-3.5 shrink-0" />}
                    <span className="min-w-0 break-words">{s.line}</span>
                </p>
            ))}
            {signal ? (
                <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void act('test')}>
                        {busy === 'test' && <Spinner size="sm" />} Test
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => void copy()}>Copy address</Button>
                    <ConfirmButton
                        look="text"
                        label="Replace address"
                        question="Replace the address?"
                        description="The old one stops working at once. Send Muse the setup message again so it checks the new one."
                        busy={busy !== null}
                        onConfirm={() => void act('replace')}
                    />
                </div>
            ) : (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><CircleAlert className="size-3.5" /> Loading…</p>
            )}
        </div>
    )
}
