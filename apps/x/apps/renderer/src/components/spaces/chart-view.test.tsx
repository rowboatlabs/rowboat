import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceNames: () => new Map(), refreshSpacesOrgs: vi.fn(async () => {}) }))
vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => roster.members, usePeopleOnline: () => new Set(), useSpaceRosters: () => new Map() }))
vi.mock('@/lib/toast', () => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-profile-image', () => ({ useProfileImage: () => undefined }))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <div>{body}</div> }))

import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { resetChartStore } from '@/lib/spaces-chart'
import { getDraftSession, resetDraftSessions } from '@/lib/spaces-chart-draft'
import { MEMBERS, pod, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { ChartView } from './chart-view'

// The org chart's page (2026-12-01): what it reads, and what opens from it.

const roster = vi.hoisted(() => ({ members: [] as spaces.Member[] }))
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: [], directs: [], directLabels: {} } as unknown as OrgWithSpaces
let chart: spaces.Chart | Error
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:getChart') { if (chart instanceof Error) throw chart; return chart }
    if (channel === 'spaces:listTasks') return { tasks: [], refs: [] }
    if (channel === 'spaces:readAsset') return { id: 'a-fe', path: 'manuals/frontend-engineer.md', content: '# Frontend Engineer', version: 1, recentHistory: [] }
    // The pod made is NEWPOD, in its own channel NEWSPACE (2026-12-02: a pod points at its channel).
    if (channel === 'spaces:applyChart') return { chart: { ...sampleChart(), pods: [...sampleChart().pods, pod('NEWPOD', { spaceId: 'NEWSPACE' })] }, created: { pods: { 'new:pod': 'NEWPOD' }, positions: {} } }
    throw new Error(`unexpected ${channel}`)
})
const onOpenSpace = vi.fn()
const mount = () => render(<ChartView org={org} onOpenSpace={onOpenSpace} />)

beforeEach(() => {
    resetChartStore()
    resetDraftSessions()
    resetTaskStore()
    roster.members = MEMBERS
    chart = sampleChart()
    invoke.mockClear()
    onOpenSpace.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(cleanup)

describe('the org chart page', () => {
    it('reads the chart and says how many people, agents and pods are on it', async () => {
        mount()
        expect(await screen.findByRole('region', { name: 'Pod product' })).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:getChart', { orgId: 'org' })
        expect(document.querySelector('[data-chart-counts]')).toHaveTextContent('3 people · 1 agent · 4 pods')
        // The legend names every dot, so no status is told by colour alone.
        expect(within(screen.getByRole('list', { name: 'What the dots mean' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['In progress', 'In review', 'Blocked', 'Not started', 'Idle'])
        expect(screen.getByRole('group', { name: 'Zoom' })).toBeInTheDocument()
    })

    it('dims the other kind when People or Agents is picked', async () => {
        mount()
        await screen.findByRole('region', { name: 'Pod product' })
        const agentLed = () => document.querySelector('[data-position="p-be-lead"]')
        expect(agentLed()).toHaveAttribute('data-dim', 'false')
        fireEvent.click(screen.getByRole('button', { name: 'People' }))
        expect(screen.getByRole('button', { name: 'People' })).toHaveAttribute('aria-pressed', 'true')
        expect(agentLed()).toHaveAttribute('data-dim', 'true')
    })

    it('opens a position beside the chart, follows who it reports to, and closes on Escape', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Frontend Engineer × 2, 1 open' }))
        const boxes = screen.getAllByRole('button', { name: 'Frontend Engineer' })
        fireEvent.click(boxes[0]!)
        const panel = await screen.findByRole('complementary', { name: 'Position Frontend Engineer' })
        expect(document.querySelector('[data-position="p-fe-1"]')).toHaveAttribute('data-selected', 'true')
        fireEvent.click(within(panel).getAllByRole('button').find((b) => b.textContent === 'Frontend Lead · Tushar · #frontend')!)
        expect(await screen.findByRole('complementary', { name: 'Position Frontend Lead' })).toBeInTheDocument()
        fireEvent.keyDown(window, { key: 'Escape' })
        expect(screen.queryByRole('complementary')).toBeNull()
    })

    it('opens a pod’s space from its name, a manual as a file there, and a task in that space’s tab', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'sales' }))
        // A pod's name opens its channel, by the space's id.
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-sales')
        fireEvent.click(screen.getByRole('button', { name: 'Frontend Engineer × 2, 1 open' }))
        fireEvent.click(screen.getAllByRole('button', { name: 'Frontend Engineer' })[0]!)
        fireEvent.click(await screen.findByRole('button', { name: 'Open the file' }))
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-frontend', { kind: 'file', assetId: 'a-fe' })
    })

    it('says so when no pod can be read, and why when the chart could not be', async () => {
        chart = { pods: [], positions: [] }
        const { unmount } = mount()
        expect(await screen.findByText('No pods yet')).toBeInTheDocument()
        expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull()
        unmount()
        resetChartStore()
        chart = new Error('not found')
        mount()
        expect(await screen.findByText('The org chart could not be read')).toBeInTheDocument()
        expect(screen.getByText('not found')).toBeInTheDocument()
    })

    it('offers New pod to a member Harbor would take one from, and Edit chart to everyone', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Pod product' })
        expect(screen.getByRole('button', { name: 'New pod' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Edit chart' })).toBeInTheDocument()
        unmount()
        // Priya is no admin and leads no pod: she drafts, and proposes.
        render(<ChartView org={{ ...org, memberId: 'priya' } as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        await screen.findByRole('region', { name: 'Pod product' })
        expect(screen.queryByRole('button', { name: 'New pod' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Edit chart' })).toBeInTheDocument()
    })

    it('makes a pod from the form and lands in its channel', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'New pod' }))
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onOpenSpace).toHaveBeenCalledWith('NEWSPACE'))
    })

    it('turns into a draft on Edit chart: a palette, a bar, and nothing sent', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Edit chart' }))
        expect(screen.getByRole('complementary', { name: 'Draft palette' })).toBeInTheDocument()
        expect(screen.getByRole('region', { name: 'Draft' })).toHaveTextContent('No changes yet')
        // The page's own buttons step back while the draft is open: it ends from its bar.
        expect(screen.queryByRole('button', { name: 'Edit chart' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'New pod' })).toBeNull()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByRole('button', { name: 'Edit chart' })).toBeInTheDocument()
    })

    it('offers an empty chart a template, which opens as a draft to be read before anything is made', async () => {
        chart = { pods: [], positions: [] }
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Start from the Startup template' }))
        expect(getDraftSession('org')?.history.ops).toEqual(spaces.chartTemplate('startup', 'arjun'))
        expect(await screen.findByRole('region', { name: 'Pod product' })).toHaveAttribute('data-pending', 'true')
        expect(document.querySelector('[data-draft-count]')).toHaveTextContent('7 pods and 15 positions')
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('reads nothing while the page is hidden', async () => {
        render(<ChartView org={org} active={false} onOpenSpace={onOpenSpace} />)
        await waitFor(() => expect(screen.getByText('Loading…')).toBeInTheDocument())
        expect(invoke).not.toHaveBeenCalled()
        // A chart with one pod the reader may see draws it once the page shows.
        chart = { pods: [pod('only')], positions: [] }
    })
})
