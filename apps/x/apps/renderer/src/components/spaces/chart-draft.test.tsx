import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spaces } from '@x/shared'

vi.mock('@/lib/toast', () => ({ toast: vi.fn() }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/hooks/use-spaces', () => ({ refreshSpacesOrgs: vi.fn(async () => {}) }))
vi.mock('@/hooks/use-space-members', () => ({ useSpaceRosters: () => new Map(), refreshMembers: vi.fn() }))
vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: () => <span data-testid="avatar" />, AgentBadge: () => null }))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <div data-testid="markdown">{body}</div> }))

import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { refreshSpacesOrgs } from '@/hooks/use-spaces'
import { resetChartStore } from '@/lib/spaces-chart'
import { getDraftSession, resetDraftSessions, startDraft, useDraftSession } from '@/lib/spaces-chart-draft'
import { MEMBERS, memberMap, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { toast } from '@/lib/toast'
import { ChartDraft, accepts } from './chart-draft'

// The chart as a draft, Plan changes (2026-12-01; positions and named teams
// since 2026-12-02; connections made on the canvas, and no seats, since
// 2026-12-03): every drop, line and menu item becomes the batch, nothing is
// sent until Apply, and a refusal keeps the draft.

// The member is in every team's channel, as whoever changes the chart must be, the default space, and one space no team is in.
// A team's channel is `s-<team>` (spaces-chart-fixtures), never the team's own id.
const space = (name: string) => ({ id: `s-${name}`, name, visibility: 'open' })
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: ['sales', 'product', 'frontend', 'backend', 'general', 'lobby'].map(space), directs: [], directLabels: {} } as unknown as OrgWithSpaces
let refusal: string | null
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (refusal) throw new Error(refusal)
    if (channel === 'spaces:applyChart') return { chart: sampleChart(), created: { positions: {}, teams: {} } }
    if (channel === 'spaces:proposeChart') return { proposal: {}, message: {} }
    if (channel === 'spaces:listTasks') return { tasks: [], refs: [] }
    if (channel === 'spaces:joinSpace') return { space: {} }
    throw new Error(`unexpected ${channel}`)
})
const onOpenSpace = vi.fn()
const onOpenAgents = vi.fn()

function Harness({ self, in: memberOf }: { self: { memberId: string; admin: boolean }; in?: string[] }) {
    const session = useDraftSession('org')
    if (!session) return <p>no draft</p>
    const mine = { ...org, memberId: self.memberId, ...(memberOf ? { spaces: memberOf.map(space) } : {}) } as OrgWithSpaces
    return <div className="flex flex-col"><ChartDraft org={mine} chart={sampleChart()} roster={MEMBERS} members={memberMap()} self={self} session={session} filter="everyone" onOpenSpace={onOpenSpace} onOpenAgents={onOpenAgents} /></div>
}
function mount(ops: spaces.ChartOp[] = [], self = { memberId: 'arjun', admin: true }, proposal?: spaces.ChartProposal, memberOf?: string[]) {
    startDraft('org', ops, proposal)
    return render(<Harness self={self} in={memberOf} />)
}
const ops = (): spaces.ChartOp[] => getDraftSession('org')!.history.ops
const teamPanel = (name: string) => screen.getByRole('region', { name: `Team ${name}` })
const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
const tile = (memberId: string) => document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
const handle = (id: string) => document.querySelector<HTMLElement>(`[data-connect="${id}"]`)!
const canvas = () => screen.getByRole('group', { name: 'Org chart canvas' })
const count = () => document.querySelector('[data-draft-count]')!.textContent
/** Pick `from` up and drop it on `onto`, as the browser's own drag does. */
function drag(from: HTMLElement, onto: HTMLElement, init: { altKey?: boolean } = {}) {
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    fireEvent.dragStart(from, { dataTransfer })
    fireEvent.dragOver(onto, { dataTransfer })
    // jsdom has no DragEvent, so the modifier a real drop carries is put on the event by hand.
    const dropped = createEvent.drop(onto, { dataTransfer })
    Object.defineProperty(dropped, 'altKey', { value: init.altKey === true })
    fireEvent(onto, dropped)
    fireEvent.dragEnd(from, { dataTransfer })
}
/** Open a box's ⋯ menu by the box, since several boxes may share a title. */
const boxMenu = (id: string) => fireEvent.keyDown(within(box(id)).getByRole('button', { name: /^Options for / }), { key: 'Enter' })
const menuItems = () => screen.getAllByRole('menuitem').map((item) => item.textContent)
/** What the page says, in words and in the names a screen reader reads. */
const words = () => [document.body.textContent ?? '', ...[...document.querySelectorAll('[aria-label],[title],[placeholder]')].flatMap((el) => ['aria-label', 'title', 'placeholder'].map((a) => el.getAttribute(a) ?? ''))].join(' ')

beforeEach(() => {
    resetDraftSessions()
    resetChartStore()
    resetTaskStore()
    refusal = null
    invoke.mockClear()
    onOpenSpace.mockClear()
    vi.mocked(toast).mockClear()
    vi.mocked(refreshSpacesOrgs).mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(cleanup)

describe('where a drag can land', () => {
    it('anyone or any box on the canvas, on a box, never a box on itself, on a loose box, or in an archived channel', () => {
        expect(accepts(null, { kind: 'canvas' })).toBe(false)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'canvas' })).toBe(true)
        expect(accepts({ kind: 'position', id: 'a' }, { kind: 'canvas' })).toBe(true)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'position', id: 'p' })).toBe(true)
        expect(accepts({ kind: 'position', id: 'p' }, { kind: 'position', id: 'p' })).toBe(false)
        expect(accepts({ kind: 'position', id: 'p' }, { kind: 'position', id: 'q' })).toBe(true)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'position', id: 'loose:1' })).toBe(false)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'position', id: 'p' }, new Set(['p']))).toBe(false)
    })
})

describe('the chart as a draft', () => {
    it('starts with no changes and sends nothing', () => {
        mount()
        expect(count()).toBe('No changes yet')
        expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('draws a draft it was opened on, marks what is pending, and counts it in its own words', () => {
        mount([{ op: 'create_position', ref: 'new:qa', title: 'QA Lead', reportsTo: 'p-pm', holder: 'scout' }, { op: 'name_team', position: 'new:qa', ref: 'new:t', name: 'qa' }, { op: 'update_position', position: 'p-fe-2', holder: 'priya' }])
        expect(count()).toBe('1 box added, 1 team and 1 change')
        expect(teamPanel('qa').querySelector('header')).toHaveAttribute('data-pending', 'true')
        expect(box('new:qa')).toHaveAttribute('data-pending', 'true')
        expect(box('p-pm')).not.toHaveAttribute('data-pending')
        expect(within(box('p-fe-2')).getByText('Priya')).toBeInTheDocument()
    })

    it('makes whoever is dropped on a box report to it, titled after them; Alt puts them in the box instead (2026-12-03)', () => {
        mount()
        drag(tile('scout'), box('p-sales'))
        expect(ops()).toEqual([{ op: 'create_position', ref: 'new:p001', title: 'Scout', reportsTo: 'p-sales', holder: 'scout' }])
        // Even an empty box from before takes them as a report: there is nothing to fill.
        drag(tile('tushar'), box('p-sdr-3'))
        expect(ops()).toContainEqual({ op: 'create_position', ref: 'new:p002', title: 'Tushar', reportsTo: 'p-sdr-3', holder: 'tushar' })
        drag(tile('tushar'), box('p-sdr-1'), { altKey: true })
        expect(ops()).toContainEqual({ op: 'update_position', position: 'p-sdr-1', holder: 'tushar' })
        // No title prompt: it applies at once.
        expect(screen.queryByLabelText('Role')).toBeNull()
    })

    it('puts a person dropped on the canvas at the top, and keeps an agent there loose, unsent, until it is connected', () => {
        mount()
        drag(tile('gagan'), canvas())
        expect(ops()).toEqual([{ op: 'create_position', ref: 'new:p001', title: 'Gagan', holder: 'gagan' }])
        drag(tile('quill'), canvas())
        expect(ops()).toHaveLength(1)
        const loose = document.querySelector<HTMLElement>('[data-loose="true"]')!
        expect(loose).toHaveTextContent('Not connected — drag it onto whom it reports to')
        // Its handle dragged onto a box connects it: only then is it in the batch.
        drag(within(loose).getByRole('img', { name: 'Connect Quill' }), box('p-be-lead'))
        expect(ops()).toContainEqual({ op: 'create_position', ref: 'new:p002', title: 'Quill', reportsTo: 'p-be-lead', holder: 'quill' })
        expect(document.querySelector('[data-loose="true"]')).toBeNull()
        // One dismissed is gone, and was never sent.
        drag(tile('scout'), canvas())
        fireEvent.keyDown(within(document.querySelector<HTMLElement>('[data-loose="true"]')!).getByRole('button', { name: 'Options for Scout' }), { key: 'Enter' })
        expect(menuItems()).toEqual(['Remove from chart'])
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chart' }))
        expect(document.querySelector('[data-loose="true"]')).toBeNull()
        expect(ops()).toHaveLength(2)
    })

    it('connects a box to another by dragging it or its handle, and to the top of the chart only when a person is in it', () => {
        mount()
        drag(handle('p-pa'), box('p-sales'))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-pa', reportsTo: 'p-sales' }])
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        drag(box('p-pa'), box('p-sales'))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-pa', reportsTo: 'p-sales' }])
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        // An agent reports to someone: its handle onto the canvas is refused.
        drag(handle('p-be-lead'), canvas())
        expect(toast).toHaveBeenCalledWith('An agent reports to someone: drag it onto whom it reports to.', 'info')
        expect(ops()).toEqual([])
        drag(handle('p-pa'), canvas())
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-pa', reportsTo: null }])
        // Never under itself.
        drag(box('p-pm'), box('p-fe-lead'))
        expect(toast).toHaveBeenCalledWith('Product Manager cannot report to itself or to anyone under it.', 'info')
    })

    it('selects a line and disconnects it with Delete, with the same rule for an agent', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Line from Analyst to Product Manager' }))
        fireEvent.keyDown(window, { key: 'Delete' })
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-pa', reportsTo: null }])
        fireEvent.click(screen.getByRole('button', { name: 'Line from Backend Lead to Product Manager' }))
        fireEvent.keyDown(window, { key: 'Backspace' })
        expect(toast).toHaveBeenCalledWith('An agent reports to someone: drag it onto whom it reports to.', 'info')
        expect(ops()).toHaveLength(1)
    })

    it('offers Rename role, Replace with…, Reports to… and Remove from chart; no Empty, and nothing on an empty box but Remove', async () => {
        mount()
        boxMenu('p-sales')
        expect(menuItems()).toEqual(['Rename role', 'Replace with…', 'Reports to…', 'Team settings…', 'Remove from chart'])
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Replace with…' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /^Tushar/ }))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sales', holder: 'tushar' }])
        boxMenu('p-pa')
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Reports to…' }), { key: 'ArrowRight' })
        fireEvent.click(await screen.findByRole('menuitem', { name: /^Head of Sales/ }))
        expect(ops()).toContainEqual({ op: 'update_position', position: 'p-pa', reportsTo: 'p-sales' })
        boxMenu('p-sdr-3')
        expect(menuItems()).toEqual(['Remove from chart'])
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chart' }))
        expect(ops()).toContainEqual({ op: 'remove_position', position: 'p-sdr-3' })
        boxMenu('p-be-lead')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chart' }))
        expect(ops()).toContainEqual({ op: 'remove_position', position: 'p-be-lead' })
        expect(screen.queryByRole('region', { name: 'Team backend' })).toBeNull()
    })

    it('names a team from a box’s menu: its own autonomous channel, a regular one, or one it shares', async () => {
        const nameOn = async (id: string, title: string, name: string, pick: (dialog: HTMLElement) => void) => {
            boxMenu(id)
            fireEvent.click(screen.getByRole('menuitem', { name: 'Name a team…' }))
            const dialog = await screen.findByRole('dialog', { name: `Name a team on ${title}` })
            fireEvent.change(within(dialog).getByPlaceholderText('Team name'), { target: { value: name } })
            pick(dialog)
            fireEvent.click(within(dialog).getByRole('button', { name: 'Name team' }))
        }
        mount()
        await nameOn('p-ops', 'Ops Lead', 'ops', () => {})
        expect(ops()).toEqual([{ op: 'name_team', position: 'p-ops', ref: 'new:t001', name: 'ops', visibility: 'open' }])
        expect(within(teamPanel('ops')).getByRole('img', { name: 'Autonomous channel' })).toBeInTheDocument()
        await nameOn('p-pa', 'Analyst', 'data', (dialog) => {
            fireEvent.click(within(dialog).getByRole('radio', { name: /^Its own regular channel/ }))
            fireEvent.click(within(dialog).getByRole('radio', { name: /^Private/ }))
        })
        expect(ops()).toContainEqual({ op: 'name_team', position: 'p-pa', ref: 'new:t002', name: 'data', visibility: 'private', autonomous: false })
        Element.prototype.scrollIntoView ??= () => {}
        await nameOn('p-sdr-1', 'SDR', 'sdrs', (dialog) => {
            fireEvent.click(within(dialog).getByRole('radio', { name: /^Share an existing channel/ }))
            expect(within(dialog).queryByRole('radio', { name: /^Private/ })).toBeNull()
            fireEvent.click(within(dialog).getByRole('combobox', { name: 'Channel to share' }))
            fireEvent.click(screen.getByRole('option', { name: '#lobby' }))
        })
        expect(ops()).toContainEqual({ op: 'name_team', position: 'p-sdr-1', ref: 'new:t003', name: 'sdrs', space: 's-lobby' })
        expect(within(teamPanel('sdrs')).getByText('in #lobby')).toBeInTheDocument()
    })

    it('changes a team from its settings: renames it, moves its channel, or takes its name off', async () => {
        Element.prototype.scrollIntoView ??= () => {}
        mount()
        boxMenu('p-sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Team settings…' }))
        let dialog = await screen.findByRole('dialog', { name: 'sales: team settings' })
        fireEvent.change(within(dialog).getByPlaceholderText('Team name'), { target: { value: 'revenue' } })
        fireEvent.click(within(dialog).getByRole('radio', { name: /^Move to another channel/ }))
        fireEvent.click(within(dialog).getByRole('combobox', { name: 'Channel to share' }))
        fireEvent.click(screen.getByRole('option', { name: /^frontend/ }))
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
        expect(ops()).toEqual([{ op: 'update_team', team: 'sales', name: 'revenue', space: 's-frontend' }])
        boxMenu('p-sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Team settings…' }))
        dialog = await screen.findByRole('dialog', { name: 'revenue: team settings' })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Take the name off' }))
        expect(ops()).toEqual([{ op: 'unname_team', team: 'sales' }])
    })

    it('refuses a drop that would put someone below a box they hold, and leaves the draft as it was (2026-12-04)', () => {
        mount()
        drag(tile('arjun'), box('p-fe-1'))
        expect(toast).toHaveBeenCalledWith('Arjun is already above Scout.', 'info')
        expect(ops()).toEqual([])
    })

    it('flags a proposal that puts someone below themselves as a problem on the lower box', () => {
        mount([{ op: 'update_position', position: 'p-sales', reportsTo: 'p-ops' }])
        expect(box('p-sdr-1')).toHaveAttribute('data-problem', 'true')
        fireEvent.click(document.querySelector<HTMLElement>('[data-draft-problems]')!)
        expect(within(screen.getByRole('dialog')).getByRole('region', { name: 'Problems' })).toHaveTextContent('Priya is already below Arjun.')
    })

    it('renames a role where it stands', () => {
        mount()
        fireEvent.doubleClick(within(box('p-sales')).getByRole('button', { name: 'Head of Sales' }))
        const title = screen.getByLabelText('Role')
        fireEvent.change(title, { target: { value: 'Chief Revenue Officer' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sales', title: 'Chief Revenue Officer' }])
    })

    it('undoes and redoes, from the bar and from the keyboard', () => {
        mount()
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        drag(tile('scout'), box('p-sdr-1'), { altKey: true })
        expect(ops()).toHaveLength(2)
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
        expect(ops()).toEqual([])
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true })
        fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
        expect(ops()).toHaveLength(2)
    })

    it('has Add agent, which opens the Agents page, and no template, no Position block and no empty boxes to make (2026-12-03)', () => {
        mount()
        expect(screen.queryByRole('button', { name: 'Start from a template' })).toBeNull()
        expect(document.querySelector('[data-palette-block]')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Add agent' }))
        expect(onOpenAgents).toHaveBeenCalled()
    })

    it('says nothing of positions, seats or vacancies, anywhere it can be read (2026-12-03)', async () => {
        mount()
        boxMenu('p-sales')
        expect(words()).not.toMatch(/position|\bseats?\b|vacan/i)
        // "open" only of tasks: never of a box.
        expect(words()).not.toMatch(/\bOpen\b(?! #| the file)|\bopen\b(?! tasks?\b)/)
    })
})

describe('review and apply', () => {
    it('says what will happen in words, applies the batch once, and closes the draft', async () => {
        mount()
        drag(tile('tushar'), box('p-sdr-1'), { altKey: true })
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        const dialog = screen.getByRole('dialog')
        expect(dialog.querySelector('[data-review-summary]')).toHaveTextContent('1 change.')
        expect(within(dialog).getByRole('region', { name: 'Who replaces whom' })).toHaveTextContent('SDR: Priya → Tushar.')
        expect(words()).not.toMatch(/position/i)
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:applyChart', { orgId: 'org', ops: [{ op: 'update_position', position: 'p-sdr-1', holder: 'tushar' }] })
        expect(toast).toHaveBeenCalledWith('Applied: 1 change', 'success')
        expect(refreshSpacesOrgs).toHaveBeenCalled()
    })

    it('lists the problems it can see, and still lets Harbor be the judge: its refusal is shown and the draft is kept', async () => {
        refusal = 'a position at the top of the chart is held by a person: Quill needs one'
        // A box at the top held by an agent, as a proposal might bring.
        mount([{ op: 'create_position', ref: 'new:q', title: 'Quill', holder: 'quill' }])
        fireEvent.click(document.querySelector<HTMLElement>('[data-draft-problems]')!)
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Problems' })).toHaveTextContent('Quill is at the top of the chart, so it is held by a person: Quill is an agent.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
        expect(await within(dialog).findByRole('alert')).toHaveTextContent(refusal)
        fireEvent.click(within(dialog).getByRole('button', { name: 'Back to the draft' }))
        expect(count()).toBe('1 box added')
    })

    it('asks an admin too to be in a channel before changing what is in it, and joins an open one from the review', async () => {
        // Arjun is an admin, but not in #sales.
        mount([], { memberId: 'arjun', admin: true }, undefined, ['product', 'frontend', 'backend'])
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        expect(document.querySelector('[data-draft-problems]')).toHaveTextContent('1 problem')
        expect(box('p-sdr-2')).toHaveAttribute('data-problem', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Problems' })).toHaveTextContent('Join #sales first: a change to the chart is an act in its channel.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Join #sales' }))
        await waitFor(() => expect(refreshSpacesOrgs).toHaveBeenCalled())
        expect(invoke).toHaveBeenCalledWith('spaces:joinSpace', { orgId: 'org', spaceId: 's-sales' })
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('sends a proposal’s id with what is applied, adjusted or not', async () => {
        const proposal: spaces.ChartProposal = { id: 'PR1', spaceId: 's-sales', messageId: 'M1', ops: [{ op: 'create_position', reportsTo: 'p-sales', title: 'Closer', holder: 'tushar' }, { op: 'create_position', reportsTo: 'p-sales', title: 'Closer', holder: 'gagan' }], state: 'open', by: { memberId: 'priya', actingMode: 'direct' }, at: '2026-12-01T10:00:00.000Z' }
        mount(proposal.ops, { memberId: 'arjun', admin: true }, proposal)
        expect(count()).toBe('2 boxes added')
        expect(screen.getByText('from Priya’s proposal')).toBeInTheDocument()
        boxMenu('new:p001-00')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from chart' }))
        expect(count()).toBe('1 box added')
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:applyChart', { orgId: 'org', ops: [{ op: 'create_position', ref: 'new:p000-00', title: 'Closer', reportsTo: 'p-sales', holder: 'tushar' }], proposal: { spaceId: 's-sales', id: 'PR1' } })
    })

    it('offers Propose in place of Apply to a member who is above none of what the draft changes', async () => {
        // Priya is an SDR and the Ops Lead: above no other SDR. She is in #lobby and #sales.
        mount([], { memberId: 'priya', admin: false }, undefined, ['lobby', 'sales'])
        drag(tile('tushar'), box('p-sdr-2'), { altKey: true })
        fireEvent.click(screen.getByRole('button', { name: 'Review and propose' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Propose' })).toHaveTextContent('Only an admin, or a person above SDR on the chart, can change it.')
        expect(within(dialog).queryByRole('button', { name: 'Apply' })).toBeNull()
        fireEvent.change(within(dialog).getByLabelText('A note for whoever applies it'), { target: { value: 'Tushar wants to try sales.' } })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Propose' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:proposeChart', { orgId: 'org', spaceId: 's-sales', ops: [{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }], note: 'Tushar wants to try sales.' })
        expect(onOpenSpace).toHaveBeenCalledWith('s-sales')
    })

    it('asks before discarding a draft with changes, and drops an empty one at once', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByText('no draft')).toBeInTheDocument()
        cleanup()
        mount()
        drag(tile('gagan'), canvas())
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        const asked = await screen.findByRole('alertdialog')
        expect(asked).toHaveTextContent('1 box added will be dropped.')
        await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Discard' })) })
        expect(screen.getByText('no draft')).toBeInTheDocument()
    })
})
