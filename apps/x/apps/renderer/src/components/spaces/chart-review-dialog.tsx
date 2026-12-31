import { useMemo, useState } from 'react'
import { TriangleAlert } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Textarea } from '@/components/kit/textarea'
import { useSpaceRosters } from '@/hooks/use-space-members'
import { applyChart } from '@/lib/spaces-chart'
import { changedIn, reviewDraft, type DraftChart, type DraftProblem } from '@/lib/spaces-chart-draft'
import { invokeSpace } from '@/lib/spaces-invoke'
import { SectionTitle, Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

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
    /** Joins an open channel, for a problem that asks it; throws with Harbor's words when it cannot. */
    onJoin: (spaceId: string) => Promise<void>
    onClose: () => void
    onApplied: (applied: spaces.SpacesChartApplied) => void
    onProposed: (spaceId: string) => void
}) {
    const canApply = blockers.length === 0
    // Whether a member is already in a space is known for the spaces whose rosters the app has: the existing channels
    // the draft puts a holder in, and those of the teams it names or moves (2026-12-02: a position's channel is worked out).
    const touched = useMemo(() => {
        const was = new Map(chart.positions.map((p) => [p.id, p]))
        const ids = new Set<string>()
        const add = (spaceId: string | undefined): void => { if (spaceId && !spaceId.startsWith('new:')) ids.add(spaceId) }
        for (const position of draft.positions) {
            const before = was.get(position.id)
            if (position.holder && (!before || before.holder !== position.holder || before.spaceId !== position.spaceId)) add(position.spaceId)
        }
        for (const team of draft.teams) if (!chart.teams.some((t) => t.id === team.id && t.spaceId === team.spaceId)) add(team.spaceId)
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
    const { t } = useI18n()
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
    // A proposal is a card in a space: the one it came from, else the channel of the first position the draft
    // changes that this member is in, else the first space they are in.
    const [spaceId, setSpaceId] = useState<string>(() => {
        if (proposal && shareable.some((s) => s.id === proposal.spaceId)) return proposal.spaceId
        const mine = new Set(shareable.map((s) => s.id))
        const changed = [...changedIn(chart, draft).positions].map((id) => chart.positions.find((p) => p.id === id)?.spaceId ?? draft.positions.find((p) => p.id === id)?.spaceId).find((id) => id !== undefined && mine.has(id))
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
            <DialogContent size="2xl" className="flex max-h-[88vh] flex-col gap-0 p-0">
                <DialogHeader className="shrink-0 border-b border-border px-6 pb-4 pt-6">
                    <DialogTitle>{canApply ? t('chart.reviewAndApply') : t('chart.reviewAndPropose')}</DialogTitle>
                    <DialogDescription>
                        <span data-review-summary className="font-medium text-foreground">{spaces.describeChartOps(ops)}.</span>{' '}
                        {canApply ? 'It is applied all at once, or not at all.' : 'Nothing on the chart changes until a person above these positions applies it.'}
                    </DialogDescription>
                </DialogHeader>

                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
                    {problems.length > 0 && (
                        <Card asChild tone="danger" size="sm">
                            <section aria-label={t('chart.problemsAria')} className="mb-4">
                                <SectionTitle as="h3" size="sm" className="flex items-center gap-1.5"><TriangleAlert aria-hidden="true" className="size-3.5 text-destructive" />{problems.length === 1 ? t('chart.fixFirstOne') : t('chart.fixFirstMany', { count: problems.length })}</SectionTitle>
                                <ul className="mt-1.5 flex list-disc flex-col gap-1 pl-5 text-sm">
                                    {problems.map((problem, at) => (
                                        <li key={at}>
                                            {problem.text}
                                            {/* A channel that is open is one click away: joining it is the fix. */}
                                            {problem.join && (
                                                <Button type="button" variant="outline" size="xs" className="ml-2 align-middle" disabled={joining !== null || busy} onClick={() => void join(problem.join!.spaceId)}>
                                                    {joining === problem.join.spaceId && <Spinner size="xs" />}{t('chart.joinSpace', { name: problem.join.name })}
                                                </Button>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                                <p className="mt-2 text-sm text-muted-foreground">{t('chart.harborRefusesHint')}</p>
                            </section>
                        </Card>
                    )}
                    {sections.length === 0 && <p className="text-base text-muted-foreground">{t('chart.draftChangesNothing')}</p>}
                    {sections.map((section) => (
                        <section key={section.title} aria-label={section.title} className="mb-4 last:mb-0">
                            <SectionTitle as="h3" size="label">{section.title}</SectionTitle>
                            <ul className="mt-1.5 flex flex-col gap-1 text-sm leading-snug">{section.lines.map((line, at) => <li key={at} className="[overflow-wrap:anywhere]">{line}</li>)}</ul>
                        </section>
                    ))}

                    {!canApply && (
                        <Card asChild variant="soft" size="sm">
                            <section aria-label={t('chart.propose')} className="mt-5">
                                <SectionTitle as="h3" size="sm">{t('chart.canProposeNotApply')}</SectionTitle>
                                <ul className="mt-1 flex flex-col gap-0.5 text-sm text-muted-foreground">{blockers.map((why) => <li key={why}>{why}</li>)}</ul>
                                <div className="mt-3 flex flex-col gap-2.5">
                                    <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                                        Post the proposal in
                                        <Select value={spaceId} onValueChange={setSpaceId}>
                                            <SelectTrigger aria-label={t('chart.postProposalIn')} size="lg" className="w-full"><SelectValue placeholder={t('chart.pickSpace')} /></SelectTrigger>
                                            <SelectContent>{shareable.map((space) => <SelectItem key={space.id} value={space.id}>#{space.name}</SelectItem>)}</SelectContent>
                                        </Select>
                                    </label>
                                    <label className="flex flex-col gap-1 text-sm font-medium text-muted-foreground">
                                        A note for whoever applies it
                                        <Textarea aria-label={t('chart.noteForApplier')} value={note} maxLength={2000} rows={2} placeholder={t('chart.whyThisChange')} onChange={(event) => setNote(event.target.value)} />
                                    </label>
                                </div>
                            </section>
                        </Card>
                    )}
                </div>

                <div className="shrink-0 border-t border-border px-6 py-4">
                    {refused && <Card asChild tone="danger" size="sm"><p role="alert" className="mb-3 text-sm text-destructive [overflow-wrap:anywhere]">{refused}<span className="mt-0.5 block text-sm text-muted-foreground">{t('chart.nothingChangedDraftIntact')}</span></p></Card>}
                    <DialogFooter className="gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>{t('chart.backToDraft')}</Button>
                        {canApply
                            ? <Button type="button" size="sm" disabled={busy || ops.length === 0} onClick={() => void apply()}>{busy && <Spinner size="sm" />}{t('filesTab.apply')}</Button>
                            : <Button type="button" size="sm" disabled={busy || ops.length === 0 || !spaceId} onClick={() => void propose()}>{busy && <Spinner size="sm" />}{t('chart.propose')}</Button>}
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    )
}
