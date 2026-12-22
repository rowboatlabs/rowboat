import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
const access = vi.hoisted(() => ({ writable: true }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false, useSpaceAccess: () => ({ member: true, writable: access.writable, archived: false }) }))

import { getDraftSession, resetDraftSessions, startDraft } from '@/lib/spaces-chart-draft'
import { resetChartProposals } from '@/lib/spaces-chart-proposals'
import { toast } from '@/components/kit/toast'
import { ChartProposalCard } from './chart-proposal-card'
import { SpaceMembersProvider } from './member-text'
import { SpaceNavContext, SpaceRefsProvider } from './space-nav'
import { clearToasts } from '@/test/toast'

// A chart proposal's card in the stream (2026-12-01): what is proposed, where
// it stands, and the two things a person does with it.

const ops: spaces.ChartOp[] = [{ op: 'create_position', ref: 'new:qa', title: 'QA Lead', reportsTo: 'P1', holder: 'scout' }, { op: 'create_position', reportsTo: 'new:qa', title: 'QA Tester', count: 2 }, { op: 'name_team', position: 'new:qa', name: 'qa' }]
const proposal = (patch: Partial<spaces.ChartProposal> = {}): spaces.ChartProposal => ({
    id: 'PR1', spaceId: 'S1', messageId: 'M1', ops, note: 'A lead and two testers.', state: 'open', by: { memberId: 'scout', actingMode: 'direct' }, at: '2026-12-01T10:00:00.000Z', ...patch,
})
const decided = (state: 'applied' | 'dismissed', by = 'arjun'): spaces.ChartProposal => proposal({ state, decidedBy: { memberId: by, actingMode: 'direct' }, decidedAt: '2026-12-01T11:00:00.000Z' })
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:dismissChartProposal') return { proposal: decided('dismissed') }
    throw new Error(`unexpected ${channel}`)
})
const onOpenChart = vi.fn()
const emit = (frame: unknown) => { for (const listener of feeds.listeners) listener({ orgId: 'org', frame }) }
function mount(posted = proposal(), nav = true) {
    return render(
        <SpaceMembersProvider members={new Map([['arjun', 'Arjun'], ['scout', 'Scout']])}>
            <SpaceRefsProvider refs={{ orgId: 'org', orgAddress: 'acme.example', spaceId: 'S1' }}>
                <SpaceNavContext.Provider value={{ onOpenFile: () => {}, ...(nav ? { onOpenChart } : {}) }}>
                    <ChartProposalCard proposal={posted} />
                </SpaceNavContext.Provider>
            </SpaceRefsProvider>
        </SpaceMembersProvider>,
    )
}
const card = () => document.querySelector<HTMLElement>('[data-chart-proposal="PR1"]')!

beforeEach(() => {
    resetChartProposals()
    resetDraftSessions()
    access.writable = true
    invoke.mockClear()
    onOpenChart.mockClear()
    clearToasts()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(cleanup)

describe('a chart proposal’s card', () => {
    it('says what is proposed in the protocol’s own count, the proposer’s note, and that nothing has changed yet', () => {
        mount()
        expect(card()).toHaveAttribute('data-state', 'open')
        expect(card().querySelector('[data-proposal-summary]')).toHaveTextContent('3 positions and 1 team')
        expect(screen.getByText('A lead and two testers.')).toBeInTheDocument()
        expect(card().querySelector('[data-proposal-state]')).toHaveTextContent('Open')
        expect(screen.getByText('Nothing on the chart changes until a person above these positions applies it.')).toBeInTheDocument()
    })

    it('Review opens the chart as a draft loaded with the proposal’s changes, and sends nothing', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Review' }))
        expect(getDraftSession('org')).toMatchObject({ history: { ops, past: [] }, proposal: { id: 'PR1', spaceId: 'S1' } })
        expect(onOpenChart).toHaveBeenCalled()
        expect(invoke).not.toHaveBeenCalled()
        // Clicked again, the same draft is opened, with whatever was adjusted in it.
        fireEvent.click(screen.getByRole('button', { name: 'Review' }))
        expect(onOpenChart).toHaveBeenCalledTimes(2)
    })

    it('does not throw away a draft the person already has open', () => {
        startDraft('org', [{ op: 'remove_position', position: 'P9' }])
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Review' }))
        expect(getDraftSession('org')?.history.ops).toEqual([{ op: 'remove_position', position: 'P9' }])
        expect(toast).toHaveBeenCalledWith('You have a chart draft open: apply or discard it, then review this proposal.')
        expect(onOpenChart).toHaveBeenCalled()
    })

    it('Dismiss closes it through Harbor, and the card says who did', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
        await waitFor(() => expect(card()).toHaveAttribute('data-state', 'dismissed'))
        expect(invoke).toHaveBeenCalledWith('spaces:dismissChartProposal', { orgId: 'org', spaceId: 'S1', proposalId: 'PR1' })
        expect(card().querySelector('[data-proposal-decided]')).toHaveTextContent('Dismissed by Arjun')
        expect(screen.queryByRole('button', { name: 'Review' })).toBeNull()
    })

    it('follows the proposal as it stands: a `chart_proposal` event moves a card read while it was open', () => {
        mount()
        act(() => { emit({ kind: 'event', spaceId: 'S1', event: { type: 'chart_proposal', proposal: decided('applied'), by: { memberId: 'arjun', actingMode: 'direct' } } }) })
        expect(card()).toHaveAttribute('data-state', 'applied')
        expect(card().querySelector('[data-proposal-decided]')).toHaveTextContent('Applied by Arjun')
        expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
        // An event for another proposal is not this card's.
        act(() => { emit({ kind: 'event', spaceId: 'S1', event: { type: 'chart_proposal', proposal: { ...decided('dismissed'), id: 'OTHER' } } }) })
        expect(card()).toHaveAttribute('data-state', 'applied')
    })

    it('draws one that was already decided when the message was read, with no buttons', () => {
        mount(decided('applied'))
        expect(card().querySelector('[data-proposal-state]')).toHaveTextContent('Applied')
        expect(screen.queryByRole('button')).toBeNull()
    })

    it('gives a reader who is only previewing the space no Dismiss, and no Review where there is no chart to open', () => {
        access.writable = false
        mount(proposal(), false)
        expect(screen.queryByRole('button')).toBeNull()
    })
})
