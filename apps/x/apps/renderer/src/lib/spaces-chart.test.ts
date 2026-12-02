import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// The org chart's store (2026-12-01): Harbor's answer, read again whenever a
// frame says the chart, the reader's spaces or a task moved, and the
// questions the page asks of a chart.

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))

import {
    applyChart, canChangeChart, canHoldPosition, canManagePod, chartLine, childPods, countHolders, holdersLine, leadsPodOrAbove, otherPositionsOf,
    canBeDri, driChoices, podsBelow, positionRows, positionWork, resetChartStore, runLabel, setAutonomy, topPods, useChart,
} from './spaces-chart'
import { MEMBERS, member, memberMap, pod, position, sampleChart } from './spaces-chart-fixtures.test-util'

let answer: spaces.Chart
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:getChart') return answer
    if (channel === 'spaces:applyChart') return { chart: answer, created: { pods: { 'new:x': 'X' }, positions: {} } }
    if (channel === 'spaces:setAutonomy') return { space: { id: (_args as { spaceId: string }).spaceId, name: 'frontend', kind: 'shared', autonomous: true } }
    throw new Error(`unexpected ${channel}`)
})
const emit = (frame: unknown, orgId = 'org-a') => { for (const listener of feeds.listeners) listener({ orgId, frame }) }
const members = memberMap()

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    resetChartStore()
    answer = sampleChart()
    invoke.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(() => { vi.useRealTimers() })

describe('useChart', () => {
    it('reads the chart, and reads it again once for a burst of frames that say it moved', async () => {
        const { result } = renderHook(() => useChart('org-a'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        expect(result.current.chart.pods).toHaveLength(4)
        expect(invoke).toHaveBeenCalledTimes(1)

        answer = { ...sampleChart(), pods: [...sampleChart().pods, pod('growth')] }
        act(() => {
            // The chart itself; being put in a pod's space; and a task, which changes what a position is working on.
            emit({ kind: 'chart_changed', at: '2026-12-01T10:00:00.000Z' })
            emit({ kind: 'space_added', spaceId: 'growth', spaceKind: 'shared', by: 'arjun', at: '2026-12-01T10:00:00.000Z' })
            emit({ kind: 'event', spaceId: 'sales', event: { type: 'task' } })
            // Neither of these can move it, nor can another org's frame.
            emit({ kind: 'event', spaceId: 'sales', event: { type: 'message' } })
            emit({ kind: 'presence', spaceId: 'sales' })
            emit({ kind: 'chart_changed', at: '2026-12-01T10:00:00.000Z' }, 'org-unasked')
        })
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        await waitFor(() => expect(result.current.chart.pods).toHaveLength(5))
        expect(invoke).toHaveBeenCalledTimes(2)

        act(() => { emit({ kind: 'event', spaceId: 'sales', event: { type: 'message' } }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('a surface that only needs the pods reads once, follows the chart, and leaves tasks to whoever shows the figures', async () => {
        const { result } = renderHook(() => useChart('org-a', false))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        act(() => { emit({ kind: 'event', spaceId: 'sales', event: { type: 'task' } }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(invoke).toHaveBeenCalledTimes(1)
        act(() => { emit({ kind: 'chart_changed', at: '2026-12-01T10:00:00.000Z' }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(invoke).toHaveBeenCalledTimes(2)
        // Mounted again it asks nothing: the store is already true.
        renderHook(() => useChart('org-a', false))
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('reads again when a pod’s channel is made autonomous or regular, or given another DRI (2026-12-02)', async () => {
        const { result } = renderHook(() => useChart('org-a', false))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        act(() => { emit({ kind: 'event', spaceId: 's-sales', event: { type: 'space_autonomy_changed', space: { id: 's-sales' } } }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(500) })
        expect(invoke).toHaveBeenCalledTimes(2)
        // Changing it from here is the space's own act, and the chart reads again after.
        await act(async () => { await setAutonomy('org-a', 's-sales', 'scout') })
        expect(invoke).toHaveBeenCalledWith('spaces:setAutonomy', { orgId: 'org-a', spaceId: 's-sales', dri: 'scout' })
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(4))
    })

    it('is an empty chart with the reason, never a throw, against a Harbor with no such route', async () => {
        invoke.mockRejectedValueOnce(new Error('not found'))
        const { result } = renderHook(() => useChart('org-b'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        expect(result.current).toMatchObject({ chart: { pods: [], positions: [] }, error: 'not found' })
    })

    it('has the chart an applied batch answered with before any frame arrives', async () => {
        const { result } = renderHook(() => useChart('org-a'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        answer = { pods: [pod('only')], positions: [] }
        let applied: spaces.SpacesChartApplied | undefined
        await act(async () => { applied = await applyChart('org-a', [{ op: 'create_pod', ref: 'new:x', name: 'only', lead: { holder: 'arjun' } }], { spaceId: 'S', id: 'P' }) })
        expect(invoke).toHaveBeenLastCalledWith('spaces:applyChart', { orgId: 'org-a', ops: [{ op: 'create_pod', ref: 'new:x', name: 'only', lead: { holder: 'arjun' } }], proposal: { spaceId: 'S', id: 'P' } })
        expect(applied?.created.pods['new:x']).toBe('X')
        expect(result.current.chart.pods.map((p) => p.name)).toEqual(['only'])
    })
})

describe('what a chart says', () => {
    const chart = sampleChart()

    it('counts different people and agents, a member in two pods once, and the positions left open', () => {
        // Arjun leads product and sales; Scout leads backend and is an engineer in frontend.
        expect(countHolders(chart.positions, members)).toEqual({ people: 3, agents: 1, open: 3 })
        expect(chartLine(chart, members)).toBe('3 people · 1 agent · 4 pods')
        expect(holdersLine(countHolders(chart.positions.filter((p) => p.podId === 'sales'), members))).toBe('2 people · 0 agents · 2 open')
        expect(holdersLine({ people: 1, agents: 2, open: 0 })).toBe('1 person · 2 agents')
    })

    it('folds neighbours with one title into a row, and never the lead', () => {
        const rows = positionRows(chart.positions.filter((p) => p.podId === 'sales'))
        expect(rows.map((row) => (row.kind === 'one' ? row.position.title : runLabel(row)))).toEqual(['Head of Sales', 'SDR × 3, 2 open'])
        // Two leads that share a title, as a pod mid-draft may have, stay two boxes.
        expect(positionRows([position('a', 'p', { title: 'Lead', lead: true }), position('b', 'p', { title: 'Lead' }), position('c', 'p', { title: 'Other' })]).map((row) => row.kind)).toEqual(['one', 'one', 'one'])
        expect(runLabel({ title: 'SDR', positions: [1, 2, 3, 4, 5], open: 0 })).toBe('SDR × 5')
    })

    it('says what a position is working on: the task in hand, a count nobody has started, or idle', () => {
        expect(positionWork(position('a', 'p', { holder: 'x' }))).toEqual({ text: 'Idle', more: 0 })
        expect(positionWork(position('a', 'p', { holder: 'x', liveTasks: 3, current: { taskId: 't', title: 'Ship it', status: 'in_progress' } }))).toEqual({ status: 'in_progress', text: 'Ship it', more: 2 })
        expect(positionWork(position('a', 'p', { holder: 'x', liveTasks: 1, current: { taskId: 't', title: 'Ship it', status: 'open' } }))).toEqual({ status: 'open', text: 'Ship it', more: 0 })
        expect(positionWork(position('a', 'p', { holder: 'x', liveTasks: 4, current: { taskId: 't', title: 'Ship it', status: 'open' } }))).toEqual({ status: 'open', text: '4 open tasks', more: 0 })
        // An open position's tasks wait for whoever holds it next.
        expect(positionWork(position('a', 'p', { liveTasks: 2, current: { taskId: 't', title: 'Ship it', status: 'open' } }))).toEqual({ status: 'open', text: '2 tasks waiting', more: 0 })
        expect(positionWork(position('a', 'p'))).toEqual({ text: 'No tasks waiting', more: 0 })
    })

    it('orders the tree by name, and keeps a pod whose parent is gone at the top', () => {
        expect(topPods(chart.pods).map((p) => p.name)).toEqual(['product', 'sales'])
        expect(childPods(chart.pods, 'product').map((p) => p.name)).toEqual(['backend', 'frontend'])
        expect(topPods([pod('orphan', { parent: 'gone' })]).map((p) => p.name)).toEqual(['orphan'])
    })

    it('knows a pod by its own id, not its channel’s: two pods in one space are two places on the tree (2026-12-02)', () => {
        const shared = { pods: [...chart.pods, pod('web', { parent: 'frontend', spaceId: 's-frontend', spaceName: 'frontend' })], positions: chart.positions }
        expect(childPods(shared.pods, 'frontend').map((p) => p.id)).toEqual(['web'])
        expect(childPods(shared.pods, 's-frontend')).toEqual([])
        expect(podsBelow(shared.pods, 'product').map((p) => p.id).sort()).toEqual(['backend', 'frontend', 'web'])
    })

    it('finds what else a holder holds, and who may hold a position at all', () => {
        expect(otherPositionsOf(chart, chart.positions.find((p) => p.id === 'p-pm')!).map((p) => p.title)).toEqual(['Head of Sales'])
        expect(otherPositionsOf(chart, chart.positions.find((p) => p.id === 'p-fe-2')!)).toEqual([])
        // People and team agents; never a personal agent, someone who left, or the retired Ro.
        expect(MEMBERS.filter(canHoldPosition).map((m) => m.id)).toEqual(['arjun', 'tushar', 'priya', 'scout'])
        expect(canHoldPosition({ kind: 'human', removedAt: '2026-11-01T00:00:00.000Z' })).toBe(false)
        expect(canHoldPosition({ kind: 'agent', agentKind: 'jev' })).toBe(false)
        // A connection only posts its app's updates (harbor policy.ts canHoldPosition).
        expect(canHoldPosition(member('gh', { kind: 'agent', agentKind: 'connection' }))).toBe(false)
    })

    it('a DRI is a team agent: never a person, a personal agent, a connection or Ro (2026-12-02)', () => {
        const by = memberMap()
        expect(canBeDri(by.get('scout')!)).toBe(true)
        expect(canBeDri(by.get('arjun')!)).toBe(false)
        expect(canBeDri(by.get('helper')!)).toBe(false)
        expect(canBeDri(member('ro', { kind: 'agent', agentKind: 'jev' }))).toBe(false)
        expect(canBeDri(member('gh', { kind: 'agent', agentKind: 'connection' }))).toBe(false)
        expect(driChoices(MEMBERS).map((m) => m.id)).toEqual(['scout'])
    })
})

describe('who may change the chart', () => {
    const chart = sampleChart()
    it('an admin anywhere; a lead in their pod and the pods under it; no one else', () => {
        expect(leadsPodOrAbove(chart, 'frontend', 'arjun')).toBe(true) // he leads product, above it
        expect(leadsPodOrAbove(chart, 's-frontend', 'arjun')).toBe(false) // a pod is named by its id, never its space's
        expect(leadsPodOrAbove(chart, 'product', 'tushar')).toBe(false)
        expect(canManagePod(chart, 'frontend', { memberId: 'tushar', admin: false })).toBe(true)
        expect(canManagePod(chart, 'sales', { memberId: 'tushar', admin: false })).toBe(false)
        expect(canManagePod(chart, 'sales', { memberId: 'tushar', admin: true })).toBe(true)
        expect(canChangeChart(chart, { memberId: 'tushar', admin: false })).toBe(true)
        expect(canChangeChart(chart, { memberId: 'priya', admin: false })).toBe(false)
        expect(canChangeChart({ pods: [], positions: [] }, { memberId: 'priya', admin: true })).toBe(true)
    })
})
