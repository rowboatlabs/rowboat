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
// edited in place, since 2026-12-02; connected on the canvas, with no seats,
// since 2026-12-03): what it reads, what opens from it, and what a gesture
// on it sends.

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
        expect(document.querySelector('[data-chart-counts]')).toHaveTextContent('4 people · 2 agents · 4 teams')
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

    it('opens a box beside the chart, follows whom it reports to, and closes on Escape', async () => {
        mount()
        fireEvent.click((await screen.findAllByRole('button', { name: 'Frontend Engineer' }))[0]!)
        const panel = await screen.findByRole('complementary', { name: 'Role Frontend Engineer' })
        fireEvent.click(within(panel).getAllByRole('button').find((b) => b.textContent === 'Frontend Lead · Tushar · frontend')!)
        expect(await screen.findByRole('complementary', { name: 'Role Frontend Lead' })).toBeInTheDocument()
        fireEvent.keyDown(window, { key: 'Escape' })
        expect(screen.queryByRole('complementary', { name: /^Role / })).toBeNull()
    })

    it('opens a team’s channel from its name, and a manual as a file there', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'sales' }))
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-sales')
        fireEvent.click(screen.getAllByRole('button', { name: 'Frontend Engineer' })[0]!)
        fireEvent.click(await screen.findByRole('button', { name: 'Open the file' }))
        expect(onOpenSpace).toHaveBeenLastCalledWith('s-frontend', { kind: 'file', assetId: 'a-fe' })
    })

    it('shows an empty chart as the canvas, saying how to start, and why when the chart could not be read', async () => {
        chart = { positions: [], teams: [] }
        const { unmount } = mount()
        const canvas = await screen.findByRole('group', { name: 'Org chart canvas' })
        expect(canvas).toHaveTextContent('Drag a person or an agent here to start. Drag one onto another to make it report to them.')
        expect(screen.getByRole('complementary', { name: 'Chart palette' })).toBeInTheDocument()
        // A template is a set of empty boxes: there are none to start from (2026-12-03, Arjun: "there are no seats").
        expect(screen.queryByRole('button', { name: /template/i })).toBeNull()
        expect(screen.queryByRole('group', { name: 'Zoom' })).toBeNull()
        unmount()
        resetChartStore()
        chart = new Error('not found')
        mount()
        expect(await screen.findByRole('alert')).toHaveTextContent('The org chart could not be read: not found')
    })

    it('offers Plan changes, a draft with no templates, a bar, and nothing sent', async () => {
        mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Plan changes' }))
        expect(screen.getByRole('region', { name: 'Draft' })).toHaveTextContent('No changes yet')
        expect(screen.queryByRole('button', { name: /template/i })).toBeNull()
        expect(getDraftSession('org')?.history.ops).toEqual([])
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByRole('button', { name: 'Plan changes' })).toBeInTheDocument()
    })

    it('reads nothing while the page is hidden', async () => {
        render(<ChartView org={org} active={false} onOpenSpace={onOpenSpace} />)
        await waitFor(() => expect(screen.getByText('Loading…')).toBeInTheDocument())
        expect(invoke).not.toHaveBeenCalled()
    })
})

// Editing in place (2026-12-02), connected on the canvas (2026-12-03, Arjun): a gesture is one batch, applied at once.
describe('the chart edited in place', () => {
    const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
    const tile = (memberId: string) => document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
    const handle = (id: string) => document.querySelector<HTMLElement>(`[data-connect="${id}"]`)!
    const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => (args as { ops: spaces.ChartOp[] }).ops)
    const menu = (id: string) => fireEvent.keyDown(within(box(id)).getByRole('button', { name: /^Options for / }), { key: 'Enter' })
    function drag(from: HTMLElement, onto: HTMLElement, init: { altKey?: boolean } = {}) {
        const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
        fireEvent.dragStart(from, { dataTransfer })
        fireEvent.dragOver(onto, { dataTransfer })
        const dropped = createEvent.drop(onto, { dataTransfer })
        Object.defineProperty(dropped, 'altKey', { value: init.altKey === true })
        fireEvent(onto, dropped)
        fireEvent.dragEnd(from, { dataTransfer })
    }
    const undoLast = async () => {
        const [, , , action] = vi.mocked(toast).mock.calls.filter(([, type]) => type === 'success').at(-1)!
        expect(action?.label).toBe('Undo')
        await act(async () => { action!.onClick() })
    }
    const canvas = () => screen.getByRole('group', { name: 'Org chart canvas' })

    it('shows the palette, with Add agent and no Position block or template, to a member who can change the chart, and not to one who holds nothing', async () => {
        const onOpenAgents = vi.fn()
        const { unmount } = render(<ChartView org={org} onOpenSpace={onOpenSpace} onOpenAgents={onOpenAgents} />)
        await screen.findByRole('region', { name: 'Team product' })
        const palette = screen.getByRole('complementary', { name: 'Chart palette' })
        expect(palette.querySelector('[data-palette-block]')).toBeNull()
        expect(within(palette).queryByRole('button', { name: /template/i })).toBeNull()
        fireEvent.click(within(palette).getByRole('button', { name: 'Add agent' }))
        expect(onOpenAgents).toHaveBeenCalled()
        unmount()
        render(<ChartView org={{ ...org, memberId: 'guest' } as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        await screen.findByRole('region', { name: 'Team product' })
        expect(screen.queryByRole('complementary', { name: 'Chart palette' })).toBeNull()
    })

    it('makes whoever is dropped on a box report to it, titled after them, as one batch; Undo removes it by the id Harbor gave it', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('quill'), box('p-be-lead'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Quill', reportsTo: 'p-be-lead', holder: 'quill' }]]))
        expect(vi.mocked(toast).mock.calls.at(-1)!.slice(0, 2)).toEqual(['1 box added applied', 'success'])
        // No title to type: it is applied as it is dropped.
        expect(screen.queryByLabelText('Role')).toBeNull()
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'remove_position', position: 'new:p001' }]))
    })

    it('makes a report of whoever is dropped on an empty box from before: there is nothing to fill', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('tushar'), box('p-sdr-3'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Tushar', reportsTo: 'p-sdr-3', holder: 'tushar' }]]))
    })

    it('replaces who is in a box with Alt held, or from Replace with…, and Undo puts them back', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }]]))
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'gagan' }]))
        menu('p-sdr-1')
        expect(screen.queryByRole('menuitem', { name: 'Empty' })).toBeNull()
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Replace with…' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /^Quill/ }))
        await waitFor(() => expect(sent('spaces:applyChart')[2]).toEqual([{ op: 'update_position', position: 'p-sdr-1', holder: 'quill' }]))
    })

    it('puts a person dropped on the canvas at the top, at once', async () => {
        chart = { positions: [], teams: [] }
        mount()
        const empty = await screen.findByRole('group', { name: 'Org chart canvas' })
        drag(tile('tushar'), empty)
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Tushar', holder: 'tushar' }]]))
    })

    it('keeps an agent dropped on the canvas loose and unsent, marked Not connected, and sends it once it is connected', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('quill'), canvas())
        const loose = document.querySelector<HTMLElement>('[data-loose="true"]')!
        expect(loose).toHaveTextContent('Not connected — drag it onto whom it reports to')
        expect(sent('spaces:applyChart')).toEqual([])
        // Its handle onto the canvas leaves it loose; onto a box, it is made there.
        drag(within(loose).getByRole('img', { name: 'Connect Quill' }), canvas())
        expect(sent('spaces:applyChart')).toEqual([])
        drag(loose, box('p-fe-lead'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'create_position', ref: 'new:p001', title: 'Quill', reportsTo: 'p-fe-lead', holder: 'quill' }]]))
        expect(document.querySelector('[data-loose="true"]')).toBeNull()
    })

    it('refuses an agent’s box at the top when its handle is dragged onto the canvas, and moves a person’s there', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(handle('p-be-lead'), canvas())
        expect(toast).toHaveBeenCalledWith('An agent reports to someone: drag it onto whom it reports to.', 'info')
        expect(sent('spaces:applyChart')).toEqual([])
        // A person with no one under them, to the top: the channel changes (product's to general's), so it asks first.
        drag(handle('p-pa'), canvas())
        const dialog = await screen.findByRole('dialog', { name: 'Move Analyst to the top of the chart?' })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-pa', reportsTo: null }]]))
    })

    it('selects a line and disconnects it with Delete, as one batch with Undo', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        const line = screen.getAllByRole('button', { name: 'Line from SDR to Head of Sales' })[0]!
        fireEvent.click(line)
        expect(line).toHaveAttribute('aria-pressed', 'true')
        fireEvent.keyDown(window, { key: 'Delete' })
        // The SDR goes from sales's channel to the default one: a move that asks first.
        fireEvent.click(within(await screen.findByRole('dialog', { name: 'Move SDR to the top of the chart?' })).getByRole('button', { name: 'Move' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-sdr-1', reportsTo: null }]]))
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'update_position', position: 'p-sdr-1', reportsTo: 'p-sales' }]))
    })

    it('reconnects a box with no one under it, within its channel, at once; one with others under it asks first', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        // The second engineer to the first, both in frontend: nothing moves channel, so nothing to ask.
        drag(handle('p-fe-2'), box('p-fe-1'))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'update_position', position: 'p-fe-2', reportsTo: 'p-fe-1' }]]))
        drag(box('p-fe-lead'), box('p-sales'))
        const moving = await screen.findByRole('dialog', { name: 'Connect Frontend Lead to Head of Sales?' })
        expect(moving).toHaveTextContent('Frontend Lead (Tushar) now reports to Head of Sales, with the')
        fireEvent.click(within(moving).getByRole('button', { name: 'Cancel' }))
        expect(sent('spaces:applyChart')).toHaveLength(1)
    })

    it('asks before removing someone from the chart, saying what happens', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        menu('p-sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chart' }))
        const removing = await screen.findByRole('dialog', { name: 'Remove Head of Sales from the chart?' })
        expect(removing).toHaveTextContent('Head of Sales is removed. Its 3 reports now report to no one, at the top of the chart.')
        fireEvent.click(within(removing).getByRole('button', { name: 'Remove from chart' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'remove_position', position: 'p-sales' }]]))
    })

    it('names a team in place as one batch, and Undo takes the name off by the id Harbor gave it', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        menu('p-ops')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Name a team…' }))
        const dialog = await screen.findByRole('dialog', { name: 'Name a team on Ops Lead' })
        fireEvent.change(within(dialog).getByPlaceholderText('Team name'), { target: { value: 'ops' } })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Name team' }))
        await waitFor(() => expect(sent('spaces:applyChart')).toEqual([[{ op: 'name_team', position: 'p-ops', ref: 'new:t001', name: 'ops', visibility: 'open' }]]))
        await undoLast()
        await waitFor(() => expect(sent('spaces:applyChart')[1]).toEqual([{ op: 'unname_team', team: 'new:t001' }]))
    })

    it('shows Harbor’s refusal in its own words and reads the chart again, which stays as it was', async () => {
        refusal = 'join sales to change it on the chart: a change to the chart is an act in its channel'
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        const reads = invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        await waitFor(() => expect(toast).toHaveBeenCalledWith(refusal, 'error'))
        await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'spaces:getChart').length).toBeGreaterThan(reads))
        expect(within(box('p-sdr-2')).getByText('Gagan')).toBeInTheDocument()
    })

    it('opens the propose dialog with the one change in it for a member Harbor would not take it from', async () => {
        // Priya is an SDR and the Ops Lead: above no one in frontend. She is in #sales.
        render(<ChartView org={{ ...org, memberId: 'priya' } as unknown as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('gagan'), box('p-fe-2'), { altKey: true })
        const dialog = await screen.findByRole('dialog', { name: 'Review and propose' })
        expect(dialog.querySelector('[data-review-summary]')).toHaveTextContent('1 change.')
        expect(within(dialog).getByRole('region', { name: 'Who replaces whom' })).toHaveTextContent('Frontend Engineer: Quill → Gagan.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Propose' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:proposeChart', { orgId: 'org', spaceId: 's-sales', ops: [{ op: 'update_position', position: 'p-fe-2', holder: 'gagan' }] }))
        expect(sent('spaces:applyChart')).toEqual([])
    })

    it('refuses every gesture that would put someone below a box they hold, in words, and sends nothing (2026-12-04)', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        const refused = (text: string) => expect(toast).toHaveBeenLastCalledWith(text, 'info')
        // A drop on a box: Arjun, the Product Manager, onto Tushar, who reports to him.
        drag(tile('arjun'), box('p-fe-lead'))
        refused('Arjun is already above Tushar.')
        // Alt-drop: Tushar into the box of Quill, who reports to him.
        drag(tile('tushar'), box('p-fe-2'), { altKey: true })
        refused('Tushar cannot report to Tushar.')
        // Replace with…: Scout into the Product Manager's box, above Tushar and the Frontend Engineer box Scout holds under him.
        menu('p-pm')
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Replace with…' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /^Scout/ }))
        refused('Scout is already below Tushar.')
        // A handle onto a box: Scout's Backend Lead box under his own Frontend Engineer box.
        drag(handle('p-be-lead'), box('p-fe-1'))
        refused('Scout cannot report to Scout.')
        // Reports to…: the Head of Sales (Arjun) under Tushar, who reports to Arjun's other box.
        menu('p-sales')
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Reports to…' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /^Frontend Lead/ }))
        refused('Arjun is already above Tushar.')
        // A loose agent connected: Scout, onto his own Frontend Engineer box. It stays loose.
        drag(tile('scout'), canvas())
        drag(document.querySelector<HTMLElement>('[data-loose] [data-connect]')!, box('p-fe-1'))
        refused('Scout cannot report to Scout.')
        expect(document.querySelector('[data-loose="true"]')).not.toBeNull()
        expect(sent('spaces:applyChart')).toEqual([])
    })

    it('still shows Harbor’s own words when it refuses a loop the app did not see', async () => {
        refusal = 'Ada is already above Scout'
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        await waitFor(() => expect(toast).toHaveBeenCalledWith('Ada is already above Scout', 'error'))
    })

    it('says nothing of positions, seats or vacancies in what it shows (2026-12-03)', async () => {
        mount()
        await screen.findByRole('region', { name: 'Team product' })
        menu('p-sales')
        const text = [document.body.textContent ?? '', ...[...document.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((el) => ['aria-label', 'title', 'placeholder'].map((a) => el.getAttribute(a) ?? ''))].join(' ')
        expect(text).not.toMatch(/position|\bseats?\b|vacan/i)
        // "Open" only as a verb on a channel or a file, "open" only of tasks: never of a box.
        expect(text).not.toMatch(/\bOpen\b(?! #| the file)|\bopen\b(?! tasks?\b)/)
    })
})
