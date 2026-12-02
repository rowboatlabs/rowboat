import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { MoreHorizontal, Redo2, Undo2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ChartCanvas, type ChartDrag, type ChartDropTarget, type ChartEdit, type ChartFilter, type ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { ChartPalette } from '@/components/spaces/chart-palette'
import { ChartPositionPanel } from '@/components/spaces/chart-position-panel'
import { ChartReviewDialog } from '@/components/spaces/chart-review-dialog'
import { refreshMembers } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { canChangeChart, canHoldPosition, podsBelow } from '@/lib/spaces-chart'
import {
    addPod, addPosition, applyBlockers, applyChartOps, changeDraft, diffChartOps, draftProblems, duplicatePosition, emptyPosition, endDraft, fillPosition, makeLead, movePod,
    movePosition, moveToChannel, ownsChannel, pendingIn, pushHistory, redoHistory, removePod, removePosition, renamePod, renamePosition, setPodAutonomous, setPodVisibility, shareChannel, undoHistory,
    type DraftChart, type DraftPod, type DraftPosition, type DraftSession, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
import { noteChartProposal } from '@/lib/spaces-chart-proposals'
import { invokeSpace } from '@/lib/spaces-invoke'
import { memberLabel } from '@/lib/spaces-direct'
import type { RailSelection } from '@/lib/spaces-selection'
import { toast } from '@/lib/toast'

// The chart as a draft (2026-12-01, "pods, org charts and tasks"). Edit chart
// turns the page into this: the same canvas, with a palette beside it and a
// bar under it, and NOTHING is sent until Apply. The draft is the list of
// changes (lib/spaces-chart-draft.ts); what is drawn is the chart with them
// applied, and every drop, menu and rename is a gesture on that, written
// back as changes. So the canvas can be dragged about freely: a drop Harbor
// would refuse is refused here in a sentence, and undo steps back through
// the batch.
//
// A member who cannot apply the draft (not an admin, and not leading the pods
// it changes) drafts all the same, and proposes it where they would apply.
//
// A pod points at its channel (2026-12-02): one dropped from the palette has
// its own, autonomous, as Harbor makes it. Its menu puts it in another pod's
// channel ("Share a channel with…") or in a space this member is in ("Move
// to channel…"), and a channel the draft makes can be made private or
// regular there. The review says which pods share a channel and which move.

type Member = spaces.Member

const DRAG_TYPE = 'application/x-rowboat-chart'

/**
 * Where what is being dragged can land. A drop it allows may still be refused
 * in words: a pod under itself. An archived pod takes a pod under it and
 * nothing else, since Harbor changes nothing in an archived pod but lets a
 * pod sit under one.
 */
export function accepts(drag: ChartDrag | null, target: ChartDropTarget, archived: ReadonlySet<string> = new Set()): boolean {
    if (!drag) return false
    switch (target.kind) {
        case 'canvas': return drag.kind === 'new-pod' || drag.kind === 'pod'
        case 'pod':
            if (archived.has(target.id)) return drag.kind === 'new-pod' || (drag.kind === 'pod' && drag.id !== target.id)
            return drag.kind !== 'pod' || drag.id !== target.id
        case 'position':
        case 'run': return drag.kind === 'member'
    }
}

const MENU_BUTTON = 'flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)] data-[state=open]:bg-accent'

export function ChartDraft({ org, chart, roster, members, self, session, filter, viewport, onZoom, onOpenSpace, onOpenAgents }: {
    org: OrgWithSpaces
    /** The chart as Harbor has it: what the draft's changes are applied to. It can move under a draft, which then reads onto the new one. */
    chart: spaces.Chart
    roster: readonly Member[]
    members: ReadonlyMap<string, Member>
    self: { memberId: string | undefined; admin: boolean }
    session: DraftSession
    filter: ChartFilter
    viewport?: Ref<ChartViewportHandle>
    onZoom?: (scale: number) => void
    onOpenSpace: (spaceId: string, rail?: RailSelection) => void
    onOpenAgents?: () => void
}) {
    const ops = session.history.ops
    const facts = useMemo<SpaceFacts>(() => new Map(org.spaces.map((s) => [s.id, { name: s.name, visibility: s.visibility ?? 'private', archived: s.archived === true, autonomous: s.autonomous === true, ...(s.dri ? { dri: s.dri } : {}) }])), [org.spaces])
    const { draft, skipped } = useMemo(() => applyChartOps(chart, ops, facts), [chart, ops, facts])
    const pending = useMemo(() => pendingIn(chart, draft), [chart, draft])
    const blockers = useMemo(() => applyBlockers(chart, draft, self), [chart, draft, self])
    // Being in a pod's space is asked of whoever applies the batch, an admin included: a member who will propose it instead is not asked.
    const memberOf = useMemo(() => new Set(org.spaces.map((s) => s.id)), [org.spaces])
    const problems = useMemo(
        () => draftProblems(chart, draft, members, { skipped, opCount: ops.length, ...(blockers.length === 0 ? { memberOf } : {}) }),
        [chart, draft, members, skipped, ops.length, blockers.length, memberOf],
    )
    const problemMarks = useMemo(() => ({
        pods: new Set(problems.flatMap((p) => (p.podId && !p.positionIds ? [p.podId] : []))),
        positions: new Set(problems.flatMap((p) => p.positionIds ?? [])),
    }), [problems])
    const archivedPods = useMemo(() => new Set(draft.pods.filter((p) => p.archived).map((p) => p.id)), [draft.pods])

    const [selected, setSelected] = useState<string | undefined>(undefined)
    const [renaming, setRenaming] = useState<ChartEdit['renaming']>(null)
    const [reviewing, setReviewing] = useState(false)
    const [discarding, setDiscarding] = useState(false)
    const dragging = useRef<ChartDrag | null>(null)
    // A name typed from a menu starts once the menu has closed: a field that takes focus under an open menu loses it to the menu.
    const renameNext = useRef<ChartEdit['renaming']>(null)
    const menuClosed = (event: Event): void => {
        event.preventDefault()
        if (!renameNext.current) return
        setRenaming(renameNext.current)
        renameNext.current = null
    }
    const renameAfterMenu = (kind: 'pod' | 'position', id: string | undefined): void => { if (id) renameNext.current = { kind, id } }

    /** One gesture: the draft after it is written back as the batch, or its refusal is said. Answers the id the gesture named. */
    const act = useCallback((gesture: (draft: DraftChart) => Gesture): string | undefined => {
        const result = gesture(draft)
        if ('refused' in result) {
            if (result.refused) toast(result.refused, 'info')
            return undefined
        }
        const next = diffChartOps(chart, result.draft)
        changeDraft(org.id, (history) => pushHistory(history, next))
        if (result.note) toast(result.note, 'info')
        return result.id
    }, [draft, chart, org.id])

    const undo = useCallback(() => changeDraft(org.id, undoHistory), [org.id])
    const redo = useCallback(() => changeDraft(org.id, redoHistory), [org.id])
    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (!(event.metaKey || event.ctrlKey) || event.altKey) return
            // In a field the keys are the field's own undo.
            if ((event.target as Element | null)?.closest?.('input, textarea, [contenteditable="true"], [role="dialog"]')) return
            const key = event.key.toLowerCase()
            if (key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo() }
            else if (key === 'y') { event.preventDefault(); redo() }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [undo, redo])

    const startDrag = useCallback((drag: ChartDrag, event: React.DragEvent) => {
        dragging.current = drag
        // Firefox starts no drag without data; the payload itself is read from the ref, since dragover cannot read it.
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag))
        event.dataTransfer.effectAllowed = 'copyMove'
    }, [])
    const endDrag = useCallback(() => { dragging.current = null }, [])

    // Who starts as the lead of a pod made at the top of the chart: the person drafting, as in New pod's form, since that lead must be a person.
    const selfLead = useMemo(() => {
        const me = self.memberId ? members.get(self.memberId) : undefined
        return me && me.kind !== 'agent' && canHoldPosition(me) ? me.id : undefined
    }, [self.memberId, members])

    const drop = (drag: ChartDrag, target: ChartDropTarget, copy: boolean): void => {
        /** A box the draft just made has its name ready to be typed over. */
        const made = (kind: 'pod' | 'position', id: string | undefined): void => { if (id) setRenaming({ kind, id }) }
        if (target.kind === 'canvas') {
            if (drag.kind === 'new-pod') made('pod', act((d) => addPod(d, undefined, selfLead)))
            else if (drag.kind === 'pod') act((d) => movePod(d, drag.id, undefined))
        } else if (target.kind === 'pod') {
            if (drag.kind === 'new-pod') made('pod', act((d) => addPod(d, target.id)))
            else if (drag.kind === 'new-position') made('position', act((d) => addPosition(d, target.id)))
            else if (drag.kind === 'member') made('position', act((d) => addPosition(d, target.id, { holder: drag.id })))
            else if (drag.kind === 'position') act((d) => (copy ? duplicatePosition(d, chart, drag.id, target.id) : movePosition(d, drag.id, target.id)))
            else act((d) => movePod(d, drag.id, target.id))
        } else if (drag.kind === 'member') {
            if (target.kind === 'position') act((d) => fillPosition(d, target.id, drag.id))
            else {
                // A folded row takes a member for its first open position, or grows by one when none is open.
                act((d) => {
                    const open = spaces.positionsIn(d, target.podId).find((p) => !p.lead && p.title === target.title && !p.holder)
                    return open ? fillPosition(d, open.id, drag.id) : addPosition(d, target.podId, { title: target.title, holder: drag.id })
                })
            }
        }
    }

    const holders = useMemo(() => roster.filter(canHoldPosition).sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.displayName.localeCompare(b.displayName)), [roster])
    const allPods = useMemo(() => [...draft.pods].sort((a, b) => a.name.localeCompare(b.name)), [draft.pods])
    /** The spaces a pod can be moved to: the ones this member is in, since a pod is put in a channel by its members. */
    const memberSpaces = useMemo(() => org.spaces.filter((s) => !s.archived).sort((a, b) => a.name.localeCompare(b.name)), [org.spaces])
    /** Where a position can go: an archived pod takes none. A pod can go under any pod. */
    const sortedPods = useMemo(() => allPods.filter((p) => !p.archived), [allPods])

    const positionMenu = (position: DraftPosition): React.ReactNode => {
        const madeWith = position.origin === 'made-with'
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`Options for ${position.title}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44" onCloseAutoFocus={menuClosed}>
                    <DropdownMenuItem onSelect={() => renameAfterMenu('position', position.id)}>Rename</DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>{position.holder ? 'Give to' : 'Fill with'}</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                            {holders.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No one to pick</DropdownMenuLabel>}
                            {holders.map((m) => (
                                <DropdownMenuItem key={m.id} disabled={m.id === position.holder} onSelect={() => act((d) => fillPosition(d, position.id, m.id))}>
                                    <span className="min-w-0 flex-1 truncate">{memberLabel(m)}</span>
                                    {m.kind === 'agent' && <span className="text-xs text-muted-foreground">Agent</span>}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {position.holder && <DropdownMenuItem onSelect={() => act((d) => emptyPosition(d, position.id))}>Empty</DropdownMenuItem>}
                    {!position.lead && <DropdownMenuItem onSelect={() => { const id = act((d) => makeLead(d, position.id)); if (id && selected === position.id) setSelected(id) }}>Make lead</DropdownMenuItem>}
                    <DropdownMenuSeparator />
                    {/* The lead a new pod is made with stays with its pod while it leads it; once another position leads, it moves like any other. */}
                    {!(madeWith && position.lead) && (
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-44 overflow-y-auto">
                                {sortedPods.filter((p) => p.id !== position.podId).map((p) => <DropdownMenuItem key={p.id} onSelect={() => act((d) => movePosition(d, position.id, p.id))}>#{p.name}</DropdownMenuItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    )}
                    <DropdownMenuItem onSelect={() => act((d) => duplicatePosition(d, chart, position.id))}>Duplicate</DropdownMenuItem>
                    <DropdownMenuItem disabled={position.lead} title={position.lead ? 'A pod keeps one lead: make another position its lead first' : undefined}
                        onSelect={() => act((d) => removePosition(d, position.id))}>
                        Remove
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    const podMenu = (pod: DraftPod): React.ReactNode => {
        const below = new Set(podsBelow(draft.pods, pod.id).map((p) => p.id))
        const top = pod.parent === undefined && !pod.parentHidden
        const own = ownsChannel(pod)
        // Another pod's channel: one it is not in already. A channel is shared with the pod, a new one included.
        const sharers = allPods.filter((p) => p.id !== pod.id && p.spaceId !== pod.spaceId && !p.archived)
        const channels = memberSpaces.filter((s) => s.id !== pod.spaceId)
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`Options for pod ${pod.name}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-48" onCloseAutoFocus={menuClosed}>
                    {!pod.archived && <>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('pod', pod.id)}>Rename</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('position', act((d) => addPosition(d, pod.id)))}>Add a position</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('pod', act((d) => addPod(d, pod.id)))}>Add a pod under it</DropdownMenuItem>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move under</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-44 overflow-y-auto">
                                <DropdownMenuItem disabled={top} onSelect={() => act((d) => movePod(d, pod.id, undefined))}>No pod: the top of the chart</DropdownMenuItem>
                                {allPods.filter((p) => p.id !== pod.id && !below.has(p.id)).map((p) => (
                                    <DropdownMenuItem key={p.id} disabled={p.id === pod.parent} onSelect={() => act((d) => movePod(d, pod.id, p.id))}>#{p.name}</DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSeparator />
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Share a channel with…</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                                {sharers.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No other pod</DropdownMenuLabel>}
                                {sharers.map((p) => (
                                    <DropdownMenuItem key={p.id} onSelect={() => act((d) => shareChannel(d, pod.id, p.id))}>
                                        <span className="min-w-0 flex-1 truncate">#{p.name}</span>
                                        {p.spaceName !== p.name && <span className="text-xs text-muted-foreground">in #{p.spaceName}</span>}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move to channel…</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                                {channels.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No other space you are in</DropdownMenuLabel>}
                                {channels.map((s) => <DropdownMenuItem key={s.id} onSelect={() => act((d) => moveToChannel(d, pod.id, s.id, facts))}>#{s.name}</DropdownMenuItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        {/* A channel the draft makes is set here; one that exists is changed in its settings. */}
                        {own && (
                            <DropdownMenuItem onSelect={() => act((d) => setPodVisibility(d, pod.id, pod.visibility === 'private' ? 'open' : 'private'))}>
                                {pod.visibility === 'private' ? 'Make its channel open' : 'Make its channel private'}
                            </DropdownMenuItem>
                        )}
                        {own && (
                            <DropdownMenuItem onSelect={() => act((d) => setPodAutonomous(d, pod.id, !pod.autonomous))}>
                                {pod.autonomous ? 'Make its channel regular' : 'Make its channel autonomous'}
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                    </>}
                    {/* An archived pod is not changed, but a pod can sit under it, and it can be taken off the chart. */}
                    {pod.archived && <DropdownMenuItem onSelect={() => renameAfterMenu('pod', act((d) => addPod(d, pod.id)))}>Add a pod under it</DropdownMenuItem>}
                    <DropdownMenuItem onSelect={() => act((d) => removePod(d, chart, pod.id))}>{pod.origin === 'chart' ? 'Take off the chart' : 'Remove'}</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    const edit: ChartEdit = {
        pending,
        problems: problemMarks,
        onDragStart: startDrag,
        onDragEnd: endDrag,
        accepts: (target) => accepts(dragging.current, target, archivedPods),
        onDrop: (target, copy) => {
            const drag = dragging.current
            dragging.current = null
            if (drag) drop(drag, target, copy)
        },
        renaming,
        onStartRename: (kind, id) => setRenaming({ kind, id }),
        onRename: (kind, id, value) => {
            setRenaming(null)
            if (value !== null) act((d) => (kind === 'pod' ? renamePod(d, id, value) : renamePosition(d, id, value)))
        },
        podMenu: (pod) => podMenu(pod as DraftPod),
        positionMenu: (position) => positionMenu(position as DraftPosition),
    }

    const loadTemplate = (id: spaces.ChartTemplateId): void => {
        if (!self.memberId) return
        const template = spaces.chartTemplate(id, self.memberId)
        const taken = new Set(draft.pods.map((p) => p.id))
        if (template.some((op) => op.op === 'create_pod' && taken.has(op.ref))) return toast('That template is already in this draft.', 'info')
        changeDraft(org.id, (history) => pushHistory(history, [...history.ops, ...template]))
    }

    const position = selected ? draft.positions.find((p) => p.id === selected) : undefined
    const spec = position?.manualSpec
    const count = spaces.describeChartOps(ops)
    // With nothing drafted there is nothing to be refused yet: a member who can change no pod at all is told from the start that they propose.
    const canApply = blockers.length === 0 && (ops.length > 0 || canChangeChart(chart, self))
    const shareable = useMemo(() => org.spaces.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })), [org.spaces])

    return (
        <>
            <div className="flex min-h-0 flex-1">
                <ChartPalette orgId={org.id} members={roster} onDragStart={startDrag} onDragEnd={endDrag}
                    onAddPod={() => { const id = act((d) => addPod(d, undefined, selfLead)); if (id) setRenaming({ kind: 'pod', id }) }}
                    onTemplate={loadTemplate} onOpenAgents={onOpenAgents} />
                {draft.pods.length === 0 ? (
                    <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground"
                        onDragOver={(event) => { if (accepts(dragging.current, { kind: 'canvas' })) event.preventDefault() }}
                        onDrop={(event) => { event.preventDefault(); edit.onDrop({ kind: 'canvas' }, false) }}>
                        <p className="font-medium text-foreground">An empty chart</p>
                        <p className="max-w-sm">Drag the Pod block here for a first pod, or start from a template. Nothing is sent until you apply the draft.</p>
                    </div>
                ) : (
                    <ChartCanvas orgId={org.id} chart={draft} members={members} filter={filter} selected={selected} edit={edit}
                        onOpenPosition={setSelected} onOpenPod={() => {}} viewport={viewport} onZoom={onZoom} />
                )}
                {position && (
                    <ChartPositionPanel key={position.id} orgId={org.id} chart={draft} position={position} members={members} selfId={org.memberId}
                        canReadTasks={position.origin === 'chart'}
                        {...(spec && 'content' in spec ? { draftManual: spec } : {})}
                        onClose={() => setSelected(undefined)} onOpenPosition={setSelected} onOpenSpace={(spaceId) => onOpenSpace(spaceId)}
                        onOpenFile={(spaceId, assetId) => onOpenSpace(spaceId, { kind: 'file', assetId })}
                        onOpenTask={(spaceId, taskId) => onOpenSpace(spaceId, { kind: 'tasks', taskId })} />
                )}
            </div>

            <footer aria-label="Draft" role="region" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-background px-4 py-2.5">
                <span className="rounded bg-[var(--stream-you-wash)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--stream-you-ink)]">Draft</span>
                <span data-draft-count className="text-sm font-medium">{ops.length === 0 ? 'No changes yet' : count}</span>
                {session.proposal && <span className="text-xs text-muted-foreground">from {members.get(session.proposal.by.memberId) ? memberLabel(members.get(session.proposal.by.memberId)!) : 'a member'}’s proposal</span>}
                {problems.length > 0 && <button type="button" data-draft-problems onClick={() => setReviewing(true)} className="text-xs font-medium text-[var(--stream-alert)] hover:underline">{problems.length} {problems.length === 1 ? 'problem' : 'problems'}</button>}
                <span className="text-xs text-muted-foreground">Nothing is sent until you {canApply ? 'apply' : 'propose'} it.</span>
                <span className="min-w-0 flex-1" />
                <Button variant="ghost" size="icon-sm" aria-label="Undo" title="Undo" disabled={session.history.past.length === 0} onClick={undo}><Undo2 className="size-3.5" /></Button>
                <Button variant="ghost" size="icon-sm" aria-label="Redo" title="Redo" disabled={session.history.future.length === 0} onClick={redo}><Redo2 className="size-3.5" /></Button>
                <Button variant="outline" size="sm" onClick={() => (ops.length === 0 && !session.proposal ? endDraft(org.id) : setDiscarding(true))}>Discard</Button>
                <Button size="sm" disabled={ops.length === 0} onClick={() => setReviewing(true)}>{canApply ? 'Review and apply' : 'Review and propose'}</Button>
            </footer>

            {reviewing && (
                <ChartReviewDialog orgId={org.id} chart={chart} draft={draft} ops={ops} problems={problems} blockers={blockers} members={members} selfId={org.memberId} shareable={shareable}
                    {...(session.proposal ? { proposal: session.proposal } : {})}
                    onJoin={async (spaceId) => {
                        await invokeSpace('spaces:joinSpace', { orgId: org.id, spaceId })
                        refreshMembers(org.id, spaceId, { force: true })
                        // The listing is what says this member is in the space: the problem goes when it comes back.
                        await refreshSpacesOrgs()
                    }}
                    onClose={() => setReviewing(false)}
                    onApplied={() => {
                        // Its card says so at once; the `chart_proposal` event says the same when it arrives.
                        if (session.proposal && self.memberId) noteChartProposal(org.id, { ...session.proposal, state: 'applied', decidedBy: { memberId: self.memberId, actingMode: 'direct' }, decidedAt: new Date().toISOString() })
                        endDraft(org.id)
                        toast(`Applied: ${count}`, 'success')
                        // New pods are new spaces, and holders were added to others.
                        void refreshSpacesOrgs()
                    }}
                    onProposed={(spaceId) => {
                        endDraft(org.id)
                        toast(`Proposed in #${shareable.find((s) => s.id === spaceId)?.name ?? 'the space'}`, 'success')
                        onOpenSpace(spaceId)
                    }} />
            )}

            <AlertDialog open={discarding} onOpenChange={setDiscarding}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {ops.length === 0 ? 'The proposal stays open on its card.' : `${count[0]!.toUpperCase()}${count.slice(1)} will be dropped. Nothing was sent, so the chart stays as it is${session.proposal ? ', and the proposal stays open on its card' : ''}.`}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Keep drafting</AlertDialogCancel>
                        <AlertDialogAction onClick={() => endDraft(org.id)}>Discard</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </>
    )
}
