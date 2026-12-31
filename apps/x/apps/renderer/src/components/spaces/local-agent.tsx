import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { CheckCircle2, Download, Folder, Laptop, TriangleAlert } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { kindInfo } from '@/lib/agent-kinds'
import { enabledOptimistic, startProvisioning, useProvisioning } from '@/lib/code-mode-provisioning'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { SectionTitle, Spinner } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// Local agents (Harbor spec §4 Agent members, 2026-10-28): the owner's own
// Claude Code or Codex, run by this computer as a Spaces agent. Main holds
// the key and runs it (core/spaces/local-agents.ts); this is where its owner
// picks the folder it works in and how it approves its own tool calls, on
// Add and later on its page. Both stay on this computer.

type Policy = spaces.SpacesLocalAgent['policy']

/** How it answers its own tool calls. Approving everything is the default (the user's call, 2026-10-28). */
export const POLICIES: ReadonlyArray<{ value: Policy; label: string; note: string }> = [
    { value: 'yolo', label: 'Approve everything', note: 'It edits files and runs commands without asking.' },
    { value: 'auto-approve-reads', label: 'Ask before changes', note: 'It reads freely; edits and commands wait for you in the thread.' },
    { value: 'ask', label: 'Ask for everything', note: 'Every tool call waits for you in the thread.' },
]

/** The engine code mode runs for each kind. */
const ENGINE: Record<spaces.SpacesLocalAgent['kind'], 'claude' | 'codex'> = { 'claude-code': 'claude', codex: 'codex' }

// --- what this computer runs: one store, kept fresh by main's pushes ---

let state: { agents: spaces.SpacesLocalAgent[]; defaultCwd: string } | null = null
const listeners = new Set<() => void>()
let started = false

function emit(next: typeof state) {
    state = next
    for (const fn of listeners) fn()
}

function ensureStarted() {
    if (started || !LOCAL_RUNTIME) return
    started = true
    window.ipc.on('spaces:localAgentsChanged', ({ agents }) => emit({ agents, defaultCwd: state?.defaultCwd ?? '' }))
    void window.ipc.invoke('spaces:localAgents', {}).then(emit).catch(() => emit({ agents: [], defaultCwd: '' }))
}

export function useLocalAgents(enabled = true): { agents: spaces.SpacesLocalAgent[]; defaultCwd: string } | null {
    useEffect(() => {
        if (enabled) ensureStarted()
    }, [enabled])
    return useSyncExternalStore(
        (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
        },
        () => state,
    )
}

/**
 * The kind's engine on this computer (code mode's, 2026-10-28): whether it is
 * installed and signed in, and installing it right from setup. The download
 * runs in main and keeps going if this unmounts (lib/code-mode-provisioning),
 * so Settings → Code Mode shows the same progress.
 */
export interface LocalEngine {
    label: string
    /** What signs it in, in a terminal. */
    signInCommand: string
    /** Unknown until checked. */
    status: { installed: boolean; signedIn: boolean; account?: { email?: string } } | null
    installing: boolean
    pct: number | null
    error?: string
    /** Download it, if it isn't here yet; resolves once it is. */
    install: () => Promise<void>
    recheck: () => void
}

export function useLocalEngine(kind: spaces.SpacesLocalAgent['kind'], enabled = true): LocalEngine {
    const engine = ENGINE[kind]
    const [status, setStatus] = useState<LocalEngine['status']>(null)
    const [tick, setTick] = useState(0)
    const prov = useProvisioning(engine)
    useEffect(() => {
        if (!enabled || !LOCAL_RUNTIME) return
        let live = true
        window.ipc.invoke('codeMode:checkAgentStatus', null)
            .then((all) => live && setStatus(all[engine]))
            .catch(() => live && setStatus(null))
        return () => {
            live = false
        }
    }, [engine, enabled, tick])
    const installed = (status?.installed ?? false) || enabledOptimistic.has(engine)
    return {
        label: kindInfo(kind).label,
        signInCommand: engine === 'claude' ? 'claude' : 'codex login',
        status: status && { ...status, installed },
        installing: prov !== undefined && prov.error === undefined,
        pct: prov?.pct ?? null,
        ...(prov?.error ? { error: prov.error } : {}),
        install: () =>
            installed
                ? Promise.resolve()
                : new Promise<void>((resolve, reject) =>
                      startProvisioning(
                          engine,
                          () => {
                              setTick((n) => n + 1)
                              resolve()
                          },
                          (message) => reject(new Error(t('localAgent.enableFailedMsg', { label: kindInfo(kind).label, message }))),
                      ),
                  ),
        recheck: () => setTick((n) => n + 1),
    }
}

/**
 * The engine, as a card on setup and on the agent's page: Claude Code or
 * Codex must be enabled on this computer to run at all, so the card says so
 * and offers Enable now; Add enables it anyway when it isn't (2026-10-28).
 * Signing in happens in a terminal, as in Settings → Code Mode.
 */
export function EngineCard({ engine }: { engine: LocalEngine }) {
    useI18n()
    const { status, label } = engine
    const enable = () => void engine.install().catch(() => {})
    let tone: 'ok' | 'todo' | 'error' = 'todo'
    let title: string
    let note: ReactNode = null
    let action: ReactNode = null
    if (engine.installing) {
        title = t('localAgent.enabling', { label })
        note = 'Downloading it to this computer. You can keep filling this in.'
    } else if (engine.error) {
        tone = 'error'
        title = t('localAgent.enableFailed', { label })
        note = engine.error
        action = <Button type="button" size="sm" variant="outline" onClick={enable}>{t('common.tryAgain')}</Button>
    } else if (!status) {
        title = t('localAgent.checking', { label })
    } else if (!status.installed) {
        title = t('localAgent.enableForRowboat', { label })
        note = t('localAgent.enableNote', { label })
        action = <Button type="button" size="sm" onClick={enable}>{t('localAgent.enableNow')}</Button>
    } else if (!status.signedIn) {
        title = t('localAgent.signInTo', { label })
        note = (
            <>
                {/* Exception (kit/badge): inline code, the command to run. */}
                {t('localAgent.signInRunPrefix')}<code className="rounded-xs bg-muted px-1 py-0.5 font-mono text-xs text-foreground">{engine.signInCommand}</code>{t('localAgent.signInRunSuffix')}
            </>
        )
        action = <Button type="button" size="sm" variant="outline" onClick={engine.recheck}>{t('localAgent.checkAgain')}</Button>
    } else {
        tone = 'ok'
        title = t('localAgent.readyHere', { label })
        note = status.account?.email ? `Signed in as ${status.account.email}` : 'Enabled and signed in.'
    }
    return (
        <Card
            variant={tone === 'todo' ? 'soft' : 'outline'}
            tone={tone === 'error' ? 'danger' : 'none'}
            size="sm"
            role={tone === 'error' ? 'alert' : 'status'}
            aria-label={t('localAgent.onThisComputerAria', { label })}
            className="flex min-w-0 items-center gap-3"
        >
            <span className={cn('flex size-5 shrink-0 items-center justify-center', tone === 'ok' ? 'text-success' : tone === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
                {engine.installing || !status ? <Spinner size="md" /> : tone === 'ok' ? <CheckCircle2 className="size-4" /> : tone === 'error' ? <TriangleAlert className="size-4" /> : <Download className="size-4" />}
            </span>
            <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-foreground">{title}</div>
                {note && <div className="mt-0.5 text-xs leading-snug text-muted-foreground">{note}</div>}
                {engine.installing && (
                    <div role="progressbar" aria-label={t('localAgent.enablingAria', { label })} aria-valuenow={engine.pct ?? undefined} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1 w-full overflow-hidden rounded-xs bg-muted">
                        <div className={cn('h-full bg-foreground/60 transition-[width]', engine.pct === null && 'w-1/3 animate-pulse')} style={engine.pct !== null ? { width: `${engine.pct}%` } : undefined} />
                    </div>
                )}
            </div>
            {action}
        </Card>
    )
}

async function pickFolder(current: string): Promise<string | null> {
    const { path } = await window.ipc.invoke('dialog:openDirectory', { title: t('localAgent.chooseFolderTitle'), ...(current ? { defaultPath: current } : {}) })
    return path
}

function FolderField({ value, onChange, disabled }: { value: string; onChange: (path: string) => void; disabled?: boolean }) {
    return (
        <div className="flex min-w-0 items-center gap-2">
            <Card variant="soft" size="none" className="flex h-8 min-w-0 flex-1 items-center gap-1.5 px-2 text-sm">
                <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate font-mono" title={value}>{value || t('localAgent.noFolderChosen')}</span>
            </Card>
            <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void pickFolder(value).then((path) => path && onChange(path))}
            >
                {t('localAgent.changeEllipsis')}
            </Button>
        </div>
    )
}

function policyLabel(value: Policy): string {
    return value === 'yolo' ? t('localAgent.policyYolo') : value === 'auto-approve-reads' ? t('localAgent.policyAutoReads') : t('localAgent.policyAsk')
}
function policyNote(value: Policy): string {
    return value === 'yolo' ? t('localAgent.policyYoloNote') : value === 'auto-approve-reads' ? t('localAgent.policyAutoReadsNote') : t('localAgent.policyAskNote')
}

function PolicyField({ value, onChange, disabled }: { value: Policy; onChange: (policy: Policy) => void; disabled?: boolean }) {
    useI18n()
    const note = policyNote(value)
    return (
        <div className="flex flex-col gap-1.5">
            <div role="radiogroup" aria-label={t('localAgent.approvals')} className="flex flex-wrap gap-1.5">
                {POLICIES.map((p) => (
                    <Button
                        key={p.value}
                        variant="outline"
                        size="sm"
                        role="radio"
                        aria-checked={p.value === value}
                        disabled={disabled}
                        onClick={() => onChange(p.value)}
                    >
                        {policyLabel(p.value)}
                    </Button>
                ))}
            </div>
            {note && <span className="text-xs text-muted-foreground">{note}</span>}
        </div>
    )
}

/** On Add: where it works and how it approves. */
export function LocalAgentFields({ cwd, onCwd, policy, onPolicy }: {
    cwd: string
    onCwd: (path: string) => void
    policy: Policy
    onPolicy: (policy: Policy) => void
}) {
    return (
        <>
            <div className="mt-4 flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">{t('localAgent.worksIn')}</span>
                <FolderField value={cwd} onChange={onCwd} />
                <span className="text-xs text-muted-foreground">{t('localAgent.worksInNote')}</span>
            </div>
            <div className="mt-4 flex flex-col gap-1.5">
                <span className="text-sm font-medium text-foreground">{t('localAgent.approvals')}</span>
                <PolicyField value={policy} onChange={onPolicy} />
            </div>
        </>
    )
}

function statusLine(local: spaces.SpacesLocalAgent | undefined, whose: string): string {
    if (!local) return t('localAgent.runsOnOther', { whose })
    switch (local.status) {
        case 'online':
            return t('localAgent.runningHere')
        case 'connecting':
            return t('localAgent.connectingHere')
        case 'offline':
            return t('localAgent.notConnectedHere')
        case 'error':
            return local.error ?? 'Not running.'
    }
}

/** On its page: where it runs, and for its owner, the folder and approvals, or running it here. */
export function LocalAgentSection({ orgId, agent, mine, ownerName }: { orgId: string; agent: spaces.Member; mine: boolean; ownerName: string }) {
    const local = useLocalAgents()
    const here = local?.agents.find((a) => a.orgId === orgId && a.agentId === agent.id)
    const [busy, setBusy] = useState(false)
    const [cwd, setCwd] = useState('')
    const [policy, setPolicy] = useState<Policy>('yolo')
    const kind = agent.agentKind === 'codex' ? 'codex' : 'claude-code'
    const engine = useLocalEngine(kind, mine)

    useEffect(() => {
        if (!here && local?.defaultCwd && !cwd) setCwd(local.defaultCwd)
    }, [here, local?.defaultCwd, cwd])

    const run = async (fn: () => Promise<unknown>, done?: string) => {
        if (busy) return
        setBusy(true)
        try {
            await fn()
            if (done) toast.success(done)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('localAgent.somethingWentWrong'))
        } finally {
            setBusy(false)
        }
    }

    const update = (change: { cwd?: string; policy?: Policy }) =>
        void run(() => window.ipc.invoke('spaces:updateLocalAgent', { orgId, agentId: agent.id, ...change }))

    return (
        <section aria-label={t('localAgent.thisComputerAria')} className="flex min-w-0 flex-col gap-3">
            <div>
                <SectionTitle as="h3" size="sm" className="flex items-center gap-1.5"><Laptop className="size-4" /> {mine ? t('localAgent.onYourComputer') : t('localAgent.onOwnersComputer', { owner: ownerName })}</SectionTitle>
                <p role="status" className={cn('mt-0.5 text-sm leading-snug', here?.status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
                    {mine && !here && LOCAL_RUNTIME ? 'Not running on this computer. Run it here to have it answer from this one.' : statusLine(here, mine ? 'your' : `${ownerName}’s`)}
                </p>
            </div>
            {mine && LOCAL_RUNTIME && here && (
                <>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-foreground">{t('localAgent.worksIn')}</span>
                        <FolderField value={here.cwd} disabled={busy} onChange={(path) => update({ cwd: path })} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-foreground">{t('localAgent.approvals')}</span>
                        <PolicyField value={here.policy} disabled={busy} onChange={(next) => update({ policy: next })} />
                    </div>
                    {here.status === 'error' && (
                        <div>
                            <Button size="sm" disabled={busy} onClick={() => void run(() => window.ipc.invoke('spaces:connectLocalAgent', { orgId, agentId: agent.id, cwd: here.cwd, policy: here.policy }), t('localAgent.runsHereAgain', { name: agent.displayName }))}>
                                {busy && <Spinner size="sm" />} {t('connections.reconnect')}
                            </Button>
                        </div>
                    )}
                    <EngineCard engine={engine} />
                </>
            )}
            {mine && LOCAL_RUNTIME && !here && local && (
                <>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-foreground">{t('localAgent.worksIn')}</span>
                        <FolderField value={cwd} disabled={busy} onChange={setCwd} />
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-foreground">{t('localAgent.approvals')}</span>
                        <PolicyField value={policy} disabled={busy} onChange={setPolicy} />
                    </div>
                    <EngineCard engine={engine} />
                    <div>
                        <Button
                            size="sm"
                            disabled={busy || engine.installing || !cwd}
                            onClick={() =>
                                void run(async () => {
                                    // Installs its engine first when it isn't on this computer yet.
                                    await engine.install()
                                    await window.ipc.invoke('spaces:connectLocalAgent', { orgId, agentId: agent.id, cwd, policy })
                                }, t('localAgent.runsHereNow', { name: agent.displayName }))
                            }
                        >
                            {(busy || engine.installing) && <Spinner size="sm" />}
                            {engine.status && !engine.status.installed ? t('localAgent.enableAndRunHere', { label: engine.label }) : t('localAgent.runOnThisComputer')}
                        </Button>
                        <p className="mt-1 text-xs text-muted-foreground">{t('localAgent.oneComputerNote')}</p>
                    </div>
                </>
            )}
        </section>
    )
}
