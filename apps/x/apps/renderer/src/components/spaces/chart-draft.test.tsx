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

// The chart as a draft (2026-12-01): every drop, menu and rename becomes the
// batch, nothing is sent until Apply, and a refusal keeps the draft.

// The member is in every pod's channel, as whoever changes a pod must be, and in one space that is not a pod.
// A pod's channel is `s-<pod>` (spaces-chart-fixtures), never the pod's own id (2026-12-02).
const space = (name: string) => ({ id: `s-${name}`, name, visibility: 'open' })
const org = { id: 'org', name: 'Acme', address: 'acme.example', memberId: 'arjun', spaces: ['sales', 'product', 'frontend', 'backend', 'lobby'].map(space), directs: [], directLabels: {} } as unknown as OrgWithSpaces
let refusal: string | null
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (refusal) throw new Error(refusal)
    if (channel === 'spaces:applyChart') return { chart: sampleChart(), created: { pods: {}, positions: {} } }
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
const pod = (name: string) => screen.getByRole('region', { name: `Pod ${name}` })
const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
const tile = (memberId: string) => document.querySelector<HTMLElement>(`[data-palette-member="${memberId}"]`)!
const block = (kind: 'pod' | 'position') => document.querySelector<HTMLElement>(`[data-palette-block="${kind}"]`)!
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
const menu = (label: string) => fireEvent.keyDown(screen.getByRole('button', { name: label }), { key: 'Enter' })
const openRun = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }))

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
    it('follows what each thing is: pods on the canvas or a pod, members on positions, nothing on itself', () => {
        expect(accepts(null, { kind: 'canvas' })).toBe(false)
        expect(accepts({ kind: 'new-pod' }, { kind: 'canvas' })).toBe(true)
        expect(accepts({ kind: 'new-position' }, { kind: 'canvas' })).toBe(false)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'canvas' })).toBe(false)
        expect(accepts({ kind: 'pod', id: 'a' }, { kind: 'pod', id: 'a' })).toBe(false)
        expect(accepts({ kind: 'pod', id: 'a' }, { kind: 'pod', id: 'b' })).toBe(true)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'position', id: 'p' })).toBe(true)
        expect(accepts({ kind: 'position', id: 'p' }, { kind: 'position', id: 'q' })).toBe(false)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'run', podId: 'a', title: 'SDR' })).toBe(true)
        // An archived pod is not changed, but a pod can go under it.
        const archived = new Set(['a'])
        expect(accepts({ kind: 'new-pod' }, { kind: 'pod', id: 'a' }, archived)).toBe(true)
        expect(accepts({ kind: 'pod', id: 'b' }, { kind: 'pod', id: 'a' }, archived)).toBe(true)
        expect(accepts({ kind: 'new-position' }, { kind: 'pod', id: 'a' }, archived)).toBe(false)
        expect(accepts({ kind: 'member', id: 'm' }, { kind: 'pod', id: 'a' }, archived)).toBe(false)
        expect(accepts({ kind: 'position', id: 'p' }, { kind: 'pod', id: 'a' }, archived)).toBe(false)
    })
})

describe('the chart as a draft', () => {
    it('starts with no changes and sends nothing', () => {
        mount()
        expect(count()).toBe('No changes yet')
        expect(screen.getByRole('button', { name: 'Review and apply' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()
        expect(screen.getByText('Nothing is sent until you apply it.')).toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('draws a draft it was opened on, marks what is pending, and counts it in the protocol’s own words', () => {
        mount([{ op: 'create_pod', ref: 'new:qa', name: 'qa', parent: 'product', lead: { title: 'QA Lead', holder: 'scout' } }, { op: 'update_position', position: 'p-fe-2', holder: 'priya' }])
        expect(count()).toBe('1 pod, 1 position and 1 change')
        expect(pod('qa')).toHaveAttribute('data-pending', 'true')
        expect(pod('product')).not.toHaveAttribute('data-pending')
        openRun(/Frontend Engineer × 2/)
        expect(box('p-fe-2')).toHaveAttribute('data-pending', 'true')
        expect(box('p-fe-1')).not.toHaveAttribute('data-pending')
        expect(within(box('p-fe-2')).getByText('Priya')).toBeInTheDocument()
    })

    it('fills a position when a member is dropped on it, and makes a filled one when they are dropped on a pod', () => {
        mount()
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-2'))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        expect(count()).toBe('1 change')
        drag(tile('scout'), pod('sales'))
        // Its title is ready to be typed over.
        const title = screen.getByLabelText('Position title')
        expect(title).toHaveValue('New position')
        fireEvent.change(title, { target: { value: 'Sales Engineer' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        expect(ops()).toEqual([
            { op: 'create_position', ref: 'new:p001', pod: 'sales', title: 'Sales Engineer', holder: 'scout' },
            { op: 'update_position', position: 'p-sdr-2', holder: 'tushar' },
        ])
    })

    it('gives a folded row’s first open position to a member dropped on the row', () => {
        mount()
        drag(tile('tushar'), screen.getByRole('button', { name: /SDR × 3, 2 open/ }))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        expect(screen.getByRole('button', { name: /SDR × 3, 1 open/ })).toHaveAttribute('data-pending', 'true')
    })

    it('makes an open position from the Position block, and a pod from the Pod block: under a pod, or at the top of the canvas', () => {
        mount()
        drag(block('position'), pod('backend'))
        fireEvent.keyDown(screen.getByLabelText('Position title'), { key: 'Escape' })
        expect(ops()).toEqual([{ op: 'create_position', ref: 'new:p001', pod: 'backend', title: 'New position' }])
        drag(block('pod'), pod('backend'))
        const name = screen.getByLabelText('Pod name')
        fireEvent.change(name, { target: { value: 'data' } })
        fireEvent.blur(name)
        expect(ops()[0]).toEqual({ op: 'create_pod', ref: 'new:pod001', name: 'data', visibility: 'open', parent: 'backend', lead: { title: 'Lead' } })
        drag(block('pod'), canvas())
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        // At the top of the chart the lead must be a person, so the pod starts led by whoever is drafting: nothing is wrong with it yet.
        expect(ops()[1]).toEqual({ op: 'create_pod', ref: 'new:pod002', name: 'new-pod', visibility: 'open', lead: { title: 'Lead', holder: 'arjun' } })
        expect(document.querySelector('[data-draft-problems]')).toBeNull()
        // With no one leading it, it is a problem the app can see, counted on the bar and marked on the box.
        fireEvent.keyDown(within(pod('new-pod')).getByRole('button', { name: 'Options for Lead' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Empty' }))
        expect(ops()[1]).toEqual({ op: 'create_pod', ref: 'new:pod002', name: 'new-pod', visibility: 'open', lead: { title: 'Lead' } })
        expect(document.querySelector('[data-draft-problems]')).toHaveTextContent('1 problem')
        expect(box('lead:new:pod002')).toHaveAttribute('data-problem', 'true')
        // The Pod block clicked is a top-level pod with no drag.
        fireEvent.click(block('pod'))
        expect(ops().filter((op) => op.op === 'create_pod')).toHaveLength(3)
    })

    it('takes a drop on a pod’s column of positions as a drop on the pod: the label and the column are the pod alike', () => {
        mount()
        drag(block('position'), screen.getByRole('group', { name: 'Positions in sales' }))
        fireEvent.keyDown(screen.getByLabelText('Position title'), { key: 'Escape' })
        expect(ops()).toEqual([{ op: 'create_position', ref: 'new:p001', pod: 'sales', title: 'New position' }])
        // A pod under it, dropped on the same column.
        drag(block('pod'), screen.getByRole('group', { name: 'Positions in sales' }))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        expect(ops()[0]).toMatchObject({ op: 'create_pod', parent: 'sales' })
    })

    it('starts a top-level pod with an open lead when the member drafting cannot be one: an agent leads no top-level pod', () => {
        mount([], { memberId: 'scout', admin: false })
        fireEvent.click(block('pod'))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        expect(ops()).toEqual([{ op: 'create_pod', ref: 'new:pod001', name: 'new-pod', visibility: 'open', lead: { title: 'Lead' } }])
    })

    it('moves a position dropped on another pod, and duplicates it when a modifier is held', () => {
        mount()
        openRun(/Frontend Engineer × 2/)
        drag(box('p-fe-1'), pod('backend'))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-fe-1', pod: 'backend' }])
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        expect(ops()).toEqual([])
        drag(box('p-fe-1'), pod('sales'), { altKey: true })
        expect(ops()).toEqual([{ op: 'create_position', ref: 'new:p001', pod: 'sales', title: 'Frontend Engineer' }])
    })

    it('moves a pod dropped on another under it, and to the top when dropped on the canvas; never under itself', () => {
        mount()
        drag(pod('sales'), pod('frontend'))
        expect(ops()).toEqual([{ op: 'update_pod', pod: 'sales', parent: 'frontend' }])
        drag(pod('backend'), canvas())
        expect(ops()).toEqual([{ op: 'update_pod', pod: 'backend', parent: null }, { op: 'update_pod', pod: 'sales', parent: 'frontend' }])
        // An agent leads backend, so at the top it is a problem; and product cannot go under its own pod.
        expect(document.querySelector('[data-draft-problems]')).toHaveTextContent('1 problem')
        drag(pod('product'), pod('frontend'))
        expect(toast).toHaveBeenCalledWith('product cannot be under itself.', 'info')
        expect(ops()).toHaveLength(2)
    })

    it('does from a menu what a drag does: make lead, empty, remove, add, and take a pod off the chart', async () => {
        mount()
        openRun(/SDR × 3/)
        menu('Options for Head of Sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Empty' }))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sales', holder: null }])
        // A lead is not removed until another leads.
        menu('Options for Head of Sales')
        expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveAttribute('aria-disabled', 'true')
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        fireEvent.keyDown(within(box('p-sdr-1')).getByRole('button', { name: 'Options for SDR' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Make lead' }))
        expect(ops()).toContainEqual({ op: 'update_position', position: 'p-sdr-1', lead: true })
        fireEvent.keyDown(within(box('p-sdr-3')).getByRole('button', { name: 'Options for SDR' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
        expect(ops()).toContainEqual({ op: 'remove_position', position: 'p-sdr-3' })
        menu('Options for pod sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Add a position' }))
        // Its title is typed once the menu has closed.
        fireEvent.keyDown(await screen.findByLabelText('Position title'), { key: 'Escape' })
        expect(ops()).toContainEqual({ op: 'create_position', ref: 'new:p001', pod: 'sales', title: 'New position' })
        menu('Options for pod sales')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Take off the chart' }))
        expect(ops()).toEqual([{ op: 'remove_pod', pod: 'sales' }])
        expect(screen.queryByRole('region', { name: 'Pod sales' })).toBeNull()
    })

    it('makes an existing position the lead of a pod the draft makes, and leaves no empty Lead behind (harbor lead.ref, 2026-12-01)', async () => {
        mount()
        menu('Options for pod product')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Add a pod under it' }))
        const name = await screen.findByLabelText('Pod name')
        fireEvent.change(name, { target: { value: 'web' } })
        fireEvent.keyDown(name, { key: 'Enter' })
        // The pod is made with an open lead; an engineer who already exists is dragged in and made its lead.
        expect(within(pod('web')).getByRole('button', { name: 'Lead' })).toBeInTheDocument()
        openRun(/Frontend Engineer × 2/)
        drag(box('p-fe-1'), pod('web'))
        fireEvent.keyDown(within(box('p-fe-1')).getByRole('button', { name: 'Options for Frontend Engineer' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Make lead' }))
        expect(within(pod('web')).queryByRole('button', { name: 'Lead' })).toBeNull()
        expect(pod('web').querySelectorAll('[data-position]')).toHaveLength(1)
        expect(document.querySelector('[data-draft-problems]')).toBeNull()
        expect(ops()).toEqual([
            { op: 'create_pod', ref: 'new:pod001', name: 'web', visibility: 'open', parent: 'product', lead: { ref: 'new:lead-pod001' } },
            { op: 'update_position', position: 'p-fe-1', pod: 'new:pod001', lead: true },
            { op: 'remove_position', position: 'new:lead-pod001' },
        ])
        // Undone, the open lead is back and leads again.
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        expect(within(pod('web')).getByRole('button', { name: 'Lead' })).toBeInTheDocument()
    })

    it('lets a lead the pod was made with be removed once another position leads', () => {
        mount()
        drag(block('pod'), pod('product'))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        drag(tile('priya'), box('lead:new:pod001'))
        // While it leads, it stays: the same rule as any lead.
        menu('Options for Lead')
        expect(screen.getByRole('menuitem', { name: 'Remove' })).toHaveAttribute('aria-disabled', 'true')
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        openRun(/Frontend Engineer × 2/)
        drag(box('p-fe-1'), pod('new-pod'))
        fireEvent.keyDown(within(box('p-fe-1')).getByRole('button', { name: 'Options for Frontend Engineer' }), { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Make lead' }))
        // Priya holds it, so it stays under the new lead, and can now be removed.
        expect(within(box('lead:new:pod001')).getByText('Priya')).toBeInTheDocument()
        menu('Options for Lead')
        expect(screen.getByRole('menuitem', { name: 'Remove' })).not.toHaveAttribute('aria-disabled')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
        expect(box('lead:new:pod001')).toBeNull()
        expect(ops().at(-1)).toEqual({ op: 'remove_position', position: 'new:lead-pod001' })
    })

    it('puts a pod in another pod’s channel or a space from its menu, and the review says who shares what (2026-12-02)', () => {
        mount()
        const sub = (name: string) => fireEvent.keyDown(screen.getByRole('menuitem', { name }), { key: 'ArrowRight' })
        // A pod dropped from the palette has a channel of its own, autonomous: the batch names no space for it.
        drag(block('pod'), pod('product'))
        const name = screen.getByLabelText('Pod name')
        fireEvent.change(name, { target: { value: 'web' } })
        fireEvent.keyDown(name, { key: 'Enter' })
        expect(ops()).toEqual([{ op: 'create_pod', ref: 'new:pod001', name: 'web', visibility: 'open', parent: 'product', lead: { title: 'Lead' } }])
        expect(within(pod('web')).getByRole('img', { name: 'Autonomous channel' })).toBeInTheDocument()
        // Share frontend's channel: the new pod is made in that space, and its label says where it is.
        menu('Options for pod web')
        sub('Share a channel with…')
        fireEvent.click(screen.getByRole('menuitem', { name: '#frontend' }))
        expect(ops()).toEqual([{ op: 'create_pod', ref: 'new:pod001', name: 'web', space: 's-frontend', parent: 'product', lead: { title: 'Lead' } }])
        expect(pod('web').querySelector('[data-pod-channel]')).toHaveTextContent('in #frontend')
        // sales moves to the new pod's channel, which it names by the pod's ref; then to a space the member is in.
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        menu('Options for pod sales')
        sub('Share a channel with…')
        fireEvent.click(screen.getByRole('menuitem', { name: '#web' }))
        expect(ops()).toEqual([
            { op: 'create_pod', ref: 'new:pod001', name: 'web', visibility: 'open', parent: 'product', lead: { title: 'Lead' } },
            { op: 'update_pod', pod: 'sales', space: 'new:pod001' },
        ])
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        expect(within(screen.getByRole('dialog')).getByRole('region', { name: 'Channels' })).toHaveTextContent('#sales moves to #web, which it will share with #web. Its holders join it there and its manuals are copied; its tasks stay in #sales.')
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Back to the draft' }))
        menu('Options for pod sales')
        sub('Move to channel…')
        fireEvent.click(screen.getByRole('menuitem', { name: '#lobby' }))
        expect(ops()).toContainEqual({ op: 'update_pod', pod: 'sales', space: 's-lobby' })
        expect(pod('sales').querySelector('[data-pod-channel]')).toHaveTextContent('in #lobby')
    })

    it('makes a channel the draft makes private or regular from its pod’s menu, and leaves one that exists to its settings', () => {
        mount()
        fireEvent.click(block('pod'))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        menu('Options for pod new-pod')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Make its channel regular' }))
        menu('Options for pod new-pod')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Make its channel private' }))
        expect(ops()).toEqual([{ op: 'create_pod', ref: 'new:pod001', name: 'new-pod', visibility: 'private', autonomous: false, lead: { title: 'Lead', holder: 'arjun' } }])
        expect(pod('new-pod').querySelector('[data-pod-autonomous]')).toBeNull()
        menu('Options for pod sales')
        expect(screen.queryByRole('menuitem', { name: /Make its channel/ })).toBeNull()
    })

    it('renames a pod and a position where they stand', () => {
        mount()
        fireEvent.click(within(pod('sales')).getByRole('button', { name: 'sales' }))
        const name = screen.getByLabelText('Pod name')
        fireEvent.change(name, { target: { value: 'revenue' } })
        fireEvent.keyDown(name, { key: 'Enter' })
        expect(ops()).toEqual([{ op: 'update_pod', pod: 'sales', name: 'revenue' }])
        fireEvent.doubleClick(within(box('p-sales')).getByRole('button', { name: 'Head of Sales' }))
        const title = screen.getByLabelText('Position title')
        fireEvent.change(title, { target: { value: 'Chief Revenue Officer' } })
        fireEvent.keyDown(title, { key: 'Enter' })
        expect(ops()).toContainEqual({ op: 'update_position', position: 'p-sales', title: 'Chief Revenue Officer' })
    })

    it('undoes and redoes, from the bar and from the keyboard', () => {
        mount()
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-2'))
        drag(tile('scout'), box('p-sdr-3'))
        expect(ops()).toHaveLength(2)
        fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
        expect(ops()).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
        expect(ops()).toEqual([])
        fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true })
        fireEvent.click(screen.getByRole('button', { name: 'Redo' }))
        expect(ops()).toHaveLength(2)
        expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled()
    })

    it('loads a template into the draft, once', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Start from a template' }))
        fireEvent.click(screen.getByRole('button', { name: /^Startup/ }))
        expect(ops()).toEqual(spaces.chartTemplate('startup', 'arjun'))
        expect(count()).toBe('7 pods and 15 positions')
        fireEvent.click(screen.getByRole('button', { name: 'Start from a template' }))
        fireEvent.click(screen.getByRole('button', { name: /^Startup/ }))
        expect(toast).toHaveBeenCalledWith('That template is already in this draft.', 'info')
        expect(ops()).toHaveLength(spaces.chartTemplate('startup', 'arjun').length)
    })

    it('links to the Agents page for a new agent, since agents are not made here', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'New agent' }))
        expect(onOpenAgents).toHaveBeenCalled()
    })
})

describe('review and apply', () => {
    it('says what will happen in words, applies the batch once, and closes the draft', async () => {
        mount()
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-1'))
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        const dialog = screen.getByRole('dialog')
        expect(dialog.querySelector('[data-review-summary]')).toHaveTextContent('1 change.')
        expect(within(dialog).getByRole('region', { name: 'Positions that change hands' })).toHaveTextContent('SDR in #sales: Priya → Tushar.')
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:applyChart', { orgId: 'org', ops: [{ op: 'update_position', position: 'p-sdr-1', holder: 'tushar' }] })
        expect(toast).toHaveBeenCalledWith('Applied: 1 change', 'success')
        expect(refreshSpacesOrgs).toHaveBeenCalled()
    })

    it('lists the problems it can see, and still lets Harbor be the judge: its refusal is shown and the draft is kept', async () => {
        refusal = 'the lead of a top-level pod must be a person: new-pod needs one'
        mount()
        fireEvent.click(block('pod'))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        menu('Options for Lead')
        fireEvent.click(screen.getByRole('menuitem', { name: 'Empty' }))
        fireEvent.click(document.querySelector<HTMLElement>('[data-draft-problems]')!)
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Problems' })).toHaveTextContent('new-pod is a top-level pod, so its lead must be a person: it is open.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }))
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('the lead of a top-level pod must be a person: new-pod needs one')
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Your draft is as you left it.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Back to the draft' }))
        expect(ops()).toHaveLength(1)
        expect(count()).toBe('1 pod and 1 position')
    })

    it('asks an admin too to be in a pod’s space before changing it, and joins an open one from the review', async () => {
        // Arjun is an admin, but not in #sales.
        mount([], { memberId: 'arjun', admin: true }, undefined, ['product', 'frontend', 'backend'])
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-2'))
        expect(document.querySelector('[data-draft-problems]')).toHaveTextContent('1 problem')
        expect(pod('sales')).toHaveAttribute('data-problem', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Problems' })).toHaveTextContent('Join #sales first: changing a pod is an act in its channel.')
        fireEvent.click(within(dialog).getByRole('button', { name: 'Join #sales' }))
        await waitFor(() => expect(refreshSpacesOrgs).toHaveBeenCalled())
        expect(invoke).toHaveBeenCalledWith('spaces:joinSpace', { orgId: 'org', spaceId: 's-sales' })
        // Nothing of the draft was sent by joining.
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })

    it('does not ask a member who will propose the draft to be in the pods it changes', () => {
        mount([], { memberId: 'priya', admin: false }, undefined, ['lobby'])
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-2'))
        expect(document.querySelector('[data-draft-problems]')).toBeNull()
        expect(screen.getByRole('button', { name: 'Review and propose' })).toBeInTheDocument()
    })

    it('says in the review who is told: one message in the pod, and a turn for an agent it names', () => {
        mount()
        openRun(/SDR × 3/)
        drag(tile('scout'), box('p-sdr-2'))
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        expect(within(screen.getByRole('dialog')).getByRole('region', { name: 'Who is told' })).toHaveTextContent('One message in #sales names Scout. It does not start Scout: an agent starts when someone gives it a task or mentions it. Any open tasks Scout already has in #sales follow the position.')
    })

    it('sends a proposal’s id with what is applied, adjusted or not', async () => {
        const proposal: spaces.ChartProposal = { id: 'PR1', spaceId: 's-sales', messageId: 'M1', ops: [{ op: 'create_position', pod: 'sales', title: 'Closer', count: 2 }], state: 'open', by: { memberId: 'priya', actingMode: 'direct' }, at: '2026-12-01T10:00:00.000Z' }
        mount(proposal.ops, { memberId: 'arjun', admin: true }, proposal)
        expect(count()).toBe('2 positions')
        expect(screen.getByText('from Priya’s proposal')).toBeInTheDocument()
        // One closer, not two.
        fireEvent.click(screen.getByRole('button', { name: /Closer × 2, 2 open/ }))
        fireEvent.keyDown(screen.getAllByRole('button', { name: 'Options for Closer' })[1]!, { key: 'Enter' })
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
        expect(count()).toBe('1 position')
        fireEvent.click(screen.getByRole('button', { name: 'Review and apply' }))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Apply' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        expect(invoke).toHaveBeenCalledWith('spaces:applyChart', { orgId: 'org', ops: [{ op: 'create_position', ref: 'new:p000-00', pod: 'sales', title: 'Closer' }], proposal: { spaceId: 's-sales', id: 'PR1' } })
    })

    it('offers Propose in place of Apply to a member who manages none of the pods the draft changes', async () => {
        // Priya is in #lobby and #sales: the proposal goes to the channel of the pod it changes, not the first space listed.
        mount([], { memberId: 'priya', admin: false }, undefined, ['lobby', 'sales'])
        expect(screen.getByText('Nothing is sent until you propose it.')).toBeInTheDocument()
        openRun(/SDR × 3/)
        drag(tile('tushar'), box('p-sdr-2'))
        fireEvent.click(screen.getByRole('button', { name: 'Review and propose' }))
        const dialog = screen.getByRole('dialog')
        expect(within(dialog).getByRole('region', { name: 'Propose' })).toHaveTextContent('Only an admin, or the person who leads sales or a pod above it, can change it.')
        expect(within(dialog).queryByRole('button', { name: 'Apply' })).toBeNull()
        fireEvent.change(within(dialog).getByLabelText('A note for whoever applies it'), { target: { value: 'Tushar wants to try sales.' } })
        fireEvent.click(within(dialog).getByRole('button', { name: 'Propose' }))
        await waitFor(() => expect(screen.getByText('no draft')).toBeInTheDocument())
        // Posted in the channel of the pod it changes, when they are in it, unless they pick another.
        expect(invoke).toHaveBeenCalledWith('spaces:proposeChart', { orgId: 'org', spaceId: 's-sales', ops: [{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }], note: 'Tushar wants to try sales.' })
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
        expect(onOpenSpace).toHaveBeenCalledWith('s-sales')
    })

    it('asks before discarding a draft with changes, and drops an empty one at once', async () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        expect(screen.getByText('no draft')).toBeInTheDocument()
        cleanup()
        mount()
        fireEvent.click(block('pod'))
        fireEvent.keyDown(screen.getByLabelText('Pod name'), { key: 'Escape' })
        fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
        const asked = await screen.findByRole('alertdialog')
        expect(asked).toHaveTextContent('1 pod and 1 position will be dropped.')
        expect(getDraftSession('org')).not.toBeNull()
        await act(async () => { fireEvent.click(within(asked).getByRole('button', { name: 'Discard' })) })
        expect(screen.getByText('no draft')).toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalledWith('spaces:applyChart', expect.anything())
    })
})
