import { useState } from 'react'
import { Check, Network, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { useSpaceAccess } from '@/lib/spaces-access'
import { chartOpsWords, getDraftSession, startDraft } from '@/lib/spaces-chart-draft'
import { dismissChartProposal, useChartProposal } from '@/lib/spaces-chart-proposals'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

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

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

export function ChartProposalCard({ proposal: posted }: { proposal: spaces.ChartProposal }) {
    const refs = useSpaceRefs()
    const nav = useSpaceNav()
    const names = useMemberNames()
    const { writable } = useSpaceAccess()
    const proposal = useChartProposal(refs?.orgId, posted)
    const [busy, setBusy] = useState(false)
    const open = proposal.state === 'open'
    const by = proposal.decidedBy ? names.get(proposal.decidedBy.memberId) ?? proposal.decidedBy.memberId : undefined

    const review = (): void => {
        if (!refs?.orgId) return
        const current = getDraftSession(refs.orgId)
        // A draft with changes of its own is not thrown away for a card: the chart opens on it, and it is finished first.
        if (current && current.history.ops.length > 0 && current.proposal?.id !== proposal.id) toast('You have a chart draft open: apply or discard it, then review this proposal.', 'info')
        else if (current?.proposal?.id !== proposal.id) startDraft(refs.orgId, proposal.ops, proposal)
        nav?.onOpenChart?.()
    }
    const dismiss = async (): Promise<void> => {
        if (!refs?.orgId || busy) return
        setBusy(true)
        try {
            await dismissChartProposal(refs.orgId, proposal)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not dismiss the proposal', 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <div data-chart-proposal={proposal.id} data-state={proposal.state} className="mt-1 w-full max-w-md rounded-lg border border-border bg-muted/40 px-3.5 py-3">
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><Network aria-hidden="true" className="size-3.5 shrink-0" />Proposed chart change</div>
                <span data-proposal-state className={cn('inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2 text-xs font-medium',
                    proposal.state === 'applied' && 'text-[var(--rowboat-success)]', proposal.state === 'dismissed' && 'text-muted-foreground')}>
                    {proposal.state === 'applied' ? <><Check aria-hidden="true" className="size-3" />Applied</> : proposal.state === 'dismissed' ? <><X aria-hidden="true" className="size-3" />Dismissed</> : <><span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--stream-you-ink)]" />Open</>}
                </span>
            </div>
            <div data-proposal-summary className={cn('mt-1 text-[15px] font-semibold leading-snug first-letter:uppercase', !open && 'text-muted-foreground')}>{chartOpsWords(proposal.ops)}</div>
            {proposal.note && <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap text-[13px] leading-relaxed text-foreground/90 [overflow-wrap:anywhere]">{proposal.note}</p>}
            {open ? (
                <>
                    <p className="mt-2 text-xs text-muted-foreground">Nothing on the chart changes until a person above them on the chart applies it.</p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        {nav?.onOpenChart && <Button type="button" size="sm" onClick={review}>Review</Button>}
                        {writable && <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void dismiss()}>Dismiss</Button>}
                    </div>
                </>
            ) : (
                <p data-proposal-decided className="mt-2 text-xs text-muted-foreground">
                    {proposal.state === 'applied' ? 'Applied' : 'Dismissed'}{by ? ` by ${by}` : ''}{proposal.decidedAt ? ` · ${day(proposal.decidedAt)}` : ''}
                    {proposal.state === 'applied' ? '. What was applied may differ from what was proposed.' : '. The chart was not changed.'}
                </p>
            )}
        </div>
    )
}
