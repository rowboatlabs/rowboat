import { useEffect, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { invokeSpace } from '@/lib/spaces-invoke'

// Chart proposals as they stand (2026-12-01, "pods, org charts and tasks";
// harbor CONTRACT.md, The org chart: The card). A proposal rides on its card,
// a message, as it stood when the message was read. Applying or dismissing it
// is a `chart_proposal` event on the proposal's space, which carries the whole
// proposal: this store folds those onto the card by proposal id, so a card
// read an hour ago says Applied the moment someone applies it.
//
// A proposal only ever moves from open to applied or dismissed, so the fold
// is one rule: a decided copy is never replaced by an open one.

type Proposal = spaces.ChartProposal

const decided = new Map<string, Proposal>()
const listeners = new Set<() => void>()
const keyOf = (orgId: string, proposal: Pick<Proposal, 'spaceId' | 'id'>): string => `${orgId}/${proposal.spaceId}/${proposal.id}`

/** Fold a proposal as some answer or event gave it. An open one says nothing a card does not already know. */
export function noteChartProposal(orgId: string, proposal: Proposal): void {
    if (proposal.state === 'open') return
    const key = keyOf(orgId, proposal)
    if (decided.has(key)) return
    decided.set(key, proposal)
    for (const l of listeners) l()
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if ('frame' in event && event.frame.kind === 'event' && event.frame.event.type === 'chart_proposal') noteChartProposal(event.orgId, event.frame.event.proposal)
    })
}

/** A card's proposal as it stands: what the message said, or its decision when one has arrived since. */
export function useChartProposal(orgId: string | undefined, posted: Proposal): Proposal {
    useEffect(wire, [])
    const known = useSyncExternalStore(
        (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
        () => (orgId ? decided.get(keyOf(orgId, posted)) : undefined),
    )
    return posted.state === 'open' && known ? known : posted
}

/** Dismiss an open proposal. Harbor answers it as it stands, so one already decided is that, not an error. */
export async function dismissChartProposal(orgId: string, proposal: Pick<Proposal, 'spaceId' | 'id'>): Promise<Proposal> {
    const answer = await invokeSpace('spaces:dismissChartProposal', { orgId, spaceId: proposal.spaceId, proposalId: proposal.id })
    noteChartProposal(orgId, answer.proposal)
    return answer.proposal
}

/** Forget everything: tests, and nothing else. */
export function resetChartProposals(): void {
    decided.clear()
}
