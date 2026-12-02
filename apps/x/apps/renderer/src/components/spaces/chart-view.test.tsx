import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import { applyChartOps, getDraftSession, resetDraftSessions } from '@/lib/spaces-chart-draft'
import { toast } from '@/lib/toast'
import { MEMBERS, pod, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { ChartView } from './chart-view'

// The org chart's page (2026-12-01): what it reads, and what opens from it.

const roster = vi.hoisted(() => ({ members: [] as spaces.Member[] }))
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: [], directs: [], directLabels: {} } as unknown as OrgWithSpaces
let chart: spaces.Chart | Error
let refusal: string | null
/** What Harbor answers an applied batch with: by default the chart with the batch drawn on it, ids as the batch named them. */
let answer: ((ops: spaces.ChartOp[]) => spaces.SpacesChartApplied) | null
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:getChart') { if (chart instanceof Error) throw chart; return chart }
    if (channel === 'spaces:listTasks') return { tasks: [], refs: [] }
    if (channel === 'spaces:readAsset') return { id: 'a-fe', path: 'manuals/frontend-engineer.md', content: '# Frontend Engineer', version: 1, recentHistory: [] }
    // The pod made is NEWPOD, in its own channel NEWSPACE (2026-12-02: a pod points at its channel).
    if (channel === 'spaces:applyChart' && refusal) throw new Error(refusal)
    if (channel === 'spaces:applyChart' && answer) return answer((_args as { ops: spaces.ChartOp[] }).ops)
    if (channel === 'spaces:applyChart') return { chart: { ...sampleChart(), pods: [...sampleChart().pods, pod('NEWPOD', { spaceId: 'NEWSPACE' })] }, created: { pods: { 'new:pod': 'NEWPOD' }, positions: {} } }
    if (channel === 'spaces:proposeChart') return { proposal: {}, message: {} }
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
    refusal = null
    answer = null
    vi.mocked(toast).mockClear()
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
        expect(screen.queryByRole('complementary', { name: /^Position / })).toBeNull()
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

    it('offers New pod to a member Harbor would take one from, and Plan changes to everyone', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Pod product' })
        expect(screen.getByRole('button', { name: 'New pod' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
        unmount()
        // Priya is no admin and leads no pod: she drafts, and proposes.
        render(<ChartView org={{ ...org, memberId: 'priya' } as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        await screen.findByRole('region', { name: 'Pod product' })
        expect(screen.queryByRole('button', { name: 'New pod' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
    })

    it('makes a pod from the form and lands in its channel', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'New pod' }))
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onOpenSpace).toHaveBeenCalledWith('NEWSPACE'))
    })

    it('turns into a draft on Plan changes: a palette, a bar, and nothing sent', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Plan changes' }))
        expect(screen.getByRole('complementary', { name: 'Chart palette' })).toBeInTheDocument()
        expect(screen.getByRole('region', { name: 'Draft' })).toHaveTextContent('No changes yet')
        // The page's own buttons step back while the draft is open: it ends from its bar.
        expect(screen.queryByRole('button', { name: 'Plan changes' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'New pod' })).toBeNull()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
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

// Editing in place (2026-12-02, Arjun): a gesture on the chart is one batch, applied at once.
describe('the chart edited in place', () => {
    const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
    const tile = (memberId: string) => document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
    const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => (args as { ops: spaces.ChartOp[] }).ops)
    function drag(from: HTMLElement, onto: HTMLElement) {
        const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
        fireEvent.dragStart(from, { dataTransfer })
        fireEvent.dragOver(onto, { dataTransfer })
        fireEvent(onto, createEvent.drop(onto, { dataTransfer }))
        fireEvent.dragEnd(from, { dataTransfer })
    }
    /** Harbor's answer: the chart with the batch on it, as the lens draws it (ids a batch makes are its refs). */
    const drawn = (ops: spaces.ChartOp[]): spaces.SpacesChartApplied => ({ chart: applyChartOps(sampleChart(), ops).draft, created: { pods: {}, positions: {} } })

    it('shows the palette to a member who can change the chart, and keeps Plan changes for a reorg', async () => {
        mount()
        await screen.findByRole('region', { name: 'Pod product' })
        expect(screen.getByRole('complementary', { name: 'Chart palette' })).toBeInTheDocument()
        // Templates are a plan: they are offered in Plan changes, not on the chart.
        expect(screen.queryByRole('button', { name: 'Start from a template' })).toBeNull()
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
    })

    it('fills a position dropped on as one batch, and Undo sends the batch that empties it again', async () => {
        answer = drawn
        mount()
        fireEvent.click(await screen.findByRole('button', { name: /SDR × 3, 2 open/ }))
        drag(tile('tushar'), box('p-sdr-2'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }]]))
        const [message, type, , action] = vi.mocked(toast).mock.calls.at(-1)!
        expect([message, type, action?.label]).toEqual(['1 change applied', 'success', 'Undo'])
        await waitFor(() => expect(within(box('p-sdr-2')).getByText('Tushar')).toBeInTheDocument())
        await act(async () => { action!.onClick() })
        await waitFor(() => expect(sent('spaces:applyChart')).toHaveLength(2))
        expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: null }])
    })

    it('makes a position from the Position block once its title is typed, in one batch, and nothing on Escape', async () => {
        answer = drawn
        mount()
        await screen.findByRole('region', { name: 'Pod product' })
        drag(document.querySelector<HTMLElement>('[data-palette-block="position"]')!, screen.getByRole('region', { name: 'Pod backend' }))
        fireEvent.keyDown(screen.getByLabelText('Position title'), { key: 'Escape' })
        expect(sent('spaces:applyChart')).toEqual([])
        drag(document.querySelector<HTMLElement>('[data-palette-block="position"]')!, screen.getByRole('region', { name: 'Pod backend' }))
        const title = screen.getByLabelText('Position title')
        fireEvent.change(title, { target: { value: 'Data Engineer' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', pod: 'backend', title: 'Data Engineer' }]]))
    })

    it('asks before a big act, saying what it does, and applies it only on yes', async () => {
        mount()
        await screen.findByRole('region', { name: 'Pod product' })
        fireEvent.keyDown(screen.getByRole('button', { name: 'Options for pod sales' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Take off the chart' }))
        const dialog = await screen.findByRole('dialog', { name: 'Take #sales off the chart?' })
        expect(dialog).toHaveTextContent('#sales comes off the chart with its 4 positions. Its channel #sales, with its messages, files and tasks, stays.')
        expect(sent('spaces:applyChart')).toEqual([])
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
        expect(sent('spaces:applyChart')).toEqual([])
        // Dragging a pod under another is a big act too.
        drag(screen.getByRole('region', { name: 'Pod sales' }), screen.getByRole('region', { name: 'Pod frontend' }))
        const moving = await screen.findByRole('dialog', { name: 'Move #sales under #frontend?' })
        expect(moving).toHaveTextContent('Tushar joins #sales as the lead of #frontend, the pod above, if not in it already.')
        fireEvent.click(within(moving).getByRole('button', { name: 'Cancel' }))
        expect(sent('spaces:applyChart')).toEqual([])
        fireEvent.keyDown(screen.getByRole('button', { name: 'Options for pod sales' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Take off the chart' }))
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Take off the chart' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'remove_pod', pod: 'sales' }]]))
    })

    it('shows Harbor’s refusal in its own words and reads the chart again, which stays as it was', async () => {
        refusal = 'join #sales first: changing a pod is an act in its channel'
        mount()
        fireEvent.click(await screen.findByRole('button', { name: /SDR × 3, 2 open/ }))
        const reads = invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length
        drag(tile('tushar'), box('p-sdr-2'))
        await waitFor(() => expect(toast).toHaveBeenCalledWith('join #sales first: changing a pod is an act in its channel', 'error'))
        await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length).toBeGreaterThan(reads))
        expect(within(box('p-sdr-2')).getByText('Open')).toBeInTheDocument()
    })

    it('opens the propose dialog with the one change in it for a member Harbor would not take it from', async () => {
        // Priya leads nothing and is no admin: no palette, but a box's menu still works, and proposes.
        render(<ChartView org={{ ...org, memberId: 'priya', spaces: [{ id: 's-sales', name: 'sales' }] } as unknown as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        fireEvent.click(await screen.findByRole('button', { name: /SDR × 3, 2 open/ }))
        expect(screen.queryByRole('complementary', { name: 'Chart palette' })).toBeNull()
        fireEvent.keyDown(within(box('p-sdr-2')).getByRole('button', { name: 'Options for SDR' }), { key: 'Enter' })
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Fill with' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /Tushar/ }))
        const dialog = await screen.findByRole('dialog', { name: 'Review and propose' })
        expect(dialog.querySelector('[data-review-summary]')).toHaveTextContent('1 change.')
        expect(within(dialog).getByRole('region', { name: 'Positions that change hands' })).toHaveTextContent('SDR in #sales: open → Tushar.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Propose' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:proposeChart', { orgId: 'org', spaceId: 's-sales', ops: [{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }] }))
        expect(sent('spaces:applyChart')).toEqual([])
    })
})
