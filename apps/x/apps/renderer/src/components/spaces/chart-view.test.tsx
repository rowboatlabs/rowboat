import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceNames: () => new Map(), refreshSpacesOrgs: vi.fn(async () => {}) }))
vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => roster.members, usePeopleOnline: () => new Set(), refreshMembers: vi.fn() }))
vi.mock('@/hooks/use-space-directory', () => ({ useSpaceDirectory: () => ({ loaded: true, supported: true }), invalidateSpaceDirectory: vi.fn() }))
vi.mock('@/lib/analytics', () => ({ spacesSpaceCreated: vi.fn() }))
vi.mock('@/lib/toast', () => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-profile-image', () => ({ useProfileImage: () => undefined }))

import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { resetChartStore } from '@/lib/spaces-chart'
import { MEMBERS, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { ChartView } from './chart-view'

// The chart's page (2026-12-02, autonomous spaces): what it reads, and what
// a member dragged onto it does.

const roster = vi.hoisted(() => ({ members: [] as spaces.Member[] }))
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: [], directs: [], directLabels: {} } as unknown as OrgWithSpaces
let chart: spaces.Chart | Error
const invoke = vi.fn(async (channel: string, args?: Record<string, unknown>): Promise<unknown> => {
    if (channel === 'spaces:getChart') { if (chart instanceof Error) throw chart; return chart }
    if (channel === 'spaces:addMembers') return { memberships: [] }
    if (channel === 'spaces:setAutonomy') return { space: { id: args!.spaceId, name: 'x', autonomous: true, dri: args!.dri } }
    if (channel === 'spaces:createSpace') return { space: { id: 'NEW', name: args!.name, visibility: 'private', autonomous: true, dri: (args!.autonomous as { dri: string }).dri } }
    throw new Error(`unexpected ${channel}`)
})
const onOpenSpace = vi.fn()
const mount = () => render(<ChartView org={org} onOpenSpace={onOpenSpace} />)
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, a]) => a)
/** Pick a member up in the palette and drop them on `onto`. */
function drag(memberId: string, onto: HTMLElement) {
    const from = document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(from, { dataTransfer })
    fireEvent.dragOver(onto, { dataTransfer })
    fireEvent(onto, createEvent.drop(onto, { dataTransfer }))
    fireEvent.dragEnd(from, { dataTransfer })
}

beforeEach(() => {
    resetChartStore()
    roster.members = MEMBERS
    chart = sampleChart()
    invoke.mockClear()
    onOpenSpace.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(cleanup)

describe('the chart page', () => {
    it('reads the chart and counts it', async () => {
        mount()
        expect(await screen.findByText('2 autonomous spaces · 2 people · 2 agents')).toBeInTheDocument()
        expect(screen.getByRole('region', { name: 'Space frontend' })).toBeInTheDocument()
        // A personal agent cannot be put anywhere, so the palette leaves it out.
        expect(document.querySelector('[data-palette-member="helper"]')).toBeNull()
    })

    it('says when there are none, and offers to make one', async () => {
        chart = { spaces: [] }
        mount()
        expect(await screen.findByText('No autonomous spaces yet')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'New autonomous space' })).toBeInTheDocument()
    })

    it('adds whoever is dropped on a space, at once', async () => {
        mount()
        await screen.findByRole('region', { name: 'Space sales' })
        drag('tushar', screen.getByRole('region', { name: 'Space sales' }))
        await waitFor(() => expect(sent('spaces:addMembers')).toEqual([{ orgId: 'org', spaceId: 'sales', memberIds: ['tushar'] }]))
    })

    it('takes no one already in the space, and makes no person a DRI', async () => {
        mount()
        await screen.findByRole('region', { name: 'Space frontend' })
        drag('tushar', screen.getByRole('region', { name: 'Space frontend' }))
        expect(sent('spaces:addMembers')).toEqual([])
        expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    it('adds a person dropped on a DRI’s box to its space, since a person runs no space', async () => {
        mount()
        await screen.findByRole('region', { name: 'Space frontend' })
        drag('priya', document.querySelector<HTMLElement>('[data-chart-member="scout"]')!)
        await waitFor(() => expect(sent('spaces:addMembers')).toEqual([{ orgId: 'org', spaceId: 'frontend', memberIds: ['priya'] }]))
        expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    it('hands a space to an agent dropped on its DRI, after asking', async () => {
        mount()
        await screen.findByRole('region', { name: 'Space frontend' })
        drag('ada', document.querySelector<HTMLElement>('[data-chart-member="scout"]')!)
        const ask = await screen.findByRole('alertdialog')
        expect(ask).toHaveTextContent('Have Ada run #frontend?')
        expect(ask).toHaveTextContent('Scout stops being its DRI and stays a member.')
        fireEvent.click(within(ask).getByRole('button', { name: 'Make DRI' }))
        await waitFor(() => expect(sent('spaces:setAutonomy')).toEqual([{ orgId: 'org', spaceId: 'frontend', dri: 'ada' }]))
    })

    it('opens a new autonomous space for an agent dropped on the empty canvas, with it as DRI', async () => {
        mount()
        await screen.findByRole('region', { name: 'Space frontend' })
        drag('ada', screen.getByRole('group', { name: 'Chart canvas' }))
        const dialog = await screen.findByRole('dialog')
        expect(within(dialog).getByRole('radio', { name: /^Autonomous/ })).toBeChecked()
        expect(within(dialog).getByRole('button', { name: 'DRI' })).toHaveTextContent('Ada')
        fireEvent.change(within(dialog).getByPlaceholderText('Space name'), { target: { value: 'research' } })
        fireEvent.change(within(dialog).getByLabelText('Charter'), { target: { value: 'Find out what customers want.' } })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create autonomous space' }))
        await waitFor(() => expect(sent('spaces:createSpace')).toEqual([{ orgId: 'org', name: 'research', visibility: 'private', autonomous: { dri: 'ada', charter: 'Find out what customers want.' } }]))
        await waitFor(() => expect(onOpenSpace).toHaveBeenCalledWith('NEW'))
    })
})
