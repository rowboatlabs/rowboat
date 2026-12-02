import { useCallback, useEffect, useMemo, useState, type Ref } from 'react'
import { Redo2, Undo2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { ChartCanvas, type ChartFilter, type ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { useChartEditing } from '@/components/spaces/chart-edit'
import { ChartPalette } from '@/components/spaces/chart-palette'
import { ChartPositionPanel } from '@/components/spaces/chart-position-panel'
import { ChartReviewDialog } from '@/components/spaces/chart-review-dialog'
import { refreshMembers } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { canChangeChart } from '@/lib/spaces-chart'
import {
    applyBlockers, applyChartOps, changeDraft, diffChartOps, draftProblems, endDraft, pendingIn, pushHistory, redoHistory, undoHistory,
    type DraftChart, type DraftSession, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
import { noteChartProposal } from '@/lib/spaces-chart-proposals'
import { invokeSpace } from '@/lib/spaces-invoke'
import { memberLabel } from '@/lib/spaces-direct'
import type { RailSelection } from '@/lib/spaces-selection'
import { toast } from '@/lib/toast'

export { accepts } from '@/components/spaces/chart-edit'

// The chart as a draft (2026-12-01, "pods, org charts and tasks"). Plan
// changes (called Edit chart until 2026-12-02, when everyday edits moved onto
// the chart itself: chart-live.tsx) turns the page into this, for a big reorg
// or a template: the same canvas, with a palette beside it and a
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
    const [selected, setSelected] = useState<string | undefined>(undefined)
    const [reviewing, setReviewing] = useState(false)
    const [discarding, setDiscarding] = useState(false)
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

    const { edit, startDrag, endDrag, addTopPod, dropOnCanvas, accepting } = useChartEditing({
        org, base: chart, draft, roster, members, self, facts, pending, problems: problemMarks, selected, setSelected, act,
    })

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
                    onAddPod={addTopPod}
                    onTemplate={loadTemplate} onOpenAgents={onOpenAgents} />
                {draft.pods.length === 0 ? (
                    <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-muted-foreground"
                        onDragOver={(event) => { if (accepting({ kind: 'canvas' })) event.preventDefault() }}
                        onDrop={(event) => { event.preventDefault(); dropOnCanvas() }}>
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
