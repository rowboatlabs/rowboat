import { useCallback, useMemo, useRef, useState } from 'react'
import { Loader2, Maximize2, Minus, Network, Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ChartCanvas, type ChartDropTarget, type ChartDrops, type ChartFilter, type ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { ChartPalette, listable } from '@/components/spaces/chart-palette'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { NewSpaceDialog } from '@/components/spaces/new-space-dialog'
import { FilterTabs, SpacesEmpty } from '@/components/spaces/page-shell'
import { SpaceRefsProvider } from '@/components/spaces/space-nav'
import { refreshMembers, useOrgRoster } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { canBeDri, chartLine, refreshChart, setAutonomy, useChart } from '@/lib/spaces-chart'
import { memberLabel } from '@/lib/spaces-direct'
import { invokeSpace } from '@/lib/spaces-invoke'
import type { RailSelection } from '@/lib/spaces-selection'
import { toast } from '@/lib/toast'

// The chart (2026-12-02, Arjun: "autonomous channels"; harbor spec §5
// Autonomous spaces): every autonomous space this member can read, the agent
// that runs each (its DRI), who else is in it, and what everyone has in hand.
// It replaced an org chart of pods and positions built the day before.
//
// It is a picture of the spaces and never a thing of its own to edit, but it
// is also where autonomous spaces are made and filled: an agent dragged onto
// the empty canvas makes a new one with that agent as DRI (the same form as
// the sidebar's), anyone dragged onto a space joins it, and an agent dragged
// onto a DRI's box runs that space instead, after a confirm. Each is the
// ordinary act, applied at once: nothing is drafted, and nothing starts an
// agent's turn (Arjun, 2026-12-01: the DRI assigns and wakes the agents).

const NO_ONE_HERE: ReadonlySet<string> = new Set()

const FILTERS: ReadonlyArray<{ value: ChartFilter; label: string }> = [
    { value: 'everyone', label: 'Everyone' },
    { value: 'people', label: 'People' },
    { value: 'agents', label: 'Agents' },
]

/** What the dots mean: the Tasks tab's own statuses, and nothing in hand. */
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
    /** Opens a space, on what is named in it: a file, a task. */
    onOpenSpace: (spaceId: string, rail?: RailSelection) => void
    /** The Agents page, where an agent is made: the palette links to it. */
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
    const [zoom, setZoom] = useState(1)
    const viewport = useRef<ChartViewportHandle | null>(null)
    const [making, setMaking] = useState<{ dri?: string } | null>(null)
    const [handing, setHanding] = useState<{ spaceId: string; dri: string } | null>(null)
    const dragged = useRef<string | null>(null)
    const empty = loaded && chart.spaces.length === 0

    const nameOf = (id: string): string => (members.get(id) ? memberLabel(members.get(id)!) : id)
    const spaceOf = (id: string) => chart.spaces.find((s) => s.spaceId === id)

    const landIn = (space: spaces.Space): void => {
        // The new space is in the listing before the pane opens on it.
        void refreshSpacesOrgs().finally(() => onOpenSpace(space.id))
        void refreshChart(org.id)
    }

    const add = async (spaceId: string, memberId: string): Promise<void> => {
        const space = spaceOf(spaceId)
        try {
            await invokeSpace('spaces:addMembers', { orgId: org.id, spaceId, memberIds: [memberId] })
            refreshMembers(org.id, spaceId, { force: true })
            void refreshChart(org.id)
            toast(`${nameOf(memberId)} added to #${space?.name ?? 'the space'}`, 'success')
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not add them', 'error')
        }
    }

    const hand = async (spaceId: string, dri: string): Promise<void> => {
        const space = spaceOf(spaceId)
        try {
            await setAutonomy(org.id, spaceId, dri)
            void refreshSpacesOrgs()
            toast(`${nameOf(dri)} now runs #${space?.name ?? 'the space'}`, 'success')
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not change the DRI', 'error')
        }
    }

    const drops = useMemo<ChartDrops>(() => {
        const inSpace = (spaceId: string, memberId: string): boolean => {
            const space = chart.spaces.find((s) => s.spaceId === spaceId)
            return !!space && (space.dri?.memberId === memberId || space.members.some((m) => m.memberId === memberId))
        }
        return {
            accepts: (target: ChartDropTarget) => {
                const member = dragged.current ? members.get(dragged.current) : undefined
                if (!member) return false
                const space = target.kind === 'canvas' ? undefined : chart.spaces.find((s) => s.spaceId === target.spaceId)
                if (space?.archived) return false
                switch (target.kind) {
                    case 'canvas': return canBeDri(member)
                    case 'space': return listable(member) && !inSpace(target.spaceId, member.id)
                    case 'dri': return canBeDri(member) && space?.dri?.memberId !== member.id
                }
            },
            onDrop: (target: ChartDropTarget) => {
                const memberId = dragged.current
                dragged.current = null
                if (!memberId) return
                if (target.kind === 'canvas') setMaking({ dri: memberId })
                else if (target.kind === 'space') void add(target.spaceId, memberId)
                else setHanding({ spaceId: target.spaceId, dri: memberId })
            },
        }
        // add/hand read the chart and roster when they run.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [chart, members])

    const startDrag = useCallback((memberId: string, event: React.DragEvent) => {
        dragged.current = memberId
        // Firefox starts no drag without data; the member is read from the ref, since dragover cannot read it.
        event.dataTransfer.setData('application/x-rowboat-member', memberId)
        event.dataTransfer.effectAllowed = 'copy'
    }, [])
    const endDrag = useCallback(() => { dragged.current = null }, [])

    // The charter is the file CHARTER.md in the space: found by its path, opened in the space.
    const openCharter = useCallback(async (spaceId: string) => {
        try {
            const { entries } = await window.ipc.invoke('spaces:listAssets', { orgId: org.id, spaceId })
            const charter = entries.find((e) => e.path === spaces.CHARTER_PATH && e.state !== 'deleted')
            onOpenSpace(spaceId, charter ? { kind: 'file', assetId: charter.id } : { kind: 'files' })
        } catch {
            onOpenSpace(spaceId, { kind: 'files' })
        }
    }, [org.id, onOpenSpace])
    const openSpace = useCallback((spaceId: string) => onOpenSpace(spaceId), [onOpenSpace])
    const openTask = useCallback((spaceId: string, taskId: string) => onOpenSpace(spaceId, { kind: 'tasks', taskId }), [onOpenSpace])

    const handingSpace = handing ? spaceOf(handing.spaceId) : undefined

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
                                        {empty || !loaded ? 'The spaces agents run, and who is doing what in them.' : <span data-chart-counts>{chartLine(chart, members)}</span>}
                                    </p>
                                </div>
                                {loaded && !error && (
                                    <Button size="sm" onClick={() => setMaking({})}><Plus className="size-3.5" />New autonomous space</Button>
                                )}
                            </div>
                            {!empty && loaded && (
                                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                                    <FilterTabs label="Whose boxes stand out" value={filter} options={FILTERS} onChange={setFilter} />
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
                        {loaded && (
                            <div className="flex min-h-0 flex-1">
                                <ChartPalette orgId={org.id} members={roster} onDragStart={startDrag} onDragEnd={endDrag} onOpenAgents={onOpenAgents} />
                                {empty ? (
                                    <div className="flex min-w-0 flex-1 flex-col"
                                        onDragOver={(event) => { if (drops.accepts({ kind: 'canvas' })) event.preventDefault() }}
                                        onDrop={(event) => { event.preventDefault(); if (drops.accepts({ kind: 'canvas' })) drops.onDrop({ kind: 'canvas' }) }}>
                                        <SpacesEmpty icon={<Network />} title={error ? 'The chart could not be read' : 'No autonomous spaces yet'}>
                                            {error ?? 'An autonomous space is one an agent runs: its DRI hears whatever is asked of no one there, splits it into tasks for the members, and follows them through. Drag an agent here, or use New autonomous space.'}
                                        </SpacesEmpty>
                                    </div>
                                ) : (
                                    <ChartCanvas orgId={org.id} chart={chart} members={members} filter={filter} drops={drops}
                                        onOpenSpace={openSpace} onOpenCharter={(id) => void openCharter(id)} onOpenTask={openTask} viewport={viewport} onZoom={setZoom} />
                                )}
                            </div>
                        )}

                        <NewSpaceDialog orgId={org.id} open={making !== null} onOpenChange={(open) => { if (!open) setMaking(null) }} roster={roster} selfIsAdmin={members.get(org.memberId)?.role === 'admin'}
                            initial={{ kind: 'autonomous', ...(making?.dri ? { dri: making.dri } : {}) }} onCreated={landIn} />

                        <AlertDialog open={handing !== null} onOpenChange={(open) => { if (!open) setHanding(null) }}>
                            <AlertDialogContent>
                                <AlertDialogHeader>
                                    <AlertDialogTitle>{handing ? `Have ${nameOf(handing.dri)} run #${handingSpace?.name ?? 'this space'}?` : ''}</AlertDialogTitle>
                                    <AlertDialogDescription>
                                        {handingSpace?.dri ? `${nameOf(handingSpace.dri.memberId)} stops being its DRI and stays a member. ` : ''}
                                        {handing ? `${nameOf(handing.dri)} joins the space if it is not in it. Nothing starts until something is asked of the space.` : ''}
                                    </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                                    <AlertDialogAction onClick={() => { if (handing) void hand(handing.spaceId, handing.dri); setHanding(null) }}>Make DRI</AlertDialogAction>
                                </AlertDialogFooter>
                            </AlertDialogContent>
                        </AlertDialog>
                    </section>
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>
    )
}
