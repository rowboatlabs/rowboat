import { ArrowRight, Check, CircleCheck, FileArchive, Hash, Loader2, LockKeyhole, Search, TriangleAlert } from 'lucide-react'
import { SlackImportGuide } from './slack-import-guide'
import { SlackIcon } from '@/components/onboarding/provider-icons'
import { useEffect, useRef, useState } from 'react'
import { spaces } from '@x/shared'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Input } from '@/components/ui/input'
import { refreshSpacesOrgs, useSpacesOrgs } from '@/hooks/use-spaces'

function readBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(new Error('Could not read this file. Please choose it again.'))
        reader.readAsDataURL(file)
    })
}
const historyDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

function historyRange(first?: string, last?: string) {
    if (!first || !last) return '—'
    const start = new Date(Number(first) * 1000)
    const end = new Date(Number(last) * 1000)
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start) return '—'
    return historyDate.formatRange(start, end)
}

const channelColumns = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[minmax(0,1fr)_7rem_10.5rem]'

function ChannelRow({ channel, selected, notice, onToggle }: {
    channel: spaces.SlackImportPreview['channels'][number]
    selected: boolean
    notice?: string
    onToggle: (id: string) => void
}) {
    const Icon = channel.private ? LockKeyhole : Hash
    const dates = historyRange(channel.firstTimestamp, channel.lastTimestamp)
    return <label className={`${channelColumns} group relative cursor-pointer px-3 py-2 transition-colors has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-ring sm:px-4 ${selected ? 'bg-[color-mix(in_srgb,var(--rowboat-link)_9%,transparent)]' : 'hover:bg-muted/40'}`}>
        <span className="flex min-w-0 items-center gap-2.5">
            <input type="checkbox" className="peer sr-only" aria-label={`Select ${channel.name}`} checked={selected} onChange={() => onToggle(channel.id)} />
            <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-[5px] border border-muted-foreground/60 bg-background text-white peer-checked:border-[var(--rowboat-link)] peer-checked:bg-[var(--rowboat-link)]">
                {selected && <Check className="size-3" strokeWidth={3} />}
            </span>
            <span aria-hidden className="hidden size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground sm:grid"><Icon className="size-4" /></span>
            <span className="min-w-0">
                <span className="block text-sm font-semibold leading-5 [overflow-wrap:anywhere]">{channel.name}</span>
                <span className="block text-xs leading-5 text-muted-foreground">{channel.private ? 'Private' : 'Public'}{channel.archived ? ' · Archived' : ''}</span>
                <span className="block text-xs text-muted-foreground sm:hidden">{dates}{dates !== '—' && ' UTC'}</span>
                {notice && <span className="mt-0.5 block text-xs text-foreground">{notice}</span>}
            </span>
        </span>
        <span className="text-right text-xs tabular-nums sm:text-left">
            <span className="block font-medium">{countLabel(channel.messages, 'message')}</span>
            <span className="mt-0.5 block text-muted-foreground">{countLabel(channel.replies, 'reply', 'replies')}</span>
        </span>
        <span className="hidden text-xs tabular-nums text-muted-foreground sm:block">{dates}</span>
    </label>
}

function ImportNotes({ warnings }: { warnings: spaces.SlackImportPreview['warnings'] }) {
    const notes = spaces.slackImportNotes(warnings)
    if (!notes.length) return null
    return <details className="px-1 text-xs text-muted-foreground">
        <summary className="cursor-pointer">A few things won’t come across, which is normal for Slack exports. Nothing to fix.</summary>
        <ul className="mt-1.5 space-y-0.5 pl-4">{notes.map(n => <li key={n.label}>{n.count.toLocaleString()} {n.label}</li>)}</ul>
    </details>
}

// 2026-12-06: the progress card leads with what is happening now, keeps the channel list
// in view while it runs, and folds it away once the job is done.
function ImportJob({ job, retry, onOpenSpace }: {
    job: spaces.SlackImportJob
    retry: (id: string) => void
    onOpenSpace?: (id: string) => void
}) {
    const { status, count, detail, percent } = spaces.slackImportProgress(job)
    const active = job.status === 'queued' || job.status === 'running'
    const imported = job.channels.filter(c => c.status === 'imported').length
    const title = spaces.slackImportJobTitle(job)
    const Icon = active ? Loader2 : job.status === 'failed' ? TriangleAlert : CircleCheck
    return <article className="min-w-0 overflow-hidden rounded-xl border border-border bg-background text-sm">
        <div className="space-y-3 p-4">
            <div className="flex items-start gap-3">
                <span className={`grid size-9 shrink-0 place-items-center rounded-full ${job.status === 'failed' ? 'bg-destructive/10 text-destructive' : active ? 'bg-muted' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'}`}>
                    <Icon aria-hidden className={`size-4 ${active ? 'motion-safe:animate-spin' : ''}`} />
                </span>
                <div className="min-w-0 flex-1">
                    <h3 className="font-medium">{status} <span className="font-normal text-muted-foreground">· {title.channels}</span></h3>
                    <p className="break-all text-xs text-muted-foreground">{[job.workspace, title.started, !active && imported > 0 ? `${imported.toLocaleString()} of ${countLabel(job.channels.length, 'channel')} imported` : ''].filter(Boolean).join(' · ')}</p>
                </div>
                {active && <span className="text-sm font-medium tabular-nums">{percent}%</span>}
            </div>
            <Progress value={percent} aria-label={`Import progress for ${job.workspace}`} aria-valuetext={[count, detail].filter(Boolean).join('. ')} className={active ? 'h-2' : 'sr-only'} />
            <p role="status" className="text-xs tabular-nums text-muted-foreground">{detail ? <>Now importing <span className="font-medium text-foreground">{detail}</span></> : count}</p>
            {job.error && <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-destructive">{job.error}</p>}
            {job.status === 'failed' && <Button variant="outline" size="sm" onClick={() => retry(job.id)}>Retry remaining channels</Button>}
        </div>
        <details open={active} className="group border-t border-border">
            <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground">Channels</summary>
            <ul className="max-h-64 divide-y divide-border overflow-y-auto border-t border-border">{job.channels.map(c => {
                const state = spaces.slackImportChannelState(job, c)
                return <li key={c.id} className="flex items-center gap-3 px-4 py-2">
                    <Hash aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{c.name}</span>
                    <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${{ done: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400', active: 'bg-muted text-foreground', error: 'bg-destructive/10 text-destructive', muted: 'text-muted-foreground' }[state.tone]}`}>
                        {state.tone === 'active' && <Loader2 aria-hidden className="size-3 motion-safe:animate-spin" />}{state.tone === 'done' && <Check aria-hidden className="size-3" />}{state.label}
                    </span>
                    {c.status !== 'pending' && onOpenSpace && <Button variant="link" size="sm" className="h-auto px-0" aria-label={`Open space for #${c.name}`} onClick={() => onOpenSpace(c.spaceId)}>Open</Button>}
                </li>
            })}</ul>
        </details>
        {job.warnings?.length > 0 && <div className="border-t border-border px-3 py-2.5"><ImportNotes warnings={job.warnings} /></div>}
    </article>
}

function countLabel(count: number, singular: string, plural = singular + 's') {
    return `${count.toLocaleString()} ${count === 1 ? singular : plural}`
}

export function SlackImportDialog({ orgId, open, onOpenChange, onOpenSpace, selectAll }: {
    orgId: string
    open: boolean
    selectAll?: boolean
    onOpenChange: (open: boolean) => void
    onOpenSpace: (orgId: string, spaceId: string) => void
}) {
    return <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="flex max-h-[calc(100dvh-1rem)] flex-col gap-2 overflow-hidden p-3 sm:max-w-4xl sm:p-5">
            <DialogHeader><DialogTitle className="flex items-center gap-3"><span className="rounded-xl border border-border bg-background p-2 shadow-sm"><SlackIcon className="size-5" /></span>Import from Slack</DialogTitle><DialogDescription className="sr-only">Choose a Slack export and the channels to import.</DialogDescription></DialogHeader>
            <SlackImportPreviewPanel orgId={orgId} selectAll={selectAll} onFinish={() => onOpenChange(false)} onOpenSpace={spaceId => { onOpenChange(false); onOpenSpace(orgId, spaceId) }} />
        </DialogContent>
    </Dialog>
}

// 2026-11-16: preview first, then explicit durable import; shared by creation and settings.
// 2026-12-06: `selectAll` starts with every channel selected: importing a whole
// workspace from the org menu, rather than picking channels for a new space.
// `onFinish` closes the dialog around the panel; without one, Finish import returns to Upload.
export function SlackImportPreviewPanel({ orgId, onOpenSpace, onFinish, selectAll = false }: { orgId: string; onOpenSpace?: (spaceId: string) => void; onFinish?: () => void; selectAll?: boolean }) {
    const [step, setStep] = useState(0)
    const [people, setPeople] = useState<spaces.SlackPeoplePreview['people']>([])
    const [links, setLinks] = useState<Record<string, string>>({})
    const [roster, setRoster] = useState<spaces.Member[]>([])
    const [linkProfiles, setLinkProfiles] = useState(false)
    const { orgs } = useSpacesOrgs()
    const org = orgs.find(server => server.id === orgId)
    const existingNames = new Set(org?.spaces.map(space => space.name.toLowerCase()))
    const [personPage, setPersonPage] = useState(0)
    const reviewPeople = async () => {
        setBusy(true); setError('')
        try {
            const [result, orgRoster] = await Promise.all([
                window.ipc.invoke('spaces:previewSlackPeople', { orgId, bytes, workspace, channelIds: [...selected] }),
                window.ipc.invoke('spaces:listOrgMembers', { orgId }),
            ])
            setRoster(orgRoster.members.filter(m => m.kind === 'human' && !m.deactivatedAt && !m.removedAt))
            setLinks({})
            setPeople(result.people)
            setPersonPage(0); setStep(2)
        } catch (e) { setError(e instanceof Error ? e.message : 'Could not load people.') }
        finally { setBusy(false) }
    }
    const [bytes, setBytes] = useState('')
    const [workspace, setWorkspace] = useState('')
    const [append, setAppend] = useState(false)
    const [jobs, setJobs] = useState<spaces.SlackImportJob[]>([])
    // 2026-12-06: after Start import, Progress shows that job; earlier ones fold away. Recent imports shows them all.
    const [focusJob, setFocusJob] = useState<string | null>(null)
    const [starting, setStarting] = useState(false)
    useEffect(() => {
        let disposed = false
        let timer: ReturnType<typeof setTimeout>
        let lastProgress = ''
        const poll = async () => {
            try {
                const result = await window.ipc.invoke('spaces:listSlackImports', { orgId })
                if (!disposed) {
                    setJobs(result.jobs)
                    const progress = result.jobs.map(j => `${j.id}:${j.status}:${j.channels.map(c => c.status).join('/')}`).join(',')
                    if (progress !== lastProgress && result.jobs.some(j => j.channels.some(c => c.status === 'imported'))) void refreshSpacesOrgs()
                    lastProgress = progress
                }
            } catch (err) { if (!disposed) setError(err instanceof Error ? err.message : 'Could not load import jobs.') }
            finally { if (!disposed) timer = setTimeout(poll, 2000) }
        }
        void poll()
        return () => { disposed = true; clearTimeout(timer) }
    }, [orgId])
    const start = async () => {
        setStarting(true); setError('')
        try {
            const job = await window.ipc.invoke('spaces:startSlackImport', { orgId, bytes, workspace: workspace.trim().toLowerCase(), channelIds: [...selected], links: linkProfiles ? Object.entries(links).filter(([,id]) => id).map(([userId, memberId]) => ({ userId, memberId })) : [], existingChannels: append ? 'append' : 'skip' })
            setJobs(current => [job, ...current.filter(j => j.id !== job.id)])
            setFocusJob(job.id); setStep(3); setPeople([]); setBytes(''); setPreview(null); setSelected(new Set())
        } catch (err) { setError(err instanceof Error ? err.message : 'Could not start import.') }
        finally { setStarting(false) }
    }
    const retry = async (jobId: string) => {
        try { const job = await window.ipc.invoke('spaces:retrySlackImport', { orgId, jobId }); setJobs(current => [job, ...current.filter(j => j.id !== job.id)]) }
        catch (err) { setError(err instanceof Error ? err.message : 'Could not retry import.') }
    }
    const [preview, setPreview] = useState<spaces.SlackImportPreview | null>(null)
    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [filename, setFilename] = useState('')
    const [query, setQuery] = useState('')
    const [page, setPage] = useState(0)
    const fileInput = useRef<HTMLInputElement>(null)
    const [dragging, setDragging] = useState(false)
    const generation = useRef(0)
    useEffect(() => () => { generation.current++ }, [orgId])
    const upload = async (file: File) => {
        setLinkProfiles(false); setPeople([])
        const request = ++generation.current
        setBytes(''); setPreview(null); setSelected(new Set()); setError(''); setPage(0); setQuery(''); setFilename(file.name)
        if (!file.name.toLowerCase().endsWith('.zip')) {
            setError('Choose the original Slack export ZIP.'); return
        }
        if (!file.size || file.size > spaces.MAX_SLACK_ZIP_BYTES) {
            setError('Choose a non-empty Slack export ZIP up to 100 MiB.'); return
        }
        setBusy(true)
        try {
            const bytes = await readBase64(file)
            if (request !== generation.current) return
            const result = await window.ipc.invoke('spaces:previewSlackImport', { orgId, bytes })
            if (request !== generation.current) return
            setPreview(result); setBytes(bytes)
            if (selectAll) setSelected(new Set(result.channels.map(c => c.id)))
        } catch (err) {
            if (request === generation.current) setError(err instanceof Error ? err.message : 'Could not preview this export.')
        } finally {
            if (request === generation.current) setBusy(false)
        }
    }
    const channels = preview?.channels.filter(c => c.name.toLowerCase().includes(query.toLowerCase())) ?? []
    const previousChannels = new Set(jobs.filter(job => job.workspace === workspace.trim().toLowerCase())
        .flatMap(job => job.channels.filter(channel => channel.status !== 'pending').map(channel => channel.id)))
    const steps = ['Upload', 'Channels', 'People', 'Progress']
    const canReview = selected.size > 0 && selected.size <= 100 && /^[a-z0-9][a-z0-9.-]{0,127}$/i.test(workspace.trim())
    const chosen = preview?.channels.filter(c => selected.has(c.id)) ?? []
    const allShown = channels.length > 0 && channels.every(c => selected.has(c.id))
    const toggleShown = () => setSelected(current => {
        const next = new Set(current)
        for (const c of channels) if (allShown) next.delete(c.id); else next.add(c.id)
        return next
    })
    const toggle = (id: string) => setSelected(current => {
        const next = new Set(current)
        if (next.has(id)) next.delete(id); else next.add(id)
        return next
    })
    return <section className="flex max-h-[calc(100dvh-5.5rem)] min-h-0 min-w-0 flex-col gap-3">
        <ol aria-label="Import steps" className="flex shrink-0 border-b border-border">
            {steps.map((title, index) => <li key={title} aria-current={step === index ? 'step' : undefined}
                className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 border-b-2 px-1 py-2 text-xs font-medium sm:text-sm ${index === step ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}>
                <span aria-hidden className={`grid size-5 shrink-0 place-items-center rounded-full text-[11px] tabular-nums ${index === step ? 'bg-primary text-primary-foreground' : 'bg-muted'}`}>
                    {index < step ? <Check className="size-3" /> : index + 1}
                </span>{title}
            </li>)}
        </ol>
        {error && <p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
        {step === 0 && <>
        <div className="min-h-0 space-y-3 overflow-y-auto p-0.5">
            <SlackImportGuide />
            <div role="group" aria-label="ZIP drop area"
                className={`flex min-h-36 flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition-colors ${dragging ? 'border-primary bg-accent' : 'border-border bg-muted/20'}`}
                onDragOver={event => {
                    event.preventDefault()
                    event.dataTransfer.dropEffect = busy ? 'none' : 'copy'
                    setDragging(!busy && event.dataTransfer.types.includes('Files'))
                }}
                onDragLeave={event => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
                }}
                onDrop={event => {
                    event.preventDefault()
                    event.stopPropagation()
                    setDragging(false)
                    if (busy) return
                    const files = event.dataTransfer.files
                    if (files.length !== 1) { setError('Drop one Slack export ZIP at a time.'); return }
                    void upload(files[0]!)
                }}>
                <span className={`grid size-12 place-items-center rounded-xl border border-border bg-background shadow-sm motion-safe:transition-transform ${dragging ? '-translate-y-1' : ''}`}>
                    {preview ? <Check className="size-6" aria-hidden /> : <FileArchive className="size-6" aria-hidden />}
                </span>
                <div><p className="break-all text-base font-semibold">{preview ? filename : 'Drop your Slack export ZIP here'}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{preview ? `${countLabel(preview.channels.length, 'channel')} · ${countLabel(preview.records.accepted, 'record')} ready` : 'Original Slack export · ZIP up to 100 MiB'}</p></div>
                <input ref={fileInput} type="file" hidden aria-label="Slack export ZIP" accept=".zip,application/zip" disabled={busy}
                    onChange={event => {
                        const file = event.currentTarget.files?.[0]
                        event.currentTarget.value = ''
                        if (file) void upload(file)
                    }} />
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>{preview ? 'Replace ZIP' : 'Browse files'}</Button>
                {busy && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" aria-hidden />Checking {filename}…</p>}
            </div>
            {preview && <ImportNotes warnings={preview.warnings} />}
        </div>
        <div className="flex shrink-0 items-center justify-between empty:hidden">
            {jobs.length > 0 && <Button variant="ghost" onClick={() => { setFocusJob(null); setStep(3) }}>Recent imports</Button>}
            {preview && <Button className="ml-auto" disabled={busy} onClick={() => setStep(1)}>Choose channels</Button>}
        </div></>}
        {step === 1 && preview && <fieldset disabled={busy || starting} className="contents">
            <legend className="sr-only">Choose channels</legend>
            <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto px-0.5">
                {preview.channels.length > 0 && <div className="flex shrink-0 items-start gap-3 rounded-lg bg-muted/40 p-3 text-sm">
                    <SlackIcon className="mt-0.5 size-5 shrink-0" />
                    <div><p className="font-medium">{spaces.slackImportChannelsIntro(preview.channels.length).title}</p><p className="mt-0.5 text-muted-foreground">{spaces.slackImportChannelsIntro(preview.channels.length).detail}</p></div>
                </div>}
                <label className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium">Slack workspace domain<Input className="w-full flex-1 basis-40 sm:max-w-72" value={workspace} onChange={e => setWorkspace(e.target.value)} placeholder="team.slack.com" /></label>
                {preview.channels.length === 0 ? <p>No supported channels were found in this export.</p> : <>
                    <div className="flex min-h-36 flex-col overflow-hidden rounded-xl border border-border bg-background [&>*:not([data-channel-list])]:shrink-0">
                        <div className="flex items-center gap-1 border-b border-border px-2 py-2 sm:px-3">
                            <label className="relative mr-auto min-w-0 flex-1">
                                <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                                <Input aria-label="Search Slack channels" placeholder="Find channels…" className="bg-transparent pl-8" value={query} onChange={e => { setQuery(e.target.value); setPage(0) }} />
                            </label>
                            <Button variant="ghost" size="sm" disabled={!channels.length} onClick={toggleShown}>{allShown ? (query ? 'Deselect matches' : 'Deselect all') : (query ? 'Select matches' : 'Select all')}</Button>
                        </div>
                        <div data-channel-list className="min-h-0 max-h-80 overflow-y-auto overscroll-contain">
                            <div className={`${channelColumns} sticky top-0 z-10 border-b border-border bg-[var(--rowboat-panel-soft)] px-3 py-2 text-xs font-medium text-muted-foreground sm:px-4`}>
                                <span>Channels <span className="ml-1 tabular-nums">({channels.length})</span></span>
                                <span>Activity</span><span className="hidden sm:block">History (UTC)</span>
                            </div>
                            <div className="divide-y divide-border/60">
                                {channels.slice(page * 50, (page + 1) * 50).map(channel => {
                                    let notice: string | undefined
                                    if (previousChannels.has(channel.id)) notice = append ? 'Append new messages' : 'Previously imported · will skip'
                                    else if (existingNames.has(channel.name.toLowerCase())) notice = 'Name already in use · imports never merge by name'
                                    return <ChannelRow key={channel.id} channel={channel} selected={selected.has(channel.id)} notice={notice} onToggle={toggle} />
                                })}
                                {channels.length === 0 && <p className="px-4 py-8 text-center text-sm text-muted-foreground">No matching channels.</p>}
                            </div>
                        </div>
                        {channels.length > 50 && <div className="flex items-center justify-between border-t border-border px-3 py-2"><Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-xs">Page {page + 1} of {Math.ceil(channels.length / 50)}</span><Button variant="outline" size="sm" disabled={(page + 1) * 50 >= channels.length} onClick={() => setPage(page + 1)}>Next</Button></div>}
                        <p className="border-t border-border bg-muted/30 px-4 py-2.5 text-xs tabular-nums text-muted-foreground" aria-live="polite">
                            <strong className="font-semibold text-foreground">{countLabel(chosen.length, 'channel')} selected</strong>
                            {' · '}{countLabel(chosen.reduce((n, c) => n + c.messages, 0), 'message')} · {countLabel(chosen.reduce((n, c) => n + c.replies, 0), 'reply', 'replies')}
                        </p>
                    </div>
                </>}
                {chosen.length > 0 && <div className="shrink-0 space-y-1 text-muted-foreground">
                    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={append} onChange={e => setAppend(e.target.checked)} />Append new messages to channels I previously imported</label>
                    {chosen.length > 100 && <p role="alert" className="text-sm text-destructive">Select 100 channels or fewer to start this import.</p>}
                    {append && <p className="text-xs text-muted-foreground">An organization admin can append new messages to a space they previously imported.</p>}
                </div>}
            </div>
            <div className="flex shrink-0 items-center justify-between border-t border-border pt-2"><Button variant="ghost" onClick={() => setStep(0)}>Back</Button>
                <Button disabled={!canReview} onClick={() => void reviewPeople()}>
                    {busy ? 'Finding people…' : 'Next: People'}<ArrowRight aria-hidden />
                </Button>
            </div>
        </fieldset>}
        {step === 2 && <>
            <div className="flex min-h-0 flex-col gap-2.5 overflow-y-auto">
                <header className="shrink-0"><h3 className="text-xl font-semibold tracking-tight">People</h3>
                    <p className="mt-1 text-sm text-muted-foreground">Choose how the Slack authors in these channels appear in Rowboat.</p></header>
                <fieldset className="shrink-0">
                    <legend className="mb-1 text-sm font-semibold">Profiles for this import</legend>
                    <div className="flex flex-wrap gap-x-5 gap-y-1">
                        {[{ title: 'Keep Slack profiles', link: false }, { title: 'Link Rowboat profiles', link: true }].map(({ title, link }) =>
                            <label key={title} className="flex cursor-pointer items-center gap-2 py-1 text-sm">
                                <input type="radio" name="slack-profile-mode" checked={linkProfiles === link} onChange={() => setLinkProfiles(link)} />
                                {title}
                            </label>)}
                    </div>
                    <p className="text-xs text-muted-foreground">{linkProfiles
                        ? 'Choose the links to approve when you start the import. Linked members join only channels whose exported roster includes them. Later email matches appear in Space settings → Imports.'
                        : 'Messages keep their original Slack authors. You can link people later from a message or from Space settings → Imports.'}</p>
                </fieldset>
                {linkProfiles && people.length === 0 && <p className="text-sm text-muted-foreground">No Slack people to link in these channels.</p>}
                {linkProfiles && people.length > 0 && <div className="flex min-h-24 flex-col overflow-hidden rounded-xl border border-border">
                    <div aria-hidden className="flex justify-between border-b border-border bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground"><span>Slack author</span><span>After import</span></div>
                    <ul aria-label="Profile matches" className="min-h-0 max-h-80 divide-y divide-border overflow-y-auto overscroll-contain">
                    {people.slice(personPage * 50, (personPage + 1) * 50).map(person => {
                        const match = person.candidates[0]
                        return <li key={person.id} className="flex items-center gap-3 px-4 py-3">
                            <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-sm font-medium">{person.name.trim().slice(0, 1).toUpperCase()}</span>
                            <div className="min-w-0 flex-1"><strong className="block break-words text-sm font-medium">{person.name}</strong>
                                <span className="block text-xs text-muted-foreground">{person.id} · {spaces.slackAccountStatus(person.deactivated)}</span>
                                {person.email && <span className="block break-all text-xs text-muted-foreground">{person.email}</span>}</div>
                            <div className="min-w-0 max-w-[48%] text-sm">
                                {match && <p className="mb-1 break-words">Email match · {match.name}</p>}
                                <select aria-label={`Rowboat profile for ${person.name}`} className="w-full rounded-md border bg-background p-2"
                                    value={links[person.id] ?? ''} onChange={e => setLinks({ ...links, [person.id]: e.target.value })}>
                                    <option value="">Keep Slack profile</option>
                                    {roster.map(m => <option key={m.id} value={m.id}>{m.displayName} · {m.id}</option>)}
                                </select>
                            </div>
                        </li>
                    })}
                    </ul>
                </div>}
                {linkProfiles && people.length > 50 && <div className="flex justify-between"><Button variant="ghost" size="sm" disabled={!personPage} onClick={() => setPersonPage(personPage - 1)}>Previous people</Button><Button variant="ghost" size="sm" disabled={(personPage + 1) * 50 >= people.length} onClick={() => setPersonPage(personPage + 1)}>Next people</Button></div>}
            </div>
            <div className="flex shrink-0 justify-between border-t border-border pt-2"><Button variant="ghost" disabled={starting} onClick={() => setStep(1)}>Back</Button><Button disabled={starting} onClick={() => void start()}>{starting ? 'Starting…' : 'Start import'}<ArrowRight aria-hidden /></Button></div>
        </>}
        {step === 3 && <>
            <div className="min-h-0 space-y-2 overflow-y-auto">{(() => {
                const current = focusJob ? jobs.find(job => job.id === focusJob) : undefined
                if (!current) return jobs.map(job => <ImportJob key={job.id} job={job} retry={retry} onOpenSpace={onOpenSpace} />)
                const earlier = jobs.filter(job => job.id !== current.id)
                return <>
                    <ImportJob job={current} retry={retry} onOpenSpace={onOpenSpace} />
                    {earlier.length > 0 && <details className="rounded-xl border border-border px-4 py-2.5 text-sm">
                        <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">Earlier imports ({earlier.length})</summary>
                        <div className="mt-2.5 space-y-2">{earlier.map(job => <ImportJob key={job.id} job={job} retry={retry} onOpenSpace={onOpenSpace} />)}</div>
                    </details>}
                </>
            })()}</div>
            <div className="flex shrink-0 items-center justify-between border-t border-border pt-2">
                <Button variant="ghost" onClick={() => setStep(0)}>Import another export</Button>
                <Button onClick={() => { setStep(0); setFocusJob(null); onFinish?.() }}>Finish import<Check aria-hidden /></Button>
            </div>
        </>}
    </section>
}
