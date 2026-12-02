import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LayoutTemplate, Loader2, Maximize2, Minus, Network, PencilRuler, Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import type { ChartFilter, ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { ChartDraft } from '@/components/spaces/chart-draft'
import { ChartLive } from '@/components/spaces/chart-live'
import { PodDialog } from '@/components/spaces/chart-pod-dialog'
import { ChartPositionPanel } from '@/components/spaces/chart-position-panel'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { FilterTabs, SpacesEmpty } from '@/components/spaces/page-shell'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { useOrgRoster } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { canChangeChart, chartLine, useChart } from '@/lib/spaces-chart'
import { startDraft, useDraftSession } from '@/lib/spaces-chart-draft'
import { memberLabel } from '@/lib/spaces-direct'
import type { RailSelection } from '@/lib/spaces-selection'

// The org chart (2026-12-01, "pods, org charts and tasks"; harbor spec §5
// Pods and the org chart): who does what on this server, people and agents
// on one chart. Pods are spaces with a place on it, a position is a job in
// a pod, and who reports to whom follows from where the pods sit. A reader
// sees the pods whose spaces they can read, so two members' charts differ;
// a pod under one they cannot read is drawn as a root that says so.
//
// The chart changes one way, a batch of changes applied all or none. Since
// 2026-12-02 (Arjun: editable in place) the chart itself is edited
// (chart-live.tsx): each drag, menu item or name typed is one batch, applied
// at once with Undo, a big one after a confirm, and proposed instead by a
// member Harbor would not take it from. New pod is a form that is one small
// batch, and Plan changes (Edit chart until then) turns the page into a
// draft (chart-draft.tsx) for a reorg of many changes or a template, where
// nothing is sent until it is applied.
//
// Back on 2026-12-02 (Arjun: "bring back the original org chart with
// editable stuff as well as positions and pods etc. The concept of
// autonomous channels can coexist"), after a morning when this page drew
// autonomous spaces instead. A pod now points at its channel, autonomous by
// default and shareable with other pods, and the canvas marks which channels
// are autonomous and who their DRI is. That page's "New autonomous space"
// button is not here: New pod makes an autonomous channel by default, and
// the sidebar's New space still asks Regular or Autonomous.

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
        <ul aria-label="What the dots mean" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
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
    /** Opens a pod's space, on what is named in it: a file, a task. */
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
    // A position that left the chart (removed, or its pod no longer readable) closes its panel.
    useEffect(() => {
        if (selected && loaded && !position) setSelected(undefined)
    }, [selected, loaded, position])
    useEffect(() => {
        if (!selected) return
        const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !event.defaultPrevented) setSelected(undefined) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [selected])

    /** A pod's name, and a position's pod, open the pod's channel. */
    const openPod = useCallback((spaceId: string) => onOpenSpace(spaceId), [onOpenSpace])
    const session = useDraftSession(org.id)
    const self = useMemo(() => ({ memberId: org.memberId, admin: members.get(org.memberId)?.role === 'admin' }), [org.memberId, members])
    // New pod is for a member Harbor would accept one from: an admin, or the lead of a pod to put it under. Everyone may draft, and proposes.
    const mayChange = canChangeChart(chart, self)
    const [makingPod, setMakingPod] = useState(false)
    const empty = loaded && chart.pods.length === 0 && !session
    const landIn = (spaceId: string): void => {
        // The new pod is a new space: the listing learns it before the pane opens on it.
        void refreshSpacesOrgs().finally(() => { if (spaceId) onOpenSpace(spaceId) })
    }

    return (
        <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
            <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
                <SpaceRefsProvider refs={refs}>
                    <section aria-label="Org chart" className="space-chart flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                        <header className="shrink-0 border-b border-border px-6 pb-3 pt-6">
                            <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                                <div className="min-w-0">
                                    <h1 className="text-2xl font-semibold tracking-tight">Org chart</h1>
                                    <p className="mt-1 text-sm text-[var(--rowboat-ink-secondary)]">
                                        {chart.pods.length === 0 || !loaded ? 'Who does what on this server: people and agents, in pods.' : <span data-chart-counts>{chartLine(chart, members)}</span>}
                                    </p>
                                </div>
                                {loaded && !error && !session && (
                                    <div className="flex shrink-0 items-center gap-2">
                                        {mayChange && <Button variant="outline" size="sm" onClick={() => setMakingPod(true)}><Plus className="size-3.5" />New pod</Button>}
                                        <Button size="sm" variant={empty ? 'outline' : 'default'} onClick={() => startDraft(org.id)}><PencilRuler className="size-3.5" />Plan changes</Button>
                                    </div>
                                )}
                            </div>
                            {!empty && loaded && (
                                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                                    <FilterTabs label="Whose positions stand out" value={filter} options={FILTERS} onChange={setFilter} />
                                    <Legend />
                                    <div className="min-w-0 flex-1" />
                                    <div role="group" aria-label="Zoom" className="flex items-center gap-1">
                                        <Button variant="outline" size="icon-sm" aria-label="Zoom out" onClick={() => viewport.current?.zoomBy(1 / 1.25)}><Minus className="size-3.5" /></Button>
                                        <span aria-live="polite" className="w-11 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
                                        <Button variant="outline" size="icon-sm" aria-label="Zoom in" onClick={() => viewport.current?.zoomBy(1.25)}><Plus className="size-3.5" /></Button>
                                        <Button variant="outline" size="icon-sm" aria-label="Fit the chart" title="Fit the chart" onClick={() => viewport.current?.fit()}><Maximize2 className="size-3.5" /></Button>
                                    </div>
                                </div>
                            )}
                        </header>

                        {!loaded && <p className="flex items-center gap-2 px-6 py-12 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>}
                        {empty && (
                            <div className="px-3">
                                <SpacesEmpty icon={<Network />} title={error ? 'The org chart could not be read' : 'No pods yet'}>
                                    {error ?? 'A pod is a team on the chart, with a lead and the positions under it, and a channel where they work: its own autonomous space unless it shares one. Pods whose channels you can read show up here.'}
                                </SpacesEmpty>
                                {/* An empty chart starts from a template (2026-12-01): its changes open as a draft, to be read and changed before anything is applied. */}
                                {!error && (
                                    <div className="flex flex-wrap items-center gap-2 px-3">
                                        {spaces.CHART_TEMPLATES.map((template) => (
                                            <Button key={template.id} size="sm" title={template.description} onClick={() => startDraft(org.id, spaces.chartTemplate(template.id, org.memberId))}>
                                                <LayoutTemplate className="size-3.5" />Start from the {template.name} template
                                            </Button>
                                        ))}
                                        <span className="basis-full text-xs text-muted-foreground">{spaces.CHART_TEMPLATES[0]?.description} Nothing is made until you apply the draft.</span>
                                    </div>
                                )}
                            </div>
                        )}
                        {loaded && session && (
                            <ChartDraft org={org} chart={chart} roster={roster} members={members} self={self} session={session} filter={filter}
                                viewport={viewport} onZoom={setZoom} onOpenSpace={onOpenSpace} onOpenAgents={onOpenAgents} />
                        )}
                        {loaded && !empty && !session && (
                            <ChartLive org={org} chart={chart} roster={roster} members={members} self={self} palette={mayChange} filter={filter}
                                selected={selected} onSelect={setSelected} viewport={viewport} onZoom={setZoom} onOpenPod={openPod} onOpenAgents={onOpenAgents}
                                panel={position && (
                                    <ChartPositionPanel key={position.id} orgId={org.id} chart={chart} position={position} members={members} selfId={org.memberId}
                                        onClose={() => setSelected(undefined)} onOpenPosition={setSelected} onOpenSpace={openPod}
                                        onOpenFile={(spaceId, assetId) => onOpenSpace(spaceId, { kind: 'file', assetId })}
                                        onOpenTask={(spaceId, taskId) => onOpenSpace(spaceId, { kind: 'tasks', taskId })} />
                                )} />
                        )}
                        {makingPod && (
                            <PodDialog orgId={org.id} chart={chart} members={roster} memberOf={org.spaces} selfMemberId={org.memberId} selfIsAdmin={self.admin}
                                onClose={() => setMakingPod(false)} onDone={landIn} />
                        )}
                    </section>
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>
    )
}
