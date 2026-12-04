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
import { MEMBERS, member, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { ChartView } from './chart-view'

// The org chart's page (2026-12-01; a tree of positions with named teams,
// edited in place, since 2026-12-02): what it reads, what opens from it, and
// what a gesture on it sends.

const roster = vi.hoisted(() => ({ members: [] as spaces.Member[] }))
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: [{ id: 's-sales', name: 'sales' }, { id: 's-lobby', name: 'lobby' }], directs: [], directLabels: {} } as unknown as OrgWithSpaces
let chart: spaces.Chart | Error
let refusal: string | null
/** What Harbor answers an applied batch with: by default the chart with the batch drawn on it, as `drawn` does. */
let answer: ((ops: spaces.ChartOp[]) => spaces.SpacesChartApplied) | null
/** The chart with a batch on it, as the lens draws it; what the batch made keeps its ref for an id, and `created` says so. */
function drawn(ops: spaces.ChartOp[]): spaces.SpacesChartApplied {
    const { draft } = applyChartOps(sampleChart(), ops)
    const created = { positions: {} as Record<string, string>, teams: {} as Record<string, string> }
    for (const op of ops) {
        if (op.op === 'create_position' && op.ref) created.positions[op.ref] = op.ref
        if (op.op === 'name_team' && op.ref) created.teams[op.ref] = op.ref
    }
    return { chart: { ...draft, positions: draft.positions.map(({ origin: _o, manualSpec: _m, ...p }) => p), teams: draft.teams.map(({ origin: _o, ...t }) => t) }, created }
}
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:getChart') { if (chart instanceof Error) throw chart; return chart }
    if (channel === 'spaces:listTasks') return { tasks: [], refs: [] }
    if (channel === 'spaces:readAsset') return { id: 'a-fe', path: 'manuals/frontend-engineer.md', content: '# Frontend Engineer', version: 1, recentHistory: [] }
    if (channel === 'spaces:applyChart' && refusal) throw new Error(refusal)
    if (channel === 'spaces:applyChart') return (answer ?? drawn)((_args as { ops: spaces.ChartOp[] }).ops)
    if (channel === 'spaces:proposeChart') return { proposal: {}, message: {} }
    throw new Error(`unexpected ${channel}`)
})
const onOpenSpace = vi.fn()
const mount = () => render(<ChartView org={org} onOpenSpace={onOpenSpace} />)

beforeEach(() => {
    resetChartStore()
    resetDraftSessions()
    resetTaskStore()
    roster.members = [...MEMBERS, member('guest')]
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
    it('reads the chart and says how many people, agents and teams are on it', async () => {
        mount()
        expect(await screen.findByRole('region', { name: 'Team product' })).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:getChart', { orgId: 'org' })
        expect(document.querySelector('[data-chart-counts]')).toHaveTextContent('3 people · 1 agent · 4 teams')
        expect(within(screen.getByRole('list', { name: 'What the dots mean' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['In progress', 'In review', 'Blocked', 'Not started', 'Idle'])
        expect(screen.getByRole('group', { name: 'Zoom' })).toBeInTheDocument()
    })

    it('dims the other kind when People or Agents is picked', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        const agentHeld = () => document.querySelector('[data-position="p-be-lead"]')
        expect(agentHeld()).toHaveAttribute('data-dim', 'false')
        fireEvent.click(screen.getByRole('button', { name: 'People' }))
        expect(agentHeld()).toHaveAttribute('data-dim', 'true')
    })

    it('opens a position beside the chart, follows whom it reports to, and closes on Escape', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Frontend Engineer × 2, 1 open' }))
        fireEvent.click(screen.getAllByRole('button', { name: 'Frontend Engineer' })[0]!)
        const panel = await screen.findByRole('complementary', { name: 'Position Frontend Engineer' })
        fireEvent.click(within(panel).getAllByRole('button').find((b) => b.textContent === 'Frontend Lead · Tushar · frontend')!)
        expect(await screen.findByRole('complementary', { name: 'Position Frontend Lead' })).toBeInTheDocument()
        fireEvent.keyDown(window, { key: 'Escape' })
        expect(screen.queryByRole('complementary', { name: /^Position / })).toBeNull()
    })

    it('opens a team’s channel from its name, and a manual as a file there', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'sales' }))
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-sales')
        fireEvent.click(screen.getByRole('button', { name: 'Frontend Engineer × 2, 1 open' }))
        fireEvent.click(screen.getAllByRole('button', { name: 'Frontend Engineer' })[0]!)
        fireEvent.click(await screen.findByRole('button', { name: 'Open the file' }))
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-frontend', { kind: 'file', assetId: 'a-fe' })
    })

    it('says so when no position can be read, and why when the chart could not be', async () => {
        chart = { positions: [], teams: [] }
        const { unmount } = mount()
        // An empty chart is the canvas itself, with the palette beside it (2026-12-03).
        expect(await screen.findByText('An empty chart')).toBeInTheDocument()
        expect(screen.getByRole('group', { name: 'Org chart canvas' })).toContainElement(screen.getByText('An empty chart'))
        expect(screen.getByRole('complementary', { name: 'Chart palette' })).toBeInTheDocument()
        expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull()
        unmount()
        resetChartStore()
        chart = new Error('not found')
        mount()
        expect(await screen.findByRole('alert')).toHaveTextContent('The org chart could not be read: not found')
    })

    it('offers Plan changes to everyone, and no New pod form: a position is made where it goes', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'New pod' })).toBeNull()
    })

    it('turns into a draft on Plan changes: a palette with templates, a bar, and nothing sent', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Plan changes' }))
        expect(screen.getByRole('region', { name: 'Draft' })).toHaveTextContent('No changes yet')
        expect(screen.getByRole('button', { name: 'Start from a template' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Plan changes' })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
    })

    it('offers a template from the palette, which opens as a draft to be read before anything is made', async () => {
        chart = { positions: [], teams: [] }
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Start from a template' }))
        fireEvent.click(await screen.findByRole('button', { name: /^Startup/ }))
        expect(getDraftSession('org')?.history.ops).toEqual(spaces.chartTemplate('startup', 'arjun'))
        expect(await screen.findByRole('region', { name: 'Team product' })).toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('reads nothing while the page is hidden', async () => {
        render(<ChartView org={org} active={false} onOpenSpace={onOpenSpace} />)
        await waitFor(() => expect(screen.getByText('Loading…')).toBeInTheDocument())
        expect(invoke).not.toHaveBeenCalled()
    })
})

// Editing in place (2026-12-02, Arjun): a gesture on the chart is one batch, applied at once.
describe('the chart edited in place', () => {
    const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
    const tile = (memberId: string) => document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
    const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => (args as { ops: spaces.ChartOp[] }).ops)
    const menu = (id: string, title: string) => fireEvent.keyDown(within(box(id)).getByRole('button', { name: `Options for ${title}` }), { key: 'Enter' })
    function drag(from: HTMLElement, onto: HTMLElement) {
        const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
        fireEvent.dragStart(from, { dataTransfer })
        fireEvent.dragOver(onto, { dataTransfer })
        fireEvent(onto, createEvent.drop(onto, { dataTransfer }))
        fireEvent.dragEnd(from, { dataTransfer })
    }
    const undoLast = async () => {
        const [, , , action] = vi.mocked(toast).mock.calls.filter(([, type]) => type === 'success').at(-1)!
        expect(action?.label).toBe('Undo')
        await act(async () => { action!.onClick() })
    }

    it('shows the palette, templates and all, to a member who can change the chart, and not to one who holds nothing', async () => {
        const { unmount } = mount()
        await screen.findByRole('region', { name: 'Team product' })
        expect(screen.getByRole('complementary', { name: 'Chart palette' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Start from a template' })).toBeInTheDocument()
        unmount()
        render(<ChartView org={{ ...org, memberId: 'guest' } as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        await screen.findByRole('region', { name: 'Team product' })
        expect(screen.queryByRole('complementary', { name: 'Chart palette' })).toBeNull()
    })

    it('fills a position a member is dropped on as one batch, and Undo sends the batch that empties it again', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: /SDR × 3, 2 open/ }))
        drag(tile('tushar'), box('p-sdr-2'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }]]))
        expect(vi.mocked(toast).mock.calls.at(-1)!.slice(0, 2)).toEqual(['1 change applied', 'success'])
        await waitFor(() => expect(within(box('p-sdr-2')).getByText('Tushar')).toBeInTheDocument())
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')).toHaveLength(2))
        expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: null }])
    })

    it('makes a report when a member is dropped under a box, sent once its title is typed; Escape sends nothing', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('scout'), screen.getByRole('button', { name: 'Add a report to Backend Lead' }))
        fireEvent.keyDown(screen.getByLabelText('Position title'), { key: 'Escape' })
        expect(sent('spaces:applyChart')).toEqual([])
        drag(tile('scout'), screen.getByRole('button', { name: 'Add a report to Backend Lead' }))
        const title = screen.getByLabelText('Position title')
        fireEvent.change(title, { target: { value: 'Data Engineer' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Data Engineer', reportsTo: 'p-be-lead', holder: 'scout' }]]))
        // Undone, it is removed by the id Harbor gave it.
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'remove_position', position: 'new:p001' }]))
    })

    it('starts an empty chart from the canvas: a person dropped anywhere holds a position at the top, and an agent is turned away', async () => {
        chart = { positions: [], teams: [] }
        mount()
        const canvas = await screen.findByRole('group', { name: 'Org chart canvas' })
        drag(tile('scout'), canvas)
        expect(toast).toHaveBeenCalledWith('The top of the chart is a person’s: drop the agent onto a position, or under one.', 'info')
        expect(screen.queryByLabelText('Position title')).toBeNull()
        drag(tile('tushar'), canvas)
        const title = screen.getByLabelText('Position title')
        fireEvent.change(title, { target: { value: 'Head of Sales' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Head of Sales', holder: 'tushar' }]]))
    })

    it('names a team in place as one batch, and Undo takes the name off by the id Harbor gave it', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        menu('p-ops', 'Ops Lead')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Name a team…' }))
        const dialog = await screen.findByRole('dialog', { name: 'Name a team on Ops Lead' })
        fireEvent.change(within(dialog).getByPlaceholderText('Team name'), { target: { value: 'ops' } })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Name team' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'name_team', position: 'p-ops', ref: 'new:t001', name: 'ops', visibility: 'open' }]]))
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'unname_team', team: 'new:t001' }]))
    })

    it('asks before a big act, saying who moves where and what stays, and applies it only on yes', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        // Dragging a position onto another moves it there, with everything under it.
        drag(box('p-pa'), box('p-sales'))
        const moving = await screen.findByRole('dialog', { name: 'Move Analyst under Head of Sales?' })
        expect(moving).toHaveTextContent('Analyst now reports to Head of Sales. It moves from #product to #sales.')
        fireEvent.click(within(moving).getByRole('button', { name: 'Cancel' }))
        expect(sent('spaces:applyChart')).toEqual([])
        menu('p-sales', 'Head of Sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
        const removing = await screen.findByRole('dialog', { name: 'Remove Head of Sales?' })
        expect(removing).toHaveTextContent('Head of Sales is removed. Its 3 reports now report to no one, at the top of the chart.')
        fireEvent.click(within(removing).getByRole('button', { name: 'Remove' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'remove_position', position: 'p-sales' }]]))
    })

    it('shows Harbor’s refusal in its own words and reads the chart again, which stays as it was', async () => {
        refusal = 'join sales to change it on the chart: a change to the chart is an act in its channel'
        mount()
        fireEvent.click(await screen.findByRole('button', { name: /SDR × 3, 2 open/ }))
        const reads = invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length
        drag(tile('tushar'), box('p-sdr-2'))
        await waitFor(() => expect(toast).toHaveBeenCalledWith(refusal, 'error'))
        await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length).toBeGreaterThan(reads))
        expect(within(box('p-sdr-2')).getByText('Open')).toBeInTheDocument()
    })

    it('opens the propose dialog with the one change in it for a member Harbor would not take it from', async () => {
        // Priya holds an SDR's position and the Ops Lead's: nothing above frontend. She is in #sales.
        render(<ChartView org={{ ...org, memberId: 'priya' } as unknown as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        fireEvent.click(await screen.findByRole('button', { name: /Frontend Engineer × 2, 1 open/ }))
        drag(tile('tushar'), box('p-fe-2'))
        const dialog = await screen.findByRole('dialog', { name: 'Review and propose' })
        expect(dialog.querySelector('[data-review-summary]')).toHaveTextContent('1 change.')
        expect(within(dialog).getByRole('region', { name: 'Positions that change hands' })).toHaveTextContent('Frontend Engineer: open → Tushar.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Propose' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:proposeChart', { orgId: 'org', spaceId: 's-sales', ops: [{ op: 'update_position', position: 'p-fe-2', holder: 'tushar' }] }))
        expect(sent('spaces:applyChart')).toEqual([])
    })
})
