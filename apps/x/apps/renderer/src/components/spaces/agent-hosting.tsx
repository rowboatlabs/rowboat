import { useCallback, useEffect, useRef, useState } from 'react'
import { FileText, Folder, Play, RefreshCw, Square } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Checkbox, Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { fail, type HostingState } from '@/components/spaces/agent-hosting-state'
import { ConfirmButton, FormCard, Row, RowAction, Rows, ScreenHeader, Subhead, Tag } from '@/components/spaces/agent-tabs'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/kit/search-field'
import { EmptyState, LoadingState, Spinner } from '@/components/kit/page'
import { t as tr, useI18n } from '@/i18n'

// Managing a managed agent's VM from its page (2026-10-27, Harbor spec §8
// Maritime, the management area). The owner has no login on the platform,
// so everything goes through Harbor on the deployment's key: the machine and
// its power, environment variables (a secret's value is never read back),
// one shell command at a time with its output, the platform's logs, the VM's
// files, and for Hermes the VM's skills and the platform's triggers. Each is
// a tab on the agent page; a delete (a variable, a path, a skill, an
// automation) sits on its own row and asks once more (2026-11-13). The page (agent-page.tsx) composes the tabs; the state
// they share is in agent-hosting-state.ts.

const COMMAND_POLL_MS = 1_000

/** The machine as Maritime sees it, with a lamp, and its power: wake or sleep, restart, reload the environment. */
export function MachineBlock({ orgId, agentId, state }: { orgId: string; agentId: string; state: HostingState }) {
    const { machine, setMachine } = state
    useI18n()
    const [busy, setBusy] = useState<string | null>(null)
    const act = async (action: spaces.HostingPowerAction) => {
        setBusy(action)
        try {
            setMachine((await window.ipc.invoke('spaces:hostingPower', { orgId, agentId, action })).machine)
            toast.success(action === 'wake' ? tr('hosting.awake') : action === 'sleep' ? tr('hosting.asleep') : action === 'restart' ? tr('hosting.restarting') : tr('hosting.envReloaded'))
        } catch (err) {
            fail(err, tr('hosting.powerActionFailed', { action }))
        } finally {
            setBusy(null)
        }
    }
    const asleep = machine?.status === 'sleeping' || machine?.status === 'stopped'
    const awake = machine?.status === 'active' || machine?.status === 'running'
    const button = (action: spaces.HostingPowerAction, label: string) => (
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void act(action)}>
            {busy === action ? <Spinner size="sm" /> : null}
            {label}
        </Button>
    )
    return (
        <Card role="group" aria-label={tr('agentPage.machine')} size="sm" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex min-w-0 flex-1 basis-48 items-center gap-2.5">
                <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full ring-4', awake ? 'bg-success ring-success/15' : asleep ? 'bg-muted-foreground/50 ring-muted-foreground/10' : 'bg-warning ring-warning/15')} />
                <div className="min-w-0">
                    <p className="text-base leading-tight font-semibold text-foreground capitalize">{machine ? machine.status.replace(/_/g, ' ') : tr('hosting.unknownStatus')}</p>
                    <p className="text-xs text-muted-foreground">{machine ? tr('hosting.asMaritimeSees', { tierPrefix: machine.tier ? tr('hosting.tierPrefix', { tier: machine.tier.replace(/_/g, ' ') }) : '' }) : tr('hosting.maritimeUnreachable')}</p>
                </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
                {asleep ? button('wake', tr('hosting.wake')) : button('sleep', tr('hosting.sleep'))}
                {button('restart', tr('hosting.restart'))}
                {button('reload', tr('hosting.reloadEnv'))}
            </div>
        </Card>
    )
}

const gb = (memMb: number) => `${Number.isInteger(memMb / 1024) ? memMb / 1024 : (memMb / 1024).toFixed(1)} GB`
const perMonth = (cents: number) => `~$${(cents / 100).toFixed(2)}/mo`

/**
 * The machine's size (2026-11-04): memory and disk within what Maritime
 * allows, each memory size with Maritime's own estimate. Every number comes
 * from Harbor, which reads it from the platform; nothing is priced here. A new
 * size applies by restarting the machine; the free plan keeps the smallest.
 */
export function SizeBlock({ orgId, agentId }: { orgId: string; agentId: string }) {
    const [size, setSize] = useState<spaces.HostingSize | null>(null)
    const [memMb, setMemMb] = useState<number | undefined>(undefined)
    const [diskGb, setDiskGb] = useState('')
    const [busy, setBusy] = useState(false)
    const show = useCallback((s: spaces.HostingSize) => {
        setSize(s)
        setMemMb(s.memMb ?? s.memOptions[0]?.memMb)
        setDiskGb(s.diskGb !== undefined ? String(s.diskGb) : '')
    }, [])
    useEffect(() => {
        let gone = false
        window.ipc.invoke('spaces:getHostingSize', { orgId, agentId }).then(({ size: s }) => { if (!gone) show(s) }).catch(() => { if (!gone) setSize(null) })
        return () => { gone = true }
    }, [orgId, agentId, show])
    if (!size || size.memOptions.length === 0) return null
    const disk = Number(diskGb)
    const diskOk = Number.isInteger(disk) && disk > 0 && (size.maxDiskGb === undefined || disk <= size.maxDiskGb)
    const changed = memMb !== size.memMb || (size.diskGb !== undefined && disk !== size.diskGb)
    const apply = async () => {
        if (!memMb || !diskOk || busy) return
        setBusy(true)
        try {
            show((await window.ipc.invoke('spaces:setHostingSize', { orgId, agentId, memMb, diskGb: disk })).size)
            toast.success(tr('hosting.resizedToast'))
        } catch (err) {
            fail(err, tr('hosting.resizeFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Card role="group" aria-label={tr('hosting.sizeTitle')} size="sm" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
                <p className="text-base font-semibold text-foreground">{tr('hosting.sizeTitle')}</p>
                <p className="text-xs text-muted-foreground">{tr('hosting.billedAtCost', { vcpuPrefix: size.vcpus ? `${size.vcpus} vCPU · ` : '' })}</p>
            </div>
            <div role="radiogroup" aria-label={tr('hosting.memoryAria')} className="flex flex-wrap gap-1.5">
                {size.memOptions.map((o) => (
                    <RowButton
                        key={o.memMb}
                        role="radio"
                        aria-checked={memMb === o.memMb}
                        selected={memMb === o.memMb}
                        disabled={!size.resizable || busy}
                        onClick={() => setMemMb(o.memMb)}
                        className="flex w-auto min-w-20 flex-col items-start px-2.5 py-1.5"
                    >
                        <span className="text-sm font-medium text-foreground">{gb(o.memMb)}</span>
                        {o.centsPerMonth !== undefined && <span className="text-xs text-muted-foreground">{perMonth(o.centsPerMonth)}</span>}
                    </RowButton>
                ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-foreground">
                {tr('hosting.disk')}
                <Input type="number" min={1} {...(size.maxDiskGb !== undefined ? { max: size.maxDiskGb } : {})} value={diskGb} disabled={!size.resizable || busy} onChange={(e) => setDiskGb(e.target.value)} aria-label={tr('hosting.diskGbAria')} size="md" className="w-20" />
                <span className="text-muted-foreground">GB{size.maxDiskGb !== undefined ? tr('hosting.upToGb', { max: size.maxDiskGb }) : ''}</span>
            </label>
            {size.resizable ? (
                <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">{tr('hosting.sizeEstimateNote')}</p>
                    <Button size="sm" disabled={!changed || !diskOk || busy} onClick={() => void apply()}>
                        {busy && <Spinner size="sm" />}
                        {tr('hosting.applyAndRestart')}
                    </Button>
                </div>
            ) : (
                <div className="flex items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">{size.reason}</p>
                    {size.upgradeUrl && (
                        <Button size="sm" variant="outline" onClick={() => window.open(size.upgradeUrl)}>
                            {tr('hosting.upgrade')}
                        </Button>
                    )}
                </div>
            )}
        </Card>
    )
}

/** Environment variables on the VM: a secret shows as set, never its value; a reload or restart applies changes. */
export function EnvScreen({ orgId, agentId, state }: { orgId: string; agentId: string; state: HostingState }) {
    const { env, setEnv, setMachine } = state
    const [key, setKey] = useState('')
    const [value, setValue] = useState('')
    const [secret, setSecret] = useState(true)
    const [busy, setBusy] = useState(false)
    const [reloading, setReloading] = useState(false)
    const [deleting, setDeleting] = useState<string | null>(null)
    const remove = async (name: string) => {
        setDeleting(name)
        try {
            setEnv((await window.ipc.invoke('spaces:deleteHostingEnv', { orgId, agentId, key: name })).env)
            toast.success(tr('hosting.itemDeleted', { name }))
        } catch (err) {
            fail(err, tr('hosting.deleteVarFailed'))
        } finally {
            setDeleting(null)
        }
    }
    const valueField = useRef<HTMLInputElement>(null)
    const valid = /^[A-Z_][A-Z0-9_]{0,255}$/.test(key)
    const replacing = env?.some((v) => v.key === key) === true
    const save = async () => {
        if (!valid || busy) return
        setBusy(true)
        try {
            setEnv((await window.ipc.invoke('spaces:setHostingEnv', { orgId, agentId, key, value, secret })).env)
            setKey('')
            setValue('')
            toast.success(tr('hosting.varSavedReload', { key }))
        } catch (err) {
            fail(err, tr('hosting.saveVarFailed'))
        } finally {
            setBusy(false)
        }
    }
    const reload = async () => {
        setReloading(true)
        try {
            setMachine((await window.ipc.invoke('spaces:hostingPower', { orgId, agentId, action: 'reload' })).machine)
            toast.success(tr('hosting.envReloaded'))
        } catch (err) {
            fail(err, tr('hosting.reloadEnvFailed'))
        } finally {
            setReloading(false)
        }
    }
    return (
        <>
            <ScreenHeader
                title={tr('agentPage.tabEnvironment')}
                note={tr('hosting.envNote')}
                action={
                    <Button size="sm" variant="outline" disabled={reloading} onClick={() => void reload()}>
                        {reloading && <Spinner size="sm" />}
                        {tr('hosting.reloadEnv')}
                    </Button>
                }
            />
            <FormCard title={replacing ? tr('hosting.replaceVarTitle', { key }) : tr('hosting.addVarTitle')} onSubmit={() => void save()}>
                <div className="flex flex-wrap items-center gap-1.5">
                    <Input value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} placeholder="KEY" aria-label={tr('hosting.varNameAria')} size="md" className="w-40 font-mono" />
                    <Input ref={valueField} type={secret ? 'password' : 'text'} value={value} onChange={(e) => setValue(e.target.value)} placeholder={tr('hosting.varValuePlaceholder')} aria-label={tr('hosting.varValueAria')} size="md" className="min-w-0 flex-1 basis-40 font-mono" autoComplete="off" />
                    <label className="flex items-center gap-1 text-sm text-muted-foreground">
                        <Checkbox checked={secret} onChange={(e) => setSecret(e.target.checked)} aria-label={tr('hosting.secretAria')} /> {tr('hosting.secret')}
                    </label>
                    <Button type="submit" size="sm" disabled={!valid || busy}>
                        {busy && <Spinner size="sm" />}
                        {replacing ? tr('hosting.replaceVarBtn') : tr('hosting.addVarBtn')}
                    </Button>
                </div>
            </FormCard>
            {env === null ? (
                <LoadingState size="sm" />
            ) : env.length === 0 ? (
                <EmptyState title={tr('hosting.noEnvVars')} />
            ) : (
                <Rows label={tr('hosting.envVarsAria')}>
                    {env.map((v) => (
                        <Row key={v.key} className="font-mono">
                            <span className="shrink-0 font-medium text-foreground">{v.key}</span>
                            <span className="min-w-0 flex-1 truncate text-muted-foreground">{v.secret ? '••••••••' : v.value}</span>
                            {v.secret && <Tag tone="warn">{tr('hosting.secret')}</Tag>}
                            {v.warning && <Tag tone="warn" title={v.warning}>!</Tag>}
                            <RowAction
                                disabled={busy}
                                onClick={() => {
                                    setKey(v.key)
                                    setSecret(v.secret)
                                    setValue('')
                                    valueField.current?.focus()
                                }}
                            >
                                {tr('filesTab.replace')}
                            </RowAction>
                            <ConfirmButton look="text" label={tr('common.delete')} question={tr('hosting.deleteVarQ', { key: v.key })} description={tr('hosting.deleteVarDesc')} disabled={busy} busy={deleting === v.key} onConfirm={() => void remove(v.key)} />
                        </Row>
                    ))}
                </Rows>
            )}
        </>
    )
}

/** One shell command on the VM, read every second until it ends. Nothing persists between commands. */
export function CommandsScreen({ orgId, agentId }: { orgId: string; agentId: string }) {
    const [command, setCommand] = useState('')
    const [execution, setExecution] = useState<spaces.HostingExecution | null>(null)
    const [busy, setBusy] = useState(false)
    const running = execution?.status === 'running'

    useEffect(() => {
        if (!running || !execution) return
        const id = execution.id
        const timer = setInterval(async () => {
            try {
                const { execution: next } = await window.ipc.invoke('spaces:getHostingCommand', { orgId, agentId, executionId: id })
                setExecution(next)
            } catch (err) {
                fail(err, 'Lost the command')
                setExecution((e) => (e ? { ...e, status: 'failed' } : e))
            }
        }, COMMAND_POLL_MS)
        return () => clearInterval(timer)
    }, [running, execution, orgId, agentId])

    const run = async () => {
        if (!command.trim() || busy || running) return
        setBusy(true)
        try {
            setExecution((await window.ipc.invoke('spaces:runHostingCommand', { orgId, agentId, command: command.trim() })).execution)
        } catch (err) {
            fail(err, tr('hosting.runCmdFailed'))
        } finally {
            setBusy(false)
        }
    }
    const stop = async () => {
        if (!execution) return
        try {
            setExecution((await window.ipc.invoke('spaces:cancelHostingCommand', { orgId, agentId, executionId: execution.id })).execution)
        } catch (err) {
            fail(err, tr('hosting.stopCmdFailed'))
        }
    }
    const outcome = !execution ? '' : running ? tr('hosting.cmdRunning') : execution.status === 'cancelled' ? tr('hosting.cmdStopped') : tr('hosting.cmdExited', { code: execution.exitCode ?? '?' })
    return (
        <>
            <ScreenHeader title={tr('agentPage.tabCommands')} note={tr('hosting.cmdNote')} />
            <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                    e.preventDefault()
                    void run()
                }}
            >
                <Input value={command} onChange={(e) => setCommand(e.target.value)} placeholder="ls -la /opt/data" aria-label={tr('hosting.cmdAria')} size="lg" className="min-w-0 flex-1 font-mono" spellCheck={false} disabled={running} />
                {running ? (
                    <Button type="button" variant="outline" onClick={() => void stop()}>
                        <Square className="size-3" /> {tr('hosting.stop')}
                    </Button>
                ) : (
                    <Button type="submit" disabled={!command.trim() || busy}>
                        {busy ? <Spinner size="sm" /> : <Play className="size-3" />} {tr('hosting.run')}
                    </Button>
                )}
            </form>
            {execution && (
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center gap-2">
                        <Tag tone={running ? 'accent' : execution.exitCode === 0 ? 'muted' : 'warn'}>{running ? tr('hosting.tagRunning') : execution.status === 'cancelled' ? tr('hosting.tagStopped') : tr('hosting.tagExit', { code: execution.exitCode ?? '?' })}</Tag>
                        <p role="status" className="text-xs text-muted-foreground">{outcome}</p>
                        {!running && (
                            <RowAction className="ml-auto" onClick={() => setExecution(null)}>
                                {tr('common.clear')}
                            </RowAction>
                        )}
                    </div>
                    {/* Exception (kit/card): the command's output, a code block. */}
                    {(execution.stdout || execution.stderr) && (
                        <pre aria-label={tr('hosting.cmdOutputAria')} className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-2.5 font-mono text-sm whitespace-pre-wrap">
                            {execution.stdout}
                            {execution.stderr && <span className="text-destructive">{execution.stderr}</span>}
                        </pre>
                    )}
                </div>
            )}
        </>
    )
}

function getLogLevels(): Array<{ label: string; level: string | undefined }> {
    return [
        { label: tr('files.filterAll'), level: undefined },
        { label: tr('hosting.logInfo'), level: 'info' },
        { label: tr('hosting.logWarnings'), level: 'warning' },
        { label: tr('hosting.logErrors'), level: 'error' },
    ]
}

/** The platform's logs for the VM, newest first, by level, older on request. */
export function LogsScreen({ orgId, agentId }: { orgId: string; agentId: string }) {
    const [logs, setLogs] = useState<spaces.HostingLogLine[] | null>(null)
    const [nextBefore, setNextBefore] = useState<string | undefined>(undefined)
    const [level, setLevel] = useState<string | undefined>(undefined)
    const [busy, setBusy] = useState(false)
    const load = useCallback(
        async (lvl: string | undefined, before?: string) => {
            setBusy(true)
            try {
                const page = await window.ipc.invoke('spaces:getHostingLogs', { orgId, agentId, limit: 100, ...(before ? { before } : {}), ...(lvl ? { level: lvl } : {}) })
                setLogs((have) => (before && have ? [...have, ...page.logs] : page.logs))
                setNextBefore(page.nextBefore)
            } catch (err) {
                fail(err, 'Could not read the logs')
            } finally {
                setBusy(false)
            }
        },
        [orgId, agentId],
    )
    useEffect(() => {
        void load(level)
    }, [load, level])
    return (
        <>
            <ScreenHeader
                title={tr('agentPage.tabLogs')}
                note={tr('hosting.logsNote')}
                action={
                    <Button size="sm" disabled={busy} onClick={() => void load(level)}>
                        <RefreshCw className={cn('size-3.5', busy && 'animate-spin')} /> {tr('slackSuggest.refresh')}
                    </Button>
                }
            />
            <div role="group" aria-label={tr('hosting.levelAria')} className="inline-flex self-start overflow-hidden rounded-md border border-border">
                {getLogLevels().map((l) => (
                    <Button
                        key={l.label}
                        variant="ghost"
                        size="sm"
                        aria-pressed={l.level === level}
                        disabled={busy}
                        onClick={() => setLevel(l.level)}
                    >
                        {l.label}
                    </Button>
                ))}
            </div>
            {logs === null ? (
                <LoadingState size="sm" />
            ) : logs.length === 0 ? (
                <EmptyState title={tr('hosting.noLogs')} />
            ) : (
                // Exception (kit/card): the machine's log lines, a code block.
                <ol aria-label={tr('agentPage.tabLogs')} className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 py-1.5 font-mono text-sm">
                    {logs.map((l) => {
                        const bad = /warn|error/i.test(l.level)
                        return (
                            <li key={l.id} className="grid grid-cols-[8.5ch_5ch_minmax(0,1fr)] gap-x-2.5 px-2.5 leading-relaxed">
                                <span className="text-muted-foreground tabular-nums">{l.timestamp.replace('T', ' ').slice(11, 19)}</span>
                                <span className={bad ? 'text-destructive' : 'text-muted-foreground'}>{l.level.toLowerCase().replace(/^warning$/, 'warn').slice(0, 5)}</span>
                                <span className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', bad && 'text-destructive')}>{l.message}</span>
                            </li>
                        )
                    })}
                </ol>
            )}
            {nextBefore && (
                <Button size="sm" variant="outline" className="self-start" disabled={busy} onClick={() => void load(level, nextBefore)}>
                    {tr('hosting.older')}
                </Button>
            )}
        </>
    )
}

/** The VM's files: a directory at a time; a text file opens to edit; new folder, rename, delete. */
export function FilesScreen({ orgId, agentId, home }: { orgId: string; agentId: string; home: string }) {
    const [path, setPath] = useState(home)
    const [entries, setEntries] = useState<spaces.HostingFileEntry[] | null>(null)
    const [open, setOpen] = useState<{ path: string; content: string; truncated: boolean } | null>(null)
    const [draft, setDraft] = useState('')
    const [busy, setBusy] = useState(false)
    const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null)
    const [folder, setFolder] = useState<string | null>(null)

    const list = useCallback(
        async (dir: string) => {
            setBusy(true)
            try {
                const page = await window.ipc.invoke('spaces:listHostingFiles', { orgId, agentId, path: dir })
                setPath(page.path)
                setEntries([...page.entries].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1)))
            } catch (err) {
                fail(err, 'Could not list the files')
            } finally {
                setBusy(false)
            }
        },
        [orgId, agentId],
    )
    useEffect(() => {
        void list(home)
    }, [list, home])

    const read = async (file: string) => {
        setBusy(true)
        try {
            const got = await window.ipc.invoke('spaces:readHostingFile', { orgId, agentId, path: file })
            setOpen(got)
            setDraft(got.content)
        } catch (err) {
            fail(err, 'Could not read the file')
        } finally {
            setBusy(false)
        }
    }
    const save = async () => {
        if (!open) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:writeHostingFile', { orgId, agentId, path: open.path, content: draft })
            setOpen({ ...open, content: draft, truncated: false })
            toast.success(tr('files.saved'))
            await list(path)
        } catch (err) {
            fail(err, 'Could not save the file')
        } finally {
            setBusy(false)
        }
    }
    const act = async (what: () => Promise<unknown>, fallback: string) => {
        setBusy(true)
        try {
            await what()
            await list(path)
        } catch (err) {
            fail(err, fallback)
        } finally {
            setBusy(false)
            setRenaming(null)
            setFolder(null)
        }
    }
    const dir = path.replace(/\/+$/, '')
    const parent = dir.split('/').slice(0, -1).join('/') || '/'
    return (
        <>
            <ScreenHeader
                title={tr('spaceHeader.tabFiles')}
                note={tr('hosting.filesNote')}
                action={
                    <Button size="sm" variant="outline" disabled={busy || folder !== null} onClick={() => setFolder('')}>
                        {tr('files.newFolder')}
                    </Button>
                }
            />
            <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                    e.preventDefault()
                    void list(path)
                }}
            >
                <Input value={path} onChange={(e) => setPath(e.target.value)} aria-label={tr('hosting.dirAria')} size="md" className="min-w-0 flex-1 font-mono" spellCheck={false} />
                <Button type="submit" size="sm" variant="outline" disabled={busy}>{tr('hosting.go')}</Button>
                {path !== '/' && (
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void list(parent)}>
                        {tr('hosting.up')}
                    </Button>
                )}
            </form>
            {folder !== null && (
                <FormCard title={tr('hosting.newFolderIn', { dir: dir || '/' })} onSubmit={() => folder.trim() && void act(() => window.ipc.invoke('spaces:makeHostingDir', { orgId, agentId, path: `${dir}/${folder.trim()}` }), tr('hosting.makeFolderFailed'))}>
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={tr('hosting.folderNamePlaceholder')} aria-label={tr('hosting.folderNameAria')} size="md" className="w-56 font-mono" autoFocus />
                        <Button type="submit" size="sm" disabled={!folder.trim() || busy}>{tr('hosting.createFolder')}</Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => setFolder(null)}>{tr('common.cancel')}</Button>
                    </div>
                </FormCard>
            )}
            {entries === null ? (
                <LoadingState size="sm" />
            ) : (
                <Rows label={tr('spaceHeader.tabFiles')} className="max-h-72 overflow-auto">
                    {entries.length === 0 && <Row className="text-muted-foreground">{tr('hosting.emptyDir')}</Row>}
                    {entries.map((e) => (
                        <Row key={e.path} className="font-mono">
                            <RowButton disabled={busy} onClick={() => (e.kind === 'dir' ? void list(e.path) : void read(e.path))} className="flex min-w-0 flex-1 items-center gap-2">
                                {e.kind === 'dir' ? <Folder className="size-3.5 shrink-0 text-muted-foreground" /> : <FileText className="size-3.5 shrink-0 text-muted-foreground" />}
                                <span className="truncate">{e.name}{e.kind === 'dir' ? '/' : ''}</span>
                                {e.size !== undefined && <span className="ml-auto shrink-0 text-muted-foreground">{e.size} B</span>}
                            </RowButton>
                            {renaming?.from === e.path ? (
                                <form
                                    className="flex items-center gap-1"
                                    onSubmit={(ev) => {
                                        ev.preventDefault()
                                        void act(() => window.ipc.invoke('spaces:moveHostingFile', { orgId, agentId, from: renaming.from, to: renaming.to }), tr('hosting.moveFailed'))
                                    }}
                                >
                                    <Input value={renaming.to} onChange={(ev) => setRenaming({ from: renaming.from, to: ev.target.value })} aria-label={tr('hosting.newPathAria')} size="sm" className="w-56 font-mono" autoFocus />
                                    <Button type="submit" size="xs" disabled={busy}>{tr('hosting.move')}</Button>
                                    <Button type="button" size="xs" variant="outline" onClick={() => setRenaming(null)}>{tr('common.cancel')}</Button>
                                </form>
                            ) : (
                                <>
                                    <RowAction disabled={busy} onClick={() => setRenaming({ from: e.path, to: e.path })}>{tr('common.rename')}</RowAction>
                                    <ConfirmButton look="text" label={tr('common.delete')} question={tr('hosting.deleteFileQ', { path: e.path })} description={tr('hosting.deleteFileDesc')} disabled={busy} onConfirm={() => void act(async () => {
                                        await window.ipc.invoke('spaces:deleteHostingFile', { orgId, agentId, path: e.path })
                                        if (open?.path === e.path) setOpen(null)
                                        toast.success(tr('hosting.itemDeleted', { name: e.name }))
                                    }, tr('hosting.deleteFileFailed'))} />
                                </>
                            )}
                        </Row>
                    ))}
                </Rows>
            )}
            {open && (
                <div className="overflow-hidden rounded-lg border border-border">
                    <div className="flex items-center gap-2 border-b border-border bg-muted/40 py-1.5 pr-1.5 pl-3">
                        <span className="min-w-0 truncate font-mono text-sm font-medium text-foreground">{open.path}</span>
                        {open.truncated && <Tag tone="warn">{tr('hosting.cutAt1Mb')}</Tag>}
                        {draft !== open.content && <Tag tone="accent">{tr('hosting.edited')}</Tag>}
                        <div className="ml-auto flex gap-1">
                            <Button size="xs" disabled={busy || open.truncated || draft === open.content} onClick={() => void save()}>{tr('common.save')}</Button>
                            <Button size="xs" variant="ghost" onClick={() => setOpen(null)}>{tr('common.close')}</Button>
                        </div>
                    </div>
                    <Textarea variant="inline" size="sm" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={tr('hosting.fileContentAria')} className="min-h-40 font-mono" spellCheck={false} />
                </div>
            )}
        </>
    )
}

/** Skills on a Hermes VM, and the platform catalog's matches to install; each installed one has its Remove. */
export function SkillsScreen({ orgId, agentId, state }: { orgId: string; agentId: string; state: HostingState }) {
    const { skills, setSkills, loadSkills } = state
    const [q, setQ] = useState('')
    const [found, setFound] = useState<spaces.HostingSkill[] | null>(null)
    const [busy, setBusy] = useState(false)
    useEffect(() => {
        if (skills === null) void loadSkills()
    }, [skills, loadSkills])
    const search = async () => {
        if (!q.trim()) return
        setBusy(true)
        try {
            setFound((await window.ipc.invoke('spaces:listHostingSkills', { orgId, agentId, q: q.trim() })).skills)
        } catch (err) {
            fail(err, tr('hosting.searchCatalogFailed'))
        } finally {
            setBusy(false)
        }
    }
    const install = async (name: string) => {
        setBusy(true)
        try {
            setSkills((await window.ipc.invoke('spaces:installHostingSkill', { orgId, agentId, name })).skills)
            setFound((f) => f?.map((s) => (s.name === name ? { ...s, installed: true } : s)) ?? f)
            toast.success(tr('hosting.skillInstalled', { name }))
        } catch (err) {
            fail(err, tr('hosting.installSkillFailed'))
        } finally {
            setBusy(false)
        }
    }
    const remove = async (name: string) => {
        setBusy(true)
        try {
            setSkills((await window.ipc.invoke('spaces:removeHostingSkill', { orgId, agentId, name })).skills)
            setFound((f) => f?.map((s) => (s.name === name ? { ...s, installed: false } : s)) ?? f)
            toast.success(tr('hosting.skillRemoved', { name }))
        } catch (err) {
            fail(err, tr('hosting.removeSkillFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <>
            <ScreenHeader title={tr('agentPage.tabSkills')} note={tr('hosting.skillsNote')} />
            <div className="flex flex-col gap-2">
                <Subhead>{tr('hosting.installedSubhead')}</Subhead>
                {skills === null ? (
                    <LoadingState size="sm" />
                ) : skills.length === 0 ? (
                    <EmptyState title={tr('hosting.noSkills')} />
                ) : (
                    <Rows label={tr('hosting.installedSkillsAria')}>
                        {skills.map((s) => (
                            <Row key={s.name}>
                                <span className="shrink-0 font-medium text-foreground">{s.name}</span>
                                {s.version && <Tag>{s.version}</Tag>}
                                <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.description}</span>
                                <ConfirmButton look="text" label={tr('common.remove')} question={tr('hosting.removeSkillQ', { name: s.name })} description={tr('hosting.removeSkillDesc')} disabled={busy} onConfirm={() => void remove(s.name)} />
                            </Row>
                        ))}
                    </Rows>
                )}
            </div>
            <FormCard title={tr('hosting.addFromCatalog')} onSubmit={() => void search()}>
                <div className="flex items-center gap-1.5">
                    <SearchField value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr('hosting.searchCatalogPlaceholder')} aria-label={tr('hosting.skillSearchAria')} className="flex-1" />
                    <Button type="submit" size="sm" variant="outline" disabled={!q.trim() || busy}>{tr('common.search')}</Button>
                </div>
                {found && (
                    <Rows label={tr('hosting.catalogSkillsAria')}>
                        {found.length === 0 && <Row className="text-muted-foreground">{tr('hosting.nothingMatched')}</Row>}
                        {found.map((s) => (
                            <Row key={s.name}>
                                <span className="shrink-0 font-medium text-foreground">{s.name}</span>
                                <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.description}</span>
                                {s.installed ? <Tag>{tr('hosting.tagInstalled')}</Tag> : <Button size="xs" disabled={busy} onClick={() => void install(s.name)}>{tr('hosting.install')}</Button>}
                            </Row>
                        ))}
                    </Rows>
                )}
            </FormCard>
        </>
    )
}

/** Triggers the platform fires on a Hermes agent: a cron schedule and the prompt it sends; each row turns off or deletes. */
export function TriggersScreen({ orgId, agentId, state }: { orgId: string; agentId: string; state: HostingState }) {
    const { triggers, setTriggers, loadTriggers } = state
    const [schedule, setSchedule] = useState('')
    const [prompt, setPrompt] = useState('')
    const [busy, setBusy] = useState(false)
    useEffect(() => {
        if (triggers === null) void loadTriggers()
    }, [triggers, loadTriggers])
    const add = async () => {
        if (!schedule.trim() || !prompt.trim() || busy) return
        setBusy(true)
        try {
            setTriggers((await window.ipc.invoke('spaces:createHostingTrigger', { orgId, agentId, type: 'cron', config: { schedule: schedule.trim(), prompt: prompt.trim() } })).triggers)
            setSchedule('')
            setPrompt('')
        } catch (err) {
            fail(err, tr('hosting.addAutoFailed'))
        } finally {
            setBusy(false)
        }
    }
    const toggle = async (t: spaces.HostingTrigger) => {
        setBusy(true)
        try {
            setTriggers((await window.ipc.invoke('spaces:updateHostingTrigger', { orgId, agentId, triggerId: t.id, enabled: !t.enabled })).triggers)
        } catch (err) {
            fail(err, tr('hosting.changeAutoFailed'))
        } finally {
            setBusy(false)
        }
    }
    const remove = async (t: spaces.HostingTrigger) => {
        setBusy(true)
        try {
            setTriggers((await window.ipc.invoke('spaces:deleteHostingTrigger', { orgId, agentId, triggerId: t.id })).triggers)
            toast.success(tr('hosting.autoDeleted'))
        } catch (err) {
            fail(err, tr('hosting.deleteAutoFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <>
            <ScreenHeader title={tr('agentPage.tabAutomations')} note={tr('hosting.automationsNote')} />
            <FormCard title={tr('hosting.newAutomation')} onSubmit={() => void add()}>
                <div className="flex flex-wrap items-center gap-1.5">
                    <Input value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="0 9 * * 1-5" aria-label={tr('hosting.scheduleAria')} size="md" className="w-36 font-mono" />
                    <Input value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={tr('hosting.promptPlaceholder')} aria-label={tr('hosting.promptAria')} size="md" className="min-w-0 flex-1 basis-48" />
                    <Button type="submit" size="sm" disabled={!schedule.trim() || !prompt.trim() || busy}>{tr('hosting.addAutomation')}</Button>
                </div>
            </FormCard>
            {triggers === null ? (
                <LoadingState size="sm" />
            ) : triggers.length === 0 ? (
                <EmptyState title={tr('hosting.noAutomations')} />
            ) : (
                <Rows label={tr('agentPage.tabAutomations')}>
                    {triggers.map((t) => (
                        <Row key={t.id}>
                            <span className="shrink-0 font-mono font-medium text-foreground">{triggerText(t.config.schedule) || t.type}</span>
                            <span className="min-w-0 flex-1 truncate text-muted-foreground">{triggerText(t.config.prompt)}</span>
                            <RowAction disabled={busy} pressed={t.enabled} onClick={() => void toggle(t)}>
                                {t.enabled ? tr('hosting.on') : tr('hosting.off')}
                            </RowAction>
                            <ConfirmButton look="text" label={tr('common.delete')} question={tr('hosting.deleteAutoQ')} description={tr('hosting.deleteAutoDesc')} disabled={busy} onConfirm={() => void remove(t)} />
                        </Row>
                    ))}
                </Rows>
            )}
        </>
    )
}

function triggerText(v: unknown): string {
    return typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v)
}

