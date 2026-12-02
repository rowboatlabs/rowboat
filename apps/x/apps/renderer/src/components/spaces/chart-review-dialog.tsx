import { useMemo, useState } from 'react'
import { Loader2, TriangleAlert } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useSpaceRosters } from '@/hooks/use-space-members'
import { applyChart } from '@/lib/spaces-chart'
import { reviewDraft, touchedPods, type DraftChart, type DraftProblem } from '@/lib/spaces-chart-draft'
import { invokeSpace } from '@/lib/spaces-invoke'

// The last look before a draft is sent (2026-12-01, "pods, org charts and
// tasks"): what the batch will do, in plain words, worked out from the chart
// and the draft (`reviewDraft`), then Apply, or Propose for a member Harbor
// would refuse.
//
// The app lists the problems it can see, but Harbor is the judge: a batch
// the app finds nothing wrong with can still be refused for what only Harbor
// knows, and then its own sentence is shown here and the draft is kept, so
// nothing the person drafted is lost to a refusal.

type Member = spaces.Member

export function ChartReviewDialog({ orgId, chart, draft, ops, problems, blockers, proposal, members, selfId, shareable, onJoin, onClose, onApplied, onProposed }: {
    orgId: string
    chart: spaces.Chart
    draft: DraftChart
    ops: spaces.ChartOp[]
    problems: readonly DraftProblem[]
    /** Why this member cannot apply the draft themselves; empty when they can. */
    blockers: readonly string[]
    /** The proposal the draft was opened from, marked applied with it. */
    proposal?: spaces.ChartProposal
    members: ReadonlyMap<string, Member>
    selfId: string | undefined
    /** The spaces this member can propose in: the ones they are in. */
    shareable: ReadonlyArray<Pick<spaces.Space, 'id' | 'name'>>
    /** Joins an open pod's space, for a problem that asks it; throws with Harbor's words when it cannot. */
    onJoin: (spaceId: string) => Promise<void>
    onClose: () => void
    onApplied: (applied: spaces.SpacesChartApplied) => void
    onProposed: (spaceId: string) => void
}) {
    const canApply = blockers.length === 0
    // Whether a member is already in a space is known for the spaces whose rosters the app has: the channels, existing
    // ones, of the pods the draft puts someone in, or moves (2026-12-02: a pod's channel, never the pod's id).
    const touched = useMemo(() => {
        const was = new Map(chart.positions.map((p) => [p.id, p]))
        const channel = new Map(draft.pods.map((p) => [p.id, p.spaceId]))
        const ids = new Set<string>()
        const add = (spaceId: string | undefined): void => { if (spaceId && !spaceId.startsWith('new:')) ids.add(spaceId) }
        for (const position of draft.positions) {
            const before = was.get(position.id)
            if (position.holder && (!before || before.holder !== position.holder || before.podId !== position.podId)) add(channel.get(position.podId))
        }
        for (const pod of draft.pods) if (pod.parent || chart.pods.some((p) => p.id === pod.id && p.spaceId !== pod.spaceId)) add(pod.spaceId)
        return [...ids].sort()
    }, [chart, draft])
    const rosters = useSpaceRosters(orgId, touched)
    const sections = useMemo(() => reviewDraft(chart, draft, {
        members, selfId, applies: canApply,
        inSpace: (spaceId, memberId) => {
            const roster = rosters.get(spaceId)
            return roster && roster.length > 0 ? roster.some((m) => m.id === memberId) : undefined
        },
    }), [chart, draft, members, selfId, rosters, canApply])

    const [busy, setBusy] = useState(false)
    const [refused, setRefused] = useState<string | null>(null)
    const [joining, setJoining] = useState<string | null>(null)
    const join = async (spaceId: string): Promise<void> => {
        setJoining(spaceId)
        setRefused(null)
        try {
            await onJoin(spaceId)
        } catch (err) {
            setRefused(err instanceof Error ? err.message : 'Could not join the space')
        } finally {
            setJoining(null)
        }
    }
    // A proposal is a card in a space (2026-12-02: a pod's channel, never the pod): the one it came from, else the channel
    // of the first pod the draft changes that this member is in, else the first space they are in.
    const [spaceId, setSpaceId] = useState<string>(() => {
        if (proposal && shareable.some((s) => s.id === proposal.spaceId)) return proposal.spaceId
        const mine = new Set(shareable.map((s) => s.id))
        const changed = [...touchedPods(chart, draft)].map((id) => chart.pods.find((p) => p.id === id)?.spaceId).find((id) => id !== undefined && mine.has(id))
        return changed ?? shareable[0]?.id ?? ''
    })
    const [note, setNote] = useState('')

    const apply = async (): Promise<void> => {
        setBusy(true)
        setRefused(null)
        try {
            onApplied(await applyChart(orgId, ops, proposal ? { spaceId: proposal.spaceId, id: proposal.id } : undefined))
        } catch (err) {
            setRefused(err instanceof Error ? err.message : 'Could not change the org chart')
        } finally {
            setBusy(false)
        }
    }
    const propose = async (): Promise<void> => {
        if (!spaceId) return
        setBusy(true)
        setRefused(null)
        try {
            await invokeSpace('spaces:proposeChart', { orgId, spaceId, ops, ...(note.trim() ? { note: note.trim() } : {}) })
            onProposed(spaceId)
        } catch (err) {
            setRefused(err instanceof Error ? err.message : 'Could not propose the change')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="flex max-h-[88vh] flex-col gap-0 p-0 sm:max-w-2xl">
                <DialogHeader className="shrink-0 border-b border-border px-6 pb-4 pt-6">
                    <DialogTitle>{canApply ? 'Review and apply' : 'Review and propose'}</DialogTitle>
                    <DialogDescription>
                        <span data-review-summary className="font-medium text-foreground">{spaces.describeChartOps(ops)}.</span>{' '}
                        {canApply ? 'It is applied all at once, or not at all.' : 'Nothing on the chart changes until a person who manages these pods applies it.'}
                    </DialogDescription>
                </DialogHeader>

                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                    {problems.length > 0 && (
                        <section aria-label="Problems" className="mb-4 rounded-lg border border-[color-mix(in_srgb,var(--stream-alert)_35%,transparent)] bg-[color-mix(in_srgb,var(--stream-alert)_6%,transparent)] px-3.5 py-3">
                            <h3 className="flex items-center gap-1.5 text-[13px] font-semibold"><TriangleAlert aria-hidden="true" className="size-3.5 text-[var(--stream-alert)]" />{problems.length === 1 ? 'One thing to fix first' : `${problems.length} things to fix first`}</h3>
                            <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-[13px]">
                                {problems.map((problem, at) => (
                                    <li key={at}>
                                        {problem.text}
                                        {/* A pod that is open is one click from being changeable: joining it is the fix. */}
                                        {problem.join && (
                                            <Button type="button" variant="outline" size="xs" className="ml-2 align-middle" disabled={joining !== null || busy} onClick={() => void join(problem.join!.spaceId)}>
                                                {joining === problem.join.spaceId && <Loader2 className="size-3 animate-spin" />}Join #{problem.join.name}
                                            </Button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                            <p className="mt-2 text-xs text-muted-foreground">Harbor refuses this as it stands. You can still send it and read its answer.</p>
                        </section>
                    )}
                    {sections.length === 0 && <p className="text-sm text-muted-foreground">This draft changes nothing yet.</p>}
                    {sections.map((section) => (
                        <section key={section.title} aria-label={section.title} className="mb-4 last:mb-0">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{section.title}</h3>
                            <ul className="mt-1.5 flex flex-col gap-1 text-[13.5px] leading-snug">{section.lines.map((line, at) => <li key={at} className="[overflow-wrap:anywhere]">{line}</li>)}</ul>
                        </section>
                    ))}

                    {!canApply && (
                        <section aria-label="Propose" className="mt-5 rounded-lg border border-border bg-muted/40 px-3.5 py-3">
                            <h3 className="text-[13px] font-semibold">You can propose this, not apply it</h3>
                            <ul className="mt-1 flex flex-col gap-0.5 text-[13px] text-muted-foreground">{blockers.map((why) => <li key={why}>{why}</li>)}</ul>
                            <div className="mt-3 flex flex-col gap-2.5">
                                <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                                    Post the proposal in
                                    <Select value={spaceId} onValueChange={setSpaceId}>
                                        <SelectTrigger aria-label="Post the proposal in" className="h-9 w-full text-sm font-normal text-foreground"><SelectValue placeholder="Pick a space" /></SelectTrigger>
                                        <SelectContent>{shareable.map((space) => <SelectItem key={space.id} value={space.id}>#{space.name}</SelectItem>)}</SelectContent>
                                    </Select>
                                </label>
                                <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
                                    A note for whoever applies it
                                    <Textarea aria-label="A note for whoever applies it" value={note} maxLength={2000} rows={2} placeholder="Why this change" className="text-sm font-normal text-foreground" onChange={(event) => setNote(event.target.value)} />
                                </label>
                            </div>
                        </section>
                    )}
                </div>

                <div className="shrink-0 border-t border-border px-6 py-4">
                    {refused && <p role="alert" className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-[13px] text-destructive [overflow-wrap:anywhere]">{refused}<span className="mt-0.5 block text-xs text-muted-foreground">Nothing was changed. Your draft is as you left it.</span></p>}
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>Back to the draft</Button>
                        {canApply
                            ? <Button type="button" size="sm" disabled={busy || ops.length === 0} onClick={() => void apply()}>{busy && <Loader2 className="size-3.5 animate-spin" />}Apply</Button>
                            : <Button type="button" size="sm" disabled={busy || ops.length === 0 || !spaceId} onClick={() => void propose()}>{busy && <Loader2 className="size-3.5 animate-spin" />}Propose</Button>}
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    )
}
