import { useState } from 'react'
import { Check, Network, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { useSpaceAccess } from '@/lib/spaces-access'
import { getDraftSession, startDraft } from '@/lib/spaces-chart-draft'
import { dismissChartProposal, useChartProposal } from '@/lib/spaces-chart-proposals'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { getIntlLocale, useI18n } from '@/i18n'

// The card on a chart proposal's message (2026-12-01, "pods, org charts and
// tasks"; harbor CONTRACT.md, The org chart: Proposing). A proposal is how a
// member who cannot change the chart asks for a change, and how an agent
// changes it at all, since applying is a person's act. The card replaces the
// message's body, which is Harbor's text for agents and older clients.
//
// Review opens the chart as a draft loaded with the proposal's changes: the
// person sees them drawn, adjusts them if they like, and what they apply is
// sent with the proposal's id, so this card then says Applied. Dismiss closes
// it without touching the chart. The card always shows the proposal as it
// stands: its state is folded from `chart_proposal` events.

const day = (iso: string): string => new Date(iso).toLocaleDateString(getIntlLocale(), { month: 'short', day: 'numeric' })

export function ChartProposalCard({ proposal: posted }: { proposal: spaces.ChartProposal }) {
    const refs = useSpaceRefs()
    const nav = useSpaceNav()
    const names = useMemberNames()
    const { writable } = useSpaceAccess()
    const proposal = useChartProposal(refs?.orgId, posted)
    const [busy, setBusy] = useState(false)
    const open = proposal.state === 'open'
    const by = proposal.decidedBy ? names.get(proposal.decidedBy.memberId) ?? proposal.decidedBy.memberId : undefined

    const { t } = useI18n()
    const review = (): void => {
        if (!refs?.orgId) return
        const current = getDraftSession(refs.orgId)
        // A draft with changes of its own is not thrown away for a card: the chart opens on it, and it is finished first.
        if (current && current.history.ops.length > 0 && current.proposal?.id !== proposal.id) toast(t('chart.draftAlreadyOpenToast'))
        else if (current?.proposal?.id !== proposal.id) startDraft(refs.orgId, proposal.ops, proposal)
        nav?.onOpenChart?.()
    }
    const dismiss = async (): Promise<void> => {
        if (!refs?.orgId || busy) return
        setBusy(true)
        try {
            await dismissChartProposal(refs.orgId, proposal)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('chart.dismissProposalFailed'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <Card variant="soft" size="sm" data-chart-proposal={proposal.id} data-state={proposal.state} className="mt-1 w-full max-w-md">
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-muted-foreground"><Network aria-hidden="true" className="size-3.5 shrink-0" />{t('chart.proposedChange')}</div>
                <Badge data-proposal-state variant={proposal.state === 'applied' ? 'success' : 'outline'} size="lg" pill>
                    {proposal.state === 'applied' ? <><Check aria-hidden="true" className="size-3" />{t('chart.stateApplied')}</> : proposal.state === 'dismissed' ? <><X aria-hidden="true" className="size-3" />{t('chart.stateDismissed')}</> : <><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{t('tasks.statusOpen')}</>}
                </Badge>
            </div>
            <div data-proposal-summary className={cn('mt-1 text-base font-semibold leading-snug first-letter:uppercase', !open && 'text-muted-foreground')}>{spaces.describeChartOps(proposal.ops)}</div>
            {proposal.note && <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">{proposal.note}</p>}
            {open ? (
                <>
                    <p className="mt-2 text-sm text-muted-foreground">{t('chart.proposalPendingHint')}</p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {nav?.onOpenChart && <Button type="button" size="sm" onClick={review}>{t('chart.review')}</Button>}
                        {writable && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void dismiss()}>{t('tasks.dismiss')}</Button>}
                    </div>
                </>
            ) : (
                <p data-proposal-decided className="mt-2 text-sm text-muted-foreground">
                    {proposal.state === 'applied' ? t('chart.stateApplied') : t('chart.stateDismissed')}{by ? t('chart.byName', { name: by }) : ''}{proposal.decidedAt ? ` · ${day(proposal.decidedAt)}` : ''}
                    {proposal.state === 'applied' ? t('chart.appliedMayDiffer') : t('chart.chartNotChanged')}
                </p>
            )}
        </Card>
    )
}
