import { useCallback, useMemo, useState, type ReactNode, type Ref } from 'react'
import { Loader2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ChartCanvas, ChartViewport, type ChartFilter, type ChartViewportHandle } from '@/components/spaces/chart-canvas'
import { useChartEditing } from '@/components/spaces/chart-edit'
import { ChartPalette } from '@/components/spaces/chart-palette'
import { ChartReviewDialog } from '@/components/spaces/chart-review-dialog'
import { refreshMembers } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { applyChart, refreshChart } from '@/lib/spaces-chart'
import {
    applyBlockers, applyChartOps, diffChartOps, draftProblems, inverseChartOps, isBigChange, pendingIn, renamePosition, reviewDraft, startDraft,
    type DraftChart, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
import { invokeSpace } from '@/lib/spaces-invoke'
import { toast } from '@/lib/toast'

// The chart, edited in place (2026-12-02, Arjun: make the org chart editable
// in place; a tree of positions with named teams the same day). The draft's
// gestures (chart-edit.tsx) work on the chart itself: a member dropped on a
// position fills it, dropped under one is a new report, a title is typed
// where it stands, and each box has its ⋯ menu. A gesture is
// applied at once, as ONE batch (`applyChart`), worked out the draft's way:
// the gesture on a draft of the chart as it stands, diffed into changes.
//
// - A small act applies at once and says so with Undo, which sends the batch
//   that puts back what it touched (`inverseChartOps`, against the chart as it
//   came back, where what the gesture made has its id).
// - A big act asks first, in a few sentences from the review's own
//   (`reviewDraft`): removing a position, moving one (with everything under
//   it), moving a team to another channel, and taking a team's name off
//   (`isBigChange`). Each moves people, manuals or tasks between channels,
//   which Undo does not move back.
// - A position the gesture makes has its title typed first: the batch is sent
//   when the title is, and Escape sends nothing.
// - Harbor's refusal is shown in its own words and the chart is read again.
// - A member Harbor would not take the change from (`applyBlockers`) is
//   offered the propose dialog with that one change in it instead.
//
// Plan changes (chart-draft.tsx) stays for a reorg of many changes and for
// templates: nothing there is sent until it is applied.

type Member = spaces.Member

/** How long the notice with Undo stays. */
const UNDO_MS = 10_000

/** What the confirm asks, from the first big change in the batch: "Remove SDR?". */
function confirmWords(chart: spaces.Chart, draft: DraftChart, ops: readonly spaces.ChartOp[]): { title: string; action: string } {
    const title = (id: string): string => chart.positions.find((p) => p.id === id)?.title ?? draft.positions.find((p) => p.id === id)?.title ?? 'the position'
    const team = (id: string): string => chart.teams.find((t) => t.id === id)?.name ?? draft.teams.find((t) => t.id === id)?.name ?? 'the team'
    for (const op of ops) {
        if (op.op === 'remove_position') return { title: `Remove ${title(op.position)}?`, action: 'Remove' }
        if (op.op === 'update_position' && op.reportsTo !== undefined) return { title: op.reportsTo === null ? `Move ${title(op.position)} to the top of the chart?` : `Move ${title(op.position)} under ${title(op.reportsTo)}?`, action: 'Move' }
        if (op.op === 'update_team' && op.space !== undefined) return { title: `Move ${team(op.team)} to #${draft.teams.find((t) => t.id === op.team)?.spaceName ?? 'another channel'}?`, action: 'Move' }
        if (op.op === 'unname_team') return { title: `Take the name ${team(op.team)} off?`, action: 'Take the name off' }
    }
    return { title: 'Apply this change?', action: 'Apply' }
}

/** A change waiting for a yes, or for a proposal. */
interface Held {
    draft: DraftChart
    ops: spaces.ChartOp[]
}

export function ChartLive({ org, chart, roster, members, self, palette, filter, selected, onSelect, viewport, onZoom, onOpenChannel, onOpenAgents, panel, empty }: {
    org: OrgWithSpaces
    chart: spaces.Chart
    roster: readonly Member[]
    members: ReadonlyMap<string, Member>
    self: { memberId: string | undefined; admin: boolean }
    /** The palette of blocks, people and agents: for a member who can change the chart. Anyone may still use a box's menu, and propose. */
    palette: boolean
    filter: ChartFilter
    selected: string | undefined
    onSelect: (positionId: string | undefined) => void
    viewport?: Ref<ChartViewportHandle>
    onZoom?: (scale: number) => void
    onOpenChannel: (spaceId: string) => void
    onOpenAgents?: () => void
    /** The position's panel, beside the canvas. */
    panel?: ReactNode
    /** What an empty chart says, and offers. */
    empty?: ReactNode
}) {
    const facts = useMemo<SpaceFacts>(() => new Map(org.spaces.map((s) => [s.id, { name: s.name, visibility: s.visibility ?? 'private', archived: s.archived === true, autonomous: s.autonomous === true, ...(s.dri ? { dri: s.dri } : {}) }])), [org.spaces])
    /** A box being made, whose name is being typed: drawn, and not sent until it is named. */
    const [staged, setStaged] = useState<spaces.ChartOp[] | null>(null)
    const [confirming, setConfirming] = useState<Held | null>(null)
    const [proposing, setProposing] = useState<Held | null>(null)
    const [busy, setBusy] = useState(false)
    const draft = useMemo(() => applyChartOps(chart, staged ?? [], facts).draft, [chart, staged, facts])
    const pending = useMemo(() => pendingIn(chart, draft), [chart, draft])
    const noProblems = useMemo(() => ({ positions: new Set<string>(), teams: new Set<string>() }), [])
    const shareable = useMemo(() => org.spaces.filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name })), [org.spaces])

    /** Put back what a batch touched. Harbor may refuse that too: its words are shown, and the chart read again. */
    const undo = useCallback(async (before: spaces.Chart, gesture: DraftChart, applied: spaces.SpacesChartApplied): Promise<void> => {
        const ops = inverseChartOps({ before, draft: gesture, after: applied.chart, created: applied.created })
        if (ops.length === 0) return
        try {
            await applyChart(org.id, ops)
            toast('Undone', 'success')
            void refreshSpacesOrgs()
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not undo that', 'error')
            void refreshChart(org.id)
        }
    }, [org.id])

    const send = useCallback(async (next: DraftChart, ops: spaces.ChartOp[]): Promise<boolean> => {
        const before = chart
        try {
            const applied = await applyChart(org.id, ops)
            const said = spaces.describeChartOps(ops)
            toast(`${said[0]!.toUpperCase()}${said.slice(1)} applied`, 'success', UNDO_MS, { label: 'Undo', onClick: () => void undo(before, next, applied) })
            // A new team is a new space, and holders join channels: the listing learns them.
            void refreshSpacesOrgs()
            return true
        } catch (err) {
            // Harbor's own words, and the chart as Harbor has it.
            toast(err instanceof Error ? err.message : 'Could not change the org chart', 'error')
            void refreshChart(org.id)
            return false
        }
    }, [chart, org.id, undo])

    /** The chart after a gesture: sent, asked about first, or proposed. */
    const commit = useCallback((next: DraftChart): void => {
        setStaged(null)
        const ops = diffChartOps(chart, next)
        if (ops.length === 0) return
        if (applyBlockers(chart, next, self).length > 0) return setProposing({ draft: next, ops })
        if (isBigChange(ops)) return setConfirming({ draft: next, ops })
        void send(next, ops)
    }, [chart, self, send])

    const act = useCallback((gesture: (draft: DraftChart) => Gesture): string | undefined => {
        const result = gesture(draft)
        if ('refused' in result) {
            if (result.refused) toast(result.refused, 'info')
            return undefined
        }
        if (result.note) toast(result.note, 'info')
        commit(result.draft)
        return result.id
    }, [draft, commit])

    /** A box made: drawn, with its name to type, and sent once it has one. */
    const create = useCallback((gesture: (draft: DraftChart) => Gesture): string | undefined => {
        const result = gesture(draft)
        if ('refused' in result) {
            if (result.refused) toast(result.refused, 'info')
            return undefined
        }
        setStaged(diffChartOps(chart, result.draft))
        return result.id
    }, [draft, chart])

    const finishRename = (id: string, value: string | null): void => {
        if (staged) {
            // Escape: the box was never made.
            if (value === null) return setStaged(null)
            const named = renamePosition(draft, id, value)
            return commit('refused' in named ? draft : named.draft)
        }
        if (value !== null) act((d) => renamePosition(d, id, value))
    }

    const { edit, startDrag, endDrag, addRoot, dropOnCanvas, accepting, dialogs } = useChartEditing({
        org, base: chart, draft, roster, members, self, facts, pending, problems: noProblems, act, create, finishRename, inPlace: true,
    })

    const sentences = useMemo(() => (confirming ? reviewDraft(chart, confirming.draft, { members, selfId: self.memberId }).flatMap((s) => s.lines) : []), [confirming, chart, members, self.memberId])
    const words = confirming ? confirmWords(chart, confirming.draft, confirming.ops) : null

    return (
        <div className="flex min-h-0 flex-1">
            {/* A template is a plan, opened as a draft to read before anything is made (2026-12-03: offered beside the blocks, not as the empty chart's only way in). */}
            {palette && <ChartPalette orgId={org.id} members={roster} onDragStart={startDrag} onDragEnd={endDrag} onAddRoot={addRoot} onOpenAgents={onOpenAgents}
                onTemplate={(id) => { if (self.memberId) startDraft(org.id, spaces.chartTemplate(id, self.memberId)) }} />}
            {draft.positions.length === 0 ? (
                // An empty chart is the canvas itself (Arjun, 2026-12-03: "it should just show the canvas directly"): a person or the
                // Position block dropped anywhere on it is the first position, at the top. What it says sits quietly in the middle.
                <ChartViewport aria-label="Org chart canvas" role="group" className="flex"
                    onDragOver={(event) => { if (accepting({ kind: 'canvas' })) event.preventDefault() }}
                    onDrop={(event) => { event.preventDefault(); dropOnCanvas() }}>
                    <div data-chart-empty className="pointer-events-none flex w-[28rem] max-w-full flex-col items-center gap-1 p-10 text-center text-sm text-muted-foreground">{empty}</div>
                </ChartViewport>
            ) : (
                <ChartCanvas orgId={org.id} chart={draft} members={members} filter={filter} selected={selected} edit={edit}
                    onOpenPosition={onSelect} onOpenChannel={onOpenChannel} viewport={viewport} onZoom={onZoom} />
            )}
            {panel}
            {dialogs}

            {confirming && words && (
                <Dialog open onOpenChange={(open) => { if (!open && !busy) setConfirming(null) }}>
                    <DialogContent data-chart-confirm className="sm:max-w-lg">
                        <DialogHeader>
                            <DialogTitle>{words.title}</DialogTitle>
                            <DialogDescription>It is applied at once. Undo puts the chart back, but not who joined a channel, a manual copied or a task moved.</DialogDescription>
                        </DialogHeader>
                        <ul className="flex flex-col gap-1 text-[13.5px] leading-snug">{sentences.map((line, at) => <li key={at} className="[overflow-wrap:anywhere]">{line}</li>)}</ul>
                        <DialogFooter className="gap-2">
                            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
                            <Button type="button" size="sm" disabled={busy} onClick={async () => {
                                setBusy(true)
                                await send(confirming.draft, confirming.ops)
                                setBusy(false)
                                setConfirming(null)
                            }}>{busy && <Loader2 className="size-3.5 animate-spin" />}{words.action}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}

            {proposing && (
                <ChartReviewDialog orgId={org.id} chart={chart} draft={proposing.draft} ops={proposing.ops}
                    problems={draftProblems(chart, proposing.draft, members)} blockers={applyBlockers(chart, proposing.draft, self)}
                    members={members} selfId={self.memberId} shareable={shareable}
                    onJoin={async (spaceId) => {
                        await invokeSpace('spaces:joinSpace', { orgId: org.id, spaceId })
                        refreshMembers(org.id, spaceId, { force: true })
                        await refreshSpacesOrgs()
                    }}
                    onClose={() => setProposing(null)}
                    onApplied={() => setProposing(null)}
                    onProposed={(spaceId) => {
                        setProposing(null)
                        toast(`Proposed in #${shareable.find((s) => s.id === spaceId)?.name ?? 'the space'}`, 'success')
                    }} />
            )}
        </div>
    )
}
