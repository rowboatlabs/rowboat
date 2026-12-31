import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// One-click ChatGPT sign-in for a hosted Codex (2026-12-05), and a hosted Hermes since 2026-12-22. It replaces typing
// `codex login --device-auth` into the Terminal tab and then pressing Check
// sign-in. Harbor starts the device login on the VM and answers its page and
// code. The page opens the sign-in page, shows the code with Copy, and checks
// on its own until the login lands, then the agent runs on the plan.

/** How often the page asks Harbor whether the login has landed. */
export const SIGN_IN_POLL_MS = 4_000

type Device = spaces.HostingDeviceSignIn

function open(url: string) {
    // Desktop's main process routes window.open to the browser; on the web it is a new tab.
    window.open(url, '_blank', 'noopener,noreferrer')
}

export function ChatGptSignIn({ orgId, agent, plan, ready, autoStart = false, onSignedIn }: {
    orgId: string
    agent: spaces.Member
    /** Already on the plan: the button checks again, which also re-applies the VM's setup. */
    plan: boolean
    ready: boolean
    /** Start the login as soon as this shows, with no click: the simple create flow's last step (2026-12-05). */
    autoStart?: boolean
    onSignedIn: (wasOnPlan: boolean) => Promise<void>
}) {
    const [starting, setStarting] = useState(false)
    const [checking, setChecking] = useState(false)
    const { t } = useI18n()
    const [device, setDevice] = useState<Device | null>(null)
    const [expired, setExpired] = useState(false)
    const [copied, setCopied] = useState(false)
    const onSignedInRef = useRef(onSignedIn)
    useEffect(() => {
        onSignedInRef.current = onSignedIn
    }, [onSignedIn])

    const check = async (): Promise<boolean> => {
        const found = await window.ipc.invoke('spaces:checkHostingSignIn', { orgId, agentId: agent.id })
        if (found.signedIn) await onSignedInRef.current(plan)
        return found.signedIn
    }

    const copy = (code: string) =>
        void navigator.clipboard.writeText(code).then(
            () => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
            },
            () => undefined,
        )

    const start = async () => {
        if (starting) return
        setStarting(true)
        setExpired(false)
        try {
            const { signIn } = await window.ipc.invoke('spaces:startHostingSignIn', { orgId, agentId: agent.id })
            setDevice(signIn)
            copy(signIn.code)
            open(signIn.url)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentSignIn.startFailed'))
        } finally {
            setStarting(false)
        }
    }

    const autoStarted = useRef(false)
    useEffect(() => {
        if (!autoStart || autoStarted.current || !ready || plan) return
        autoStarted.current = true
        void start()
        // Once, when the agent is first ready; start reads nothing that changes before then.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [autoStart, ready, plan])

    // While a code is out, ask Harbor every few seconds; stop when it lands or the code expires.
    useEffect(() => {
        if (!device) return
        let live = true
        let busy = false
        const tick = async () => {
            if (!live || busy) return
            if (Date.parse(device.expiresAt) <= Date.now()) {
                setExpired(true)
                setDevice(null)
                return
            }
            busy = true
            try {
                if (await check()) {
                    if (live) setDevice(null)
                }
            } catch {
                // A failed check is retried on the next tick; the owner sees the panel still waiting.
            } finally {
                busy = false
            }
        }
        const timer = setInterval(() => void tick(), SIGN_IN_POLL_MS)
        return () => {
            live = false
            clearInterval(timer)
        }
        // check reads the latest callback through a ref; a new code restarts the loop.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [device])

    const checkAgain = async () => {
        if (checking) return
        setChecking(true)
        try {
            if (!(await check())) toast.error(t('agentSignIn.notSignedIn', { name: agent.displayName }))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentSignIn.checkFailed'))
        } finally {
            setChecking(false)
        }
    }

    if (plan && !device) {
        return (
            <Button size="sm" variant="outline" disabled={!ready || checking} onClick={() => void checkAgain()}>
                {checking && <Spinner size="sm" />}
                {t('localAgent.checkAgain')}
            </Button>
        )
    }

    return (
        <>
            {!device && (
                <Button size="sm" disabled={!ready || starting} onClick={() => void start()}>
                    {starting && <Spinner size="sm" />}
                    {starting ? t('agentSignIn.starting') : expired ? t('agentSignIn.getNewCode') : t('agentSignIn.signInWithChatgpt')}
                </Button>
            )}
            {expired && !device && <p className="basis-full text-xs text-destructive">{t('agentSignIn.codeExpired')}</p>}
            {device && (
                <Card role="region" aria-label={t('agentSignIn.regionAria')} variant="soft" size="sm" className="flex basis-full flex-col gap-2">
                    <p className="text-sm text-foreground">{t('agentSignIn.enterCodePrompt')}</p>
                    <div className="flex flex-wrap items-center gap-2">
                        {/* Exception (kit/card): the one-time code itself, a value to read and type like inline code, not a card. */}
                        <span aria-label={t('agentSignIn.codeAria')} className="rounded-md border border-border bg-background px-3 py-1.5 font-mono text-lg font-semibold tracking-widest text-foreground select-all">
                            {device.code}
                        </span>
                        <Button size="sm" variant="outline" onClick={() => copy(device.code)}>
                            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                            {copied ? t('common.copied') : t('agentSignIn.copyCode')}
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => open(device.url)}>
                            {t('agentSignIn.openPage')} <ArrowUpRight className="size-3.5" />
                        </Button>
                    </div>
                    <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Spinner size="xs" />
                        {t('agentSignIn.waitingFinish', { name: agent.displayName })}
                        <TextButton type="button" variant="muted" className="ml-1" onClick={() => setDevice(null)}>
                            {t('common.cancel')}
                        </TextButton>
                    </p>
                </Card>
            )}
        </>
    )
}
