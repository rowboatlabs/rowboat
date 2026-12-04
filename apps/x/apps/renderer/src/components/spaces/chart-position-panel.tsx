import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ExternalLink, FileText, Hash, Loader2, Lock, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { ChartTag } from '@/components/spaces/chart-canvas'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { otherPositionsOf } from '@/lib/spaces-chart'
import { roleLabel, roleOrdinals } from '@/lib/spaces-chart-draft'
import { memberLabel } from '@/lib/spaces-direct'
import { TASK_STATUS_LABEL, loadSpaceTasks, taskStamp, useSpaceTasks } from '@/lib/spaces-tasks'
import { cn } from '@/lib/utils'

// One position, opened from its box (2026-12-01, "pods, org charts and
// tasks"; a tree of positions with named teams since 2026-12-02): the job,
// apart from whoever does it. Who holds it, whom it reports to and who
// reports to it, what else its holder holds, its team and channel, the
// manual that says what the job owns, and the work that follows it. Nothing
// is changed from here; the chart is changed on its boxes.
//
// Whom it reports to is stored, and read with the protocol's `reportsTo`.
// Its channel is its team's space, or the default space (`spaceId`): the
// manual is a file there, the tasks are that space's that follow this
// position, and the team's name opens it. A holder who runs the channel says so.

type Chart = spaces.Chart
type Position = spaces.Position

const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/** When a task was finished: Harbor's own stamp, or its last change on a server that does not send one. */
const finishedAt = (task: spaces.Task): string => task.finishedAt ?? taskStamp(task)

/** The tasks of a channel that follow a position: the live ones, most worked-on first, and the ones done in the last week, newest first. */
export function positionTasks(tasks: readonly spaces.Task[], positionId: string, now = Date.now()): { working: spaces.Task[]; done: spaces.Task[] } {
    const rank: Record<spaces.TaskStatus, number> = { in_progress: 0, in_review: 1, blocked: 2, open: 3, done: 9, cancelled: 9 }
    const mine = tasks.filter((task) => task.position === positionId)
    return {
        working: mine.filter((task) => spaces.taskIsLive(task.status)).sort((a, b) => rank[a.status] - rank[b.status]),
        done: mine.filter((task) => task.status === 'done' && now - Date.parse(finishedAt(task)) <= WEEK_MS).sort((a, b) => finishedAt(b).localeCompare(finishedAt(a))),
    }
}

function Part({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
    return (
        <section aria-label={title} className="border-t border-border px-4 py-3.5">
            <h3 className="mb-1.5 flex items-baseline gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {title}{count !== undefined && count > 0 && <span className="font-normal tabular-nums">{count}</span>}
            </h3>
            {children}
        </section>
    )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <>
            <dt className="pt-0.5 text-[13px] text-muted-foreground">{label}</dt>
            <dd className="min-w-0 text-[13px]">{children}</dd>
        </>
    )
}

/** Another position, as a link to it: its title, who holds it, and its team. */
function PositionLink({ position, chart, members, selfId, onOpen, holder: showHolder = true }: {
    position: Position
    chart: Chart
    members: ReadonlyMap<string, spaces.Member>
    selfId: string | undefined
    onOpen: (positionId: string) => void
    /** Off where the holder is already known: the list of what one member holds. */
    holder?: boolean
}) {
    const team = position.teamId ? chart.teams.find((t) => t.id === position.teamId) : undefined
    const holder = position.holder ? members.get(position.holder) : undefined
    const name = !position.holder ? 'open' : position.holder === selfId ? 'you' : holder ? memberLabel(holder) : position.holder
    return (
        <button type="button" onClick={() => onOpen(position.id)} className="max-w-full text-left hover:underline focus-visible:underline focus-visible:outline-none">
            <span className="font-medium">{position.title}</span>
            <span className="text-muted-foreground">{showHolder ? ` · ${name}` : ''}{team ? ` · ${team.name}` : ''}</span>
        </button>
    )
}

/** The manual, read from the position's channel: its path, the page as Markdown, and the way to the file. */
function Manual({ orgId, spaceId, manual, onOpenFile }: { orgId: string; spaceId: string; manual: NonNullable<Position['manual']>; onOpenFile: (spaceId: string, assetId: string) => void }) {
    const [read, setRead] = useState<{ assetId: string; content?: string; error?: string } | null>(null)
    useEffect(() => {
        let cancelled = false
        window.ipc.invoke('spaces:readAsset', { orgId, spaceId, assetId: manual.assetId }).then(
            (asset) => { if (!cancelled) setRead({ assetId: manual.assetId, content: asset.content }) },
            (err: unknown) => { if (!cancelled) setRead({ assetId: manual.assetId, error: err instanceof Error ? err.message : 'Could not read the manual' }) },
        )
        return () => { cancelled = true }
    }, [orgId, spaceId, manual.assetId])
    const shown = read?.assetId === manual.assetId ? read : null
    return (
        <div className="flex flex-col gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
                <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate font-mono text-xs" title={manual.path}>{manual.path}</span>
            </div>
            {!shown && <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" /> Reading…</p>}
            {shown?.error && <p role="alert" className="text-xs text-muted-foreground">{shown.error}</p>}
            {shown?.content !== undefined && (shown.content.trim()
                ? <div data-manual-preview className={cn(MESSAGE_PROSE, 'space-chart-manual max-h-72 overflow-y-auto rounded-lg border border-border bg-muted/30 px-3 py-2.5')}><SpaceMarkdown body={shown.content} /></div>
                : <p className="text-xs text-muted-foreground">The file is empty.</p>)}
            <button type="button" onClick={() => onOpenFile(spaceId, manual.assetId)} className="inline-flex min-h-7 items-center gap-1.5 self-start text-xs font-medium text-[var(--stream-link)] hover:underline">
                <ExternalLink aria-hidden="true" className="size-3.5" />Open the file
            </button>
        </div>
    )
}

function TaskLine({ task, onOpen }: { task: spaces.Task; onOpen: () => void }) {
    return (
        <li className="flex min-h-7 items-center gap-2 text-[13px]">
            <span aria-hidden="true" className="space-task-dot" data-status={task.status} />
            <button type="button" onClick={onOpen} className="min-w-0 truncate text-left hover:underline focus-visible:underline focus-visible:outline-none" title={task.title}>{task.title}</button>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{TASK_STATUS_LABEL[task.status]}</span>
        </li>
    )
}

export function ChartPositionPanel({ orgId, chart, position, members, selfId, canReadTasks = true, draftManual, onClose, onOpenPosition, onOpenSpace, onOpenFile, onOpenTask }: {
    orgId: string
    chart: Chart
    position: Position
    members: ReadonlyMap<string, spaces.Member>
    selfId: string | undefined
    /** False for a position the draft made: it may have no channel to read yet. */
    canReadTasks?: boolean
    /** A manual the draft will write for this position: shown as it will be, since there is no file to read yet. */
    draftManual?: { path: string; content: string }
    onClose: () => void
    onOpenPosition: (positionId: string) => void
    /** Each is given the position's channel: the space's id. */
    onOpenSpace: (spaceId: string) => void
    onOpenFile: (spaceId: string, assetId: string) => void
    onOpenTask: (spaceId: string, taskId: string) => void
}) {
    const team = position.teamId ? chart.teams.find((t) => t.id === position.teamId) : undefined
    // A channel the draft makes has no space to read yet: its id is a `new:<name>`.
    const spaceId = position.spaceId && !position.spaceId.startsWith('new:') ? position.spaceId : undefined
    const channelName = team?.spaceName ?? (position.spaceId && position.spaceId === chart.defaultSpace?.spaceId ? chart.defaultSpace.name : undefined)
    const readable = canReadTasks && spaceId !== undefined
    const holder = position.holder ? members.get(position.holder) : undefined
    const runs = holder !== undefined && team?.autonomous === true && team.dri === position.holder
    const above = spaces.reportsTo(chart, position)
    const reports = spaces.directReports(chart, position.id)
    const roles = useMemo(() => roleOrdinals(chart), [chart])
    const others = otherPositionsOf(chart, position)
    const tasks = useSpaceTasks(orgId, spaceId ?? '')
    const [tasksError, setTasksError] = useState<string | null>(null)
    useEffect(() => {
        if (!readable || !spaceId) return
        let cancelled = false
        setTasksError(null)
        loadSpaceTasks(orgId, spaceId).catch((err: unknown) => { if (!cancelled) setTasksError(err instanceof Error ? err.message : 'Could not load these tasks') })
        return () => { cancelled = true }
        // Asked again when the chart says the position's work moved, so the lists follow the box.
    }, [orgId, spaceId, position.liveTasks, position.current?.taskId, position.current?.status, readable])
    const { working, done } = positionTasks(tasks, position.id)
    const Mark = team?.visibility === 'private' ? Lock : Hash

    return (
        <aside aria-label={`Role ${position.title}`} data-position-panel={position.id} className="flex w-[360px] max-w-[85vw] shrink-0 flex-col overflow-y-auto border-l border-border bg-background">
            <header className="flex items-start gap-2 px-4 pb-3 pt-4">
                <div className="min-w-0 flex-1">
                    <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[17px] font-semibold leading-snug [overflow-wrap:anywhere]">
                        {position.title}
                    </h2>
                    {/* Its team and channel: the nearest named team at or above it, else the default team's channel. */}
                    {channelName && (
                        <button type="button" disabled={!spaceId} aria-label={team ? (team.spaceName !== team.name ? `${team.name} in #${team.spaceName}` : team.name) : `#${channelName}`} onClick={() => { if (spaceId) onOpenSpace(spaceId) }} title={spaceId ? `Open #${channelName}` : undefined} className="mt-1 inline-flex max-w-full items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground enabled:hover:underline">
                            <Mark aria-label={team?.visibility === 'private' ? 'Private channel' : undefined} aria-hidden={team?.visibility === 'private' ? undefined : true} className="size-3.5 shrink-0" />
                            <span className="truncate">{team ? team.name : channelName}</span>
                            {team && team.spaceName !== team.name && <span className="truncate">in #{team.spaceName}</span>}
                        </button>
                    )}
                </div>
                <button type="button" aria-label="Close" onClick={onClose} className="-mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><X className="size-4" /></button>
            </header>

            <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2.5 px-4 pb-4">
                <Field label="Who">
                    {position.holder ? (
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <MemberAvatar orgId={orgId} avatarUrl={holder?.avatarUrl} id={position.holder} name={holder ? memberLabel(holder) : position.holder} size="sm" agent={holder?.kind === 'agent'} agentKind={holder?.agentKind} />
                            <span className="min-w-0 truncate font-medium">{holder ? memberLabel(holder) : position.holder}</span>
                            {position.holder === selfId && <span className="text-xs text-muted-foreground">you</span>}
                            {holder?.kind === 'agent' && <AgentBadge agentKind={holder.agentKind} agentConnection={holder.agentConnection} />}
                            {roles.has(position.id) && <ChartTag data-role-ordinal>{roleLabel(roles.get(position.id)!)}</ChartTag>}
                            {runs && team && <ChartTag data-position-dri className="bg-[var(--stream-you-wash)] text-[var(--stream-you-ink)]" title={`Runs #${team.spaceName} as its DRI`}>DRI</ChartTag>}
                        </span>
                    ) : <span className="text-muted-foreground">No one</span>}
                </Field>
                <Field label="Reports to">
                    {above === undefined
                        ? <span className="text-muted-foreground">No one: it is at the top of the chart</span>
                        : 'hidden' in above
                            ? <span className="text-muted-foreground">someone you can’t see</span>
                            : <PositionLink position={above.position} chart={chart} members={members} selfId={selfId} onOpen={onOpenPosition} />}
                </Field>
                {reports.length > 0 && (
                    <Field label="Reports">
                        <ul className="flex flex-col gap-1">
                            {reports.map((r) => <li key={r.id} className="min-w-0"><PositionLink position={r} chart={chart} members={members} selfId={selfId} onOpen={onOpenPosition} /></li>)}
                        </ul>
                    </Field>
                )}
                {others.length > 0 && (
                    <Field label="Also on the chart as">
                        <ul className="flex flex-col gap-1">
                            {others.map((other) => <li key={other.id} className="min-w-0"><PositionLink position={other} chart={chart} members={members} selfId={selfId} onOpen={onOpenPosition} holder={false} /></li>)}
                        </ul>
                    </Field>
                )}
            </dl>

            <Part title="Manual">
                {draftManual ? (
                    <div className="flex flex-col gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-[13px]">
                            <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 truncate font-mono text-xs" title={draftManual.path}>{draftManual.path}</span>
                        </div>
                        <div data-manual-preview className={cn(MESSAGE_PROSE, 'space-chart-manual max-h-72 overflow-y-auto rounded-lg border border-border bg-muted/30 px-3 py-2.5')}><SpaceMarkdown body={draftManual.content} /></div>
                        <p className="text-xs text-muted-foreground">Written in its channel when the draft is applied, unless a file is already at that path.</p>
                    </div>
                ) : position.manual && spaceId
                    ? <Manual orgId={orgId} spaceId={spaceId} manual={position.manual} onOpenFile={onOpenFile} />
                    : <p className="text-[13px] text-muted-foreground">No manual. A manual is a file in its channel that says what this role owns and how to do it.</p>}
            </Part>

            <Part title="Working on" count={working.length}>
                {tasksError && <p role="alert" className="text-xs text-muted-foreground">{tasksError}</p>}
                {!tasksError && working.length === 0 && <p className="text-[13px] text-muted-foreground">{position.holder ? 'Nothing right now.' : 'No tasks are waiting for whoever holds this next.'}</p>}
                {working.length > 0 && <ul className="flex flex-col">{working.map((task) => <TaskLine key={task.id} task={task} onOpen={() => onOpenTask(task.spaceId, task.id)} />)}</ul>}
            </Part>

            <Part title="Done this week" count={done.length}>
                {done.length === 0
                    ? <p className="text-[13px] text-muted-foreground">Nothing finished in the last seven days.</p>
                    : <ul className="flex flex-col">{done.map((task) => <TaskLine key={task.id} task={task} onOpen={() => onOpenTask(task.spaceId, task.id)} />)}</ul>}
            </Part>
        </aside>
    )
}
