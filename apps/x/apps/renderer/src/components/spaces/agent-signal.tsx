import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, CircleAlert, CircleDashed } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Spinner } from '@/components/kit/page'
import { toast } from '@/components/kit/toast'
import { ConfirmButton, ScreenHeader } from '@/components/spaces/agent-tabs'
import { signalStatus } from '@/lib/agent-signal'

// A Muse's connection on its page (2026-12-17, Harshvardhan's plan; Sign out
// for its OAuth sign-in, 2026-12-20): whether
// Muse can talk to Rowboat (it signed in with its key) and whether Rowboat can
// reach Muse (it answered a test and keeps checking), with Test, and Copy and
// Replace for the address it checks. Read again every ten seconds while open,
// as often as Muse checks.

const REFRESH_MS = 10_000

export function MuseConnection({ orgId, agentId, lastSignedIn, mine }: {
    orgId: string
    agentId: string
    /** When any of its keys was last used: Muse signing in. */
    lastSignedIn: string | undefined
    mine: boolean
}) {
    const [signal, setSignal] = useState<spaces.AgentSignal | undefined>(undefined)
    const [busy, setBusy] = useState<'test' | 'replace' | 'signout' | null>(null)
    const [now, setNow] = useState(() => Date.now())

    const load = useCallback(async () => {
        try {
            setSignal((await window.ipc.invoke('spaces:getAgentSignal', { orgId, agentId })).signal)
        } catch {
            // Its owner's to read: someone else sees no address and no status.
        }
        setNow(Date.now())
    }, [orgId, agentId])

    useEffect(() => {
        if (!mine) return
        void load()
        const timer = setInterval(() => void load(), REFRESH_MS)
        return () => clearInterval(timer)
    }, [mine, load])

    if (!mine) return null

    const act = async (what: 'test' | 'replace' | 'signout') => {
        if (busy) return
        setBusy(what)
        try {
            const channel = what === 'test' ? 'spaces:testAgentSignal' : what === 'replace' ? 'spaces:replaceAgentSignal' : 'spaces:unlinkAgentOAuth'
            setSignal((await window.ipc.invoke(channel, { orgId, agentId })).signal)
            setNow(Date.now())
            toast.success(what === 'test' ? 'Test sent. Muse answers at its next check.' : what === 'replace' ? 'New address made. Send Muse the setup message again.' : 'Muse is signed out. Its key, if it has one, still works.')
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

    const status = signalStatus(signal, lastSignedIn, now)
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <ScreenHeader
                title="Connection"
                note="Muse can’t be called, so it checks this agent’s address every 10 seconds. The address says only whether work waits, never what."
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
                    {signal.oauth && (
                        <ConfirmButton
                            look="text"
                            label="Sign out"
                            question="Sign Muse out?"
                            description="Muse’s sign-in stops acting as this agent at once. A key it holds still works; revoke it under Keys to cut that off too."
                            busy={busy !== null}
                            onConfirm={() => void act('signout')}
                        />
                    )}
                </div>
            ) : (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><CircleAlert className="size-3.5" /> Loading…</p>
            )}
        </div>
    )
}
