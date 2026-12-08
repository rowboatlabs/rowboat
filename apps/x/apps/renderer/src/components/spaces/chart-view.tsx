import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LayoutTemplate, Loader2, Maximize2, Minus, Network, PencilRuler, Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import type { ChartFilter, ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { ChartDraft } from '@/components/spaces/chart-draft'
import { ChartLive } from '@/components/spaces/chart-live'
import { ChartPositionPanel } from '@/components/spaces/chart-position-panel'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { SpacesEmpty } from '@/components/spaces/page-shell'
import { Segmented } from '@/components/kit/segmented'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { useOrgRoster } from '@/hooks/use-space-members'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { canChangeChart, chartLine, useChart } from '@/lib/spaces-chart'
import { startDraft, useDraftSession } from '@/lib/spaces-chart-draft'
import { memberLabel } from '@/lib/spaces-direct'
import type { RailSelection } from '@/lib/spaces-selection'

// The org chart (2026-12-01, "pods, org charts and tasks"; harbor spec §5
// The org chart and teams): who does what on this server, people and agents
// on one chart. Since 2026-12-02 (Arjun: "a team is a named collection of
// positions … not every position is part of a named team … a named team is a
// convenience, when a few positions are governed by a manager … a named team
// could default to a separate channel"; "an agent can report to another
// agent") it is a tree of positions, each reporting to another or to no one,
// with named teams as labels on their heads. A reader sees the positions
// whose channels they can read, so two members' charts differ; a position
// whose manager they cannot read is drawn at the top, and says so.
//
// The chart changes one way, a batch of changes applied all or none, and it
// is edited in place (chart-live.tsx, 2026-12-02, Arjun): each drag, menu
// item or title typed is one batch, applied at once with Undo, a big one
// after a confirm, and proposed instead by a member Harbor would not take it
// from. Plan changes (Edit chart until then) turns the page into a draft
// (chart-draft.tsx) for a reorg of many changes or a template, where nothing
// is sent until it is applied. New pod went with pods: a position is added
// where it goes, and a team is named on one from its menu.

const NO_ONE_HERE: ReadonlySet<string> = new Set()

const FILTERS: ReadonlyArray<{ value: ChartFilter; label: string }> = [
    { value: 'everyone', label: 'Everyone' },
    { value: 'people', label: 'People' },
    { value: 'agents', label: 'Agents' },
]

/** What the dot on a position means: the Tasks tab's own statuses, and no task at all. */
const LEGEND: ReadonlyArray<{ status?: spaces.TaskStatus; label: string }> = [
    { status: 'in_progress', label: 'In progress' },
    { status: 'in_review', label: 'In review' },
    { status: 'blocked', label: 'Blocked' },
    { status: 'open', label: 'Not started' },
    { label: 'Idle' },
]

function Legend() {
    return (
        <ul aria-label="What the dots mean" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            {LEGEND.map((item) => (
                <li key={item.label} className="inline-flex items-center gap-1.5">
                    {item.status ? <span aria-hidden="true" className="space-task-dot" data-status={item.status} /> : <span aria-hidden="true" className="space-chart-idle" />}
                    {item.label}
                </li>
            ))}
        </ul>
    )
}

export function ChartView({ org, active = true, onOpenSpace, onOpenAgents }: {
    org: OrgWithSpaces
    /** False while the Spaces view is kept mounted but hidden: the chart is not read for a page nobody sees. */
    active?: boolean
    /** Opens a channel, on what is named in it: a file, a task. */
    onOpenSpace: (spaceId: string, rail?: RailSelection) => void
    /** The Agents page, where an agent is made: the draft's palette links to it. */
    onOpenAgents?: () => void
}) {
    const { chart, loaded, error } = useChart(active ? org.id : null)
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const members = useMemo(() => new Map(roster.map((m) => [m.id, m])), [roster])
    const memberNames = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    const spaceNames = useSpaceNames(org.id)
    const refs = useMemo(() => ({ orgId: org.id, orgAddress: org.address, spaceId: '' }), [org.id, org.address])

    const [filter, setFilter] = useState<ChartFilter>('everyone')
    const [selected, setSelected] = useState<string | undefined>(undefined)
    const [zoom, setZoom] = useState(1)
    const viewport = useRef<ChartViewportHandle | null>(null)
    const position = selected ? chart.positions.find((p) => p.id === selected) : undefined
    // A position that left the chart (removed, or its channel no longer readable) closes its panel.
    useEffect(() => {
        if (selected && loaded && !position) setSelected(undefined)
    }, [selected, loaded, position])
    useEffect(() => {
        if (!selected) return
        const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !event.defaultPrevented) setSelected(undefined) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [selected])

    /** A team's name, and a position's team, open the channel. */
    const openChannel = useCallback((spaceId: string) => onOpenSpace(spaceId), [onOpenSpace])
    const session = useDraftSession(org.id)
    const self = useMemo(() => ({ memberId: org.memberId, admin: members.get(org.memberId)?.role === 'admin' }), [org.memberId, members])
    // The palette is for a member Harbor would take a change from: an admin, or someone who holds a position to add under. Everyone may use a box's menu, and proposes.
    const mayChange = canChangeChart(chart, self)
    const empty = loaded && chart.positions.length === 0

    return (
        <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
            <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
                <SpaceRefsProvider refs={refs}>
                    <section aria-label="Org chart" className="space-chart flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                        <header className="shrink-0 border-b border-border px-6 pb-3 pt-6">
                            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                                <div className="min-w-0">
                                    <h1 className="text-3xl font-semibold tracking-tight">Org chart</h1>
                                    <p className="mt-1 text-base text-ink-secondary">
                                        {chart.positions.length === 0 || !loaded ? 'Who does what on this server: people and agents, and whom each reports to.' : <span data-chart-counts>{chartLine(chart, members)}</span>}
                                    </p>
                                </div>
                                {loaded && !error && !session && (
                                    <div className="flex shrink-0 items-center gap-2">
                                        <Button size="sm" variant={empty ? 'outline' : 'default'} onClick={() => startDraft(org.id)}><PencilRuler className="size-3.5" />Plan changes</Button>
                                    </div>
                                )}
                            </div>
                            {!empty && loaded && (
                                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                                    <Segmented label="Whose positions stand out" value={filter} options={FILTERS} onChange={setFilter} />
                                    <Legend />
                                    <div className="min-w-0 flex-1" />
                                    <div role="group" aria-label="Zoom" className="flex items-center gap-1">
                                        <IconButton variant="outline" size="lg" label="Zoom out" onClick={() => viewport.current?.zoomBy(1 / 1.25)}><Minus className="size-3.5" /></IconButton>
                                        <span aria-live="polite" className="w-11 text-center text-sm tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
                                        <IconButton variant="outline" size="lg" label="Zoom in" onClick={() => viewport.current?.zoomBy(1.25)}><Plus className="size-3.5" /></IconButton>
                                        <IconButton variant="outline" size="lg" label="Fit the chart" title="Fit the chart" onClick={() => viewport.current?.fit()}><Maximize2 className="size-3.5" /></IconButton>
                                    </div>
                                </div>
                            )}
                        </header>

                        {!loaded && <p className="flex items-center gap-2 px-6 py-12 text-base text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>}
                        {loaded && session && (
                            <ChartDraft org={org} chart={chart} roster={roster} members={members} self={self} session={session} filter={filter}
                                viewport={viewport} onZoom={setZoom} onOpenSpace={onOpenSpace} onOpenAgents={onOpenAgents} />
                        )}
                        {loaded && !session && (
                            <ChartLive org={org} chart={chart} roster={roster} members={members} self={self} palette={mayChange && !error} filter={filter}
                                selected={selected} onSelect={setSelected} viewport={viewport} onZoom={setZoom} onOpenChannel={openChannel} onOpenAgents={onOpenAgents}
                                empty={(
                                    <div className="w-full max-w-xl text-left">
                                        <SpacesEmpty icon={<Network />} title={error ? 'The org chart could not be read' : 'No positions yet'}>
                                            {error ?? `A position is a job, held by a person or an agent, that reports to another. A team is a name on a manager's position, with a channel where its people work. ${mayChange ? 'Drag the Position block here for the first one, or start from a template.' : 'Positions whose channels you can read show up here.'}`}
                                        </SpacesEmpty>
                                        {/* An empty chart starts from a template (2026-12-01): its changes open as a draft, to be read and changed before anything is applied. */}
                                        {!error && (
                                            <div className="flex flex-wrap items-center gap-2 px-3">
                                                {spaces.CHART_TEMPLATES.map((template) => (
                                                    <Button key={template.id} size="sm" title={template.description} onClick={() => startDraft(org.id, spaces.chartTemplate(template.id, org.memberId))}>
                                                        <LayoutTemplate className="size-3.5" />Start from the {template.name} template
                                                    </Button>
                                                ))}
                                                <span className="basis-full text-sm text-muted-foreground">{spaces.CHART_TEMPLATES[0]?.description} Nothing is made until you apply the draft.</span>
                                            </div>
                                        )}
                                    </div>
                                )}
                                panel={position && (
                                    <ChartPositionPanel key={position.id} orgId={org.id} chart={chart} position={position} members={members} selfId={org.memberId}
                                        onClose={() => setSelected(undefined)} onOpenPosition={setSelected} onOpenSpace={openChannel}
                                        onOpenFile={(spaceId, assetId) => onOpenSpace(spaceId, { kind: 'file', assetId })}
                                        onOpenTask={(spaceId, taskId) => onOpenSpace(spaceId, { kind: 'tasks', taskId })} />
                                )} />
                        )}
                    </section>
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>
    )
}
