import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { noteChartProposal, resetChartProposals, useChartProposal } from './spaces-chart-proposals'

// Proposals as they stand (2026-12-01): a decision is folded onto the card by
// proposal id, and a decided proposal never reads as open again.

const open: spaces.ChartProposal = { id: 'P1', spaceId: 'S1', messageId: 'M1', ops: [{ op: 'remove_position', position: 'P2' }], state: 'open', by: { memberId: 'scout', actingMode: 'direct' }, at: '2026-12-01T10:00:00.000Z' }
const applied: spaces.ChartProposal = { ...open, state: 'applied', decidedBy: { memberId: 'arjun', actingMode: 'direct' }, decidedAt: '2026-12-01T11:00:00.000Z' }

beforeEach(resetChartProposals)

describe('useChartProposal', () => {
    it('is what the message said until a decision arrives, and the decision after', () => {
        const { result } = renderHook(() => useChartProposal('org', open))
        expect(result.current.state).toBe('open')
        act(() => { for (const listener of feeds.listeners) listener({ orgId: 'org', frame: { kind: 'event', spaceId: 'S1', event: { type: 'chart_proposal', proposal: applied } } }) })
        expect(result.current).toMatchObject({ state: 'applied', decidedBy: { memberId: 'arjun' } })
        // The same proposal in another org is another proposal.
        expect(renderHook(() => useChartProposal('other', open)).result.current.state).toBe('open')
    })

    it('keeps the first decision: a proposal is decided once', () => {
        noteChartProposal('org', applied)
        noteChartProposal('org', { ...applied, state: 'dismissed' })
        noteChartProposal('org', open)
        expect(renderHook(() => useChartProposal('org', open)).result.current.state).toBe('applied')
    })

    it('trusts a message that already carries the decision', () => {
        expect(renderHook(() => useChartProposal('org', applied)).result.current).toBe(applied)
    })
})
