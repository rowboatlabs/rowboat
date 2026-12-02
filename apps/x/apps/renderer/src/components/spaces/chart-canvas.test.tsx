import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: ({ name, agent }: { name: string; agent?: boolean }) => <span data-testid="avatar" data-agent={agent ? 'true' : 'false'}>{name[0]}</span> }))

import { ChartCanvas, type ChartEdit, type ChartFilter } from './chart-canvas'
import { memberMap, pod, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'

// The org chart's canvas (2026-12-01): what it draws of a chart, and what
// collapses, dims and opens. The chart is a tree of positions, and a pod is
// the label on its lead (Arjun, 2026-12-01: "tree of ppl and a pod as label").

const onOpenPosition = vi.fn()
const onOpenPod = vi.fn()
function mount(chart: spaces.Chart = sampleChart(), props: { filter?: ChartFilter; selected?: string } = {}) {
    return render(<ChartCanvas orgId="org" chart={chart} members={memberMap()} filter={props.filter ?? 'everyone'} selected={props.selected} onOpenPosition={onOpenPosition} onOpenPod={onOpenPod} />)
}
const podPanel = (name: string) => screen.getByRole('region', { name: `Pod ${name}` })
/** The pod's positions besides its lead: the column that hangs from the lead. */
const staff = (name: string) => screen.getByRole('group', { name: `Positions in ${name}` })
/** What hangs from a pod's lead, in order: a column of the pod's own positions, and the pods under it. */
const reports = (name: string) => [...(podPanel(name).closest('li')!.querySelector(':scope > .space-chart-children')?.children ?? [])]
    .map((node) => node.querySelector(':scope > section')?.getAttribute('aria-label') ?? node.querySelector(':scope > [role="group"]')?.getAttribute('aria-label'))
const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!

afterEach(() => {
    cleanup()
    onOpenPosition.mockClear()
    onOpenPod.mockClear()
})

describe('the org chart canvas', () => {
    it('pans with the wheel, and zooms with Ctrl or Cmd held, as a pinch does', () => {
        const onZoom = vi.fn()
        render(<ChartCanvas orgId="org" chart={sampleChart()} members={memberMap()} filter="everyone" onOpenPosition={onOpenPosition} onOpenPod={onOpenPod} onZoom={onZoom} />)
        const canvas = screen.getByRole('group', { name: 'Org chart canvas' })
        const layer = document.querySelector<HTMLElement>('.space-chart-layer')!
        // Two fingers across a trackpad move the chart, sideways as well as down: they do not zoom it.
        fireEvent.wheel(canvas, { deltaX: 120, deltaY: 40 })
        expect(layer.style.transform).toBe('translate(-120px, -40px) scale(1)')
        // A mouse wheel has one axis: Shift turns it sideways.
        fireEvent.wheel(canvas, { deltaY: 30, shiftKey: true })
        expect(layer.style.transform).toBe('translate(-150px, -40px) scale(1)')
        fireEvent.wheel(canvas, { deltaY: 100, ctrlKey: true })
        expect(layer.style.transform).toMatch(/scale\(0\.7\d+\)$/)
        expect(onZoom.mock.calls.at(-1)![0]).toBeLessThan(1)
    })

    it('takes a scroll the browser makes of the canvas over as a pan, and leaves the canvas unscrolled', () => {
        mount()
        const canvas = screen.getByRole('group', { name: 'Org chart canvas' })
        const layer = document.querySelector<HTMLElement>('.space-chart-layer')!
        canvas.scrollLeft = 300
        canvas.scrollTop = 20
        fireEvent.scroll(canvas)
        expect([canvas.scrollLeft, canvas.scrollTop]).toEqual([0, 0])
        expect(layer.style.transform).toBe('translate(-300px, -20px) scale(1)')
    })

    it('draws a forest of people: each top-level lead, with everyone who reports to them hanging below', () => {
        mount()
        const forest = document.querySelector('.space-chart-forest')!
        const roots = [...forest.children].map((node) => node.querySelector(':scope > section')!.getAttribute('aria-label'))
        expect(roots).toEqual(['Pod product', 'Pod sales'])
        // The node is the lead: the pod is the label on it, and the lead's box is in the same region.
        expect(podPanel('product')).toContainElement(box('p-pm'))
        expect(podPanel('frontend')).toContainElement(box('p-fe-lead'))
        // product's lead has no one else in the pod, so what reports to them is the leads of the pods under it.
        expect(reports('product')).toEqual(['Pod backend', 'Pod frontend'])
        // frontend's own positions report to its lead as one column; so do sales', which has no pod under it.
        expect(reports('frontend')).toEqual(['Positions in frontend'])
        expect(reports('sales')).toEqual(['Positions in sales'])
        const engineers = screen.getByRole('button', { name: /Frontend Engineer × 2, 1 open/ })
        expect(staff('frontend')).toContainElement(engineers)
        expect(podPanel('frontend')).not.toContainElement(engineers)
        // backend is its lead alone: nothing hangs from them, so no bar is drawn.
        expect(reports('backend')).toEqual([])
    })

    it('hangs a pod’s own positions and the leads of the pods under it from the same bar, its own first', () => {
        const chart = sampleChart()
        mount({ ...chart, positions: [...chart.positions, { ...chart.positions.find((p) => p.id === 'p-fe-1')!, id: 'p-pa', podId: 'product', title: 'Product Analyst', holder: undefined, liveTasks: 0, current: undefined, manual: undefined }] })
        expect(reports('product')).toEqual(['Positions in product', 'Pod backend', 'Pod frontend'])
        expect(staff('product')).toContainElement(box('p-pa'))
    })

    it('a pod is a label on its lead: its name, whether it is private, its open tasks, and the rest as its tooltip', () => {
        mount()
        const frontend = podPanel('frontend')
        expect(within(frontend).getByRole('button', { name: 'frontend' })).toBeInTheDocument()
        expect(frontend).toHaveAttribute('data-private', 'false')
        expect(frontend.querySelector('[data-pod-tasks]')).toHaveAccessibleName('3 open tasks')
        // Who is in it is drawn as the boxes themselves; the count, and what the pod is for, are the label's tooltip.
        expect(frontend.querySelector('header')).toHaveAttribute('title', expect.stringContaining('1 person · 1 agent · 1 open'))
        expect(podPanel('product').querySelector('header')).toHaveAttribute('title', expect.stringContaining('What we build'))
        // A private pod carries a lock, and its label the dashed outline.
        expect(podPanel('backend')).toHaveAttribute('data-private', 'true')
        expect(within(podPanel('backend')).getByLabelText('Private pod')).toBeInTheDocument()
        // Its name opens its channel: the space's id, not the pod's (2026-12-02).
        fireEvent.click(within(frontend).getByRole('button', { name: 'frontend' }))
        expect(onOpenPod).toHaveBeenCalledWith('s-frontend')
    })

    it('marks an autonomous channel on its pod’s label, names a channel called something else, and tags its DRI’s box (2026-12-02)', () => {
        const chart = sampleChart()
        // web shares frontend's channel, so it says where it is; frontend is its channel's own name and says nothing more.
        mount({ ...chart, pods: [...chart.pods, pod('web', { parent: 'frontend', spaceId: 's-frontend', spaceName: 'frontend', autonomous: true, dri: 'scout' })], positions: [...chart.positions, { ...chart.positions[0]!, id: 'p-web', podId: 'web', title: 'Web Lead', holder: 'scout' }] })
        const frontend = podPanel('frontend')
        expect(within(frontend).getByRole('img', { name: 'Autonomous channel' })).toHaveAttribute('title', 'Autonomous: Scout runs #frontend as its DRI')
        expect(frontend.querySelector('[data-pod-channel]')).toBeNull()
        expect(podPanel('product').querySelector('[data-pod-autonomous]')).toBeNull()
        expect(podPanel('web').querySelector('[data-pod-channel]')).toHaveTextContent('in #frontend')
        fireEvent.click(within(podPanel('web')).getByRole('button', { name: 'web' }))
        expect(onOpenPod).toHaveBeenCalledWith('s-frontend')
        // The DRI is Scout, who holds a position in frontend and leads web, in that channel: both boxes say so.
        fireEvent.click(within(staff('frontend')).getByRole('button', { name: /Frontend Engineer × 2/ }))
        expect(box('p-fe-1').querySelector('[data-position-dri]')).toHaveTextContent('DRI')
        expect(box('p-web').querySelector('[data-position-dri]')).not.toBeNull()
        // Scout leads backend too, whose channel is regular: no DRI there. Nor on a box someone else holds.
        expect(box('p-be-lead').querySelector('[data-position-dri]')).toBeNull()
        expect(box('p-fe-lead').querySelector('[data-position-dri]')).toBeNull()
    })

    it('edited in place, a pod’s name still opens its channel, a box can be dragged, and each carries its menu (2026-12-02)', () => {
        const edit: ChartEdit = {
            pending: { pods: new Set(), positions: new Set() }, problems: { pods: new Set(), positions: new Set() },
            onDragStart: vi.fn(), onDragEnd: vi.fn(), accepts: () => false, onDrop: vi.fn(), renaming: null, onStartRename: vi.fn(), onRename: vi.fn(),
            podMenu: (p) => <button type="button">Options for pod {p.name}</button>, positionMenu: (p) => <button type="button">Options for {p.title}</button>,
            inPlace: true,
        }
        render(<ChartCanvas orgId="org" chart={sampleChart()} members={memberMap()} filter="everyone" onOpenPosition={onOpenPosition} onOpenPod={onOpenPod} edit={edit} />)
        fireEvent.click(within(podPanel('sales')).getByRole('button', { name: 'sales' }))
        expect(onOpenPod).toHaveBeenCalledWith('s-sales')
        expect(edit.onStartRename).not.toHaveBeenCalled()
        expect(podPanel('sales')).toHaveAttribute('draggable', 'true')
        expect(within(podPanel('sales')).getByRole('button', { name: 'Options for pod sales' })).toBeInTheDocument()
        expect(within(box('p-sales')).getByRole('button', { name: 'Options for Head of Sales' })).toBeInTheDocument()
        // A position's title opens its panel; a double click types over it.
        fireEvent.doubleClick(within(box('p-sales')).getByRole('button', { name: 'Head of Sales' }))
        expect(edit.onStartRename).toHaveBeenCalledWith('position', 'p-sales')
    })

    it('an autonomous channel whose DRI left says no agent runs it yet', () => {
        mount({ pods: [pod('ops', { autonomous: true })], positions: [] })
        expect(within(podPanel('ops')).getByRole('img', { name: 'Autonomous channel' })).toHaveAttribute('title', 'Autonomous: #ops has no DRI yet. One is named in its settings.')
    })

    it('a position says its title, who holds it, and what it is working on', () => {
        mount()
        const lead = box('p-fe-lead')
        expect(within(lead).getByRole('button', { name: 'Frontend Lead' })).toBeInTheDocument()
        expect(within(lead).getByText('Lead')).toBeInTheDocument()
        expect(within(lead).getByText('Tushar')).toBeInTheDocument()
        expect(within(lead).queryByText('Agent')).toBeNull()
        expect(lead.querySelector('.space-task-dot')).toHaveAttribute('data-status', 'in_review')
        expect(within(lead).getByText('Review the login screen')).toBeInTheDocument()
        // An agent is told apart twice: its avatar, and the word.
        const agentLed = box('p-be-lead')
        expect(within(agentLed).getByText('Agent')).toBeInTheDocument()
        expect(within(agentLed).getByTestId('avatar')).toHaveAttribute('data-agent', 'true')
        expect(within(agentLed).getByText('Idle')).toBeInTheDocument()
        expect(agentLed.querySelector('.space-task-dot')).toBeNull()
        // The lead is the pod's node, and the others hang from it in their column.
        expect(lead.closest('.space-chart-staff')).toBeNull()
        fireEvent.click(within(lead).getByRole('button', { name: 'Frontend Lead' }))
        expect(onOpenPosition).toHaveBeenCalledWith('p-fe-lead')
    })

    it('folds a run of one title into a row that opens on click, and shows an open position as an empty seat', () => {
        mount()
        const run = within(staff('sales')).getByRole('button', { name: /SDR × 3, 2 open/ })
        expect(run).toHaveAttribute('aria-expanded', 'false')
        expect(box('p-sdr-1')).toBeNull()
        fireEvent.click(run)
        expect(run).toHaveAttribute('aria-expanded', 'true')
        expect(within(box('p-sdr-1')).getByText('Priya')).toBeInTheDocument()
        expect(box('p-sdr-2')).toHaveAttribute('data-open', 'true')
        expect(within(box('p-sdr-2')).getByText('Open')).toBeInTheDocument()
        expect(box('p-sdr-1').closest('.space-chart-staff')).not.toBeNull()
        fireEvent.click(run)
        expect(box('p-sdr-1')).toBeNull()
    })

    it('keeps a run open while one of its positions is the one selected', () => {
        mount(sampleChart(), { selected: 'p-sdr-2' })
        expect(box('p-sdr-2')).toHaveAttribute('data-selected', 'true')
    })

    it('dims the other kind under People and Agents, and never an open position', () => {
        const { rerender } = mount(sampleChart(), { filter: 'people' })
        expect(box('p-be-lead')).toHaveAttribute('data-dim', 'true')
        expect(box('p-fe-lead')).toHaveAttribute('data-dim', 'false')
        rerender(<ChartCanvas orgId="org" chart={sampleChart()} members={memberMap()} filter="agents" onOpenPosition={onOpenPosition} onOpenPod={onOpenPod} />)
        expect(box('p-be-lead')).toHaveAttribute('data-dim', 'false')
        expect(box('p-fe-lead')).toHaveAttribute('data-dim', 'true')
        fireEvent.click(within(staff('sales')).getByRole('button', { name: /SDR × 3/ }))
        expect(box('p-sdr-2')).toHaveAttribute('data-dim', 'false')
    })

    it('folds everyone under a lead away, saying how much, and brings them back', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Collapse product' }))
        // The lead stays: they are the node. What reports to them is folded.
        expect(box('p-pm')).not.toBeNull()
        expect(screen.queryByRole('region', { name: 'Pod frontend' })).toBeNull()
        expect(podPanel('product').querySelector('[data-pod-folded]')).toHaveTextContent('2 pods folded')
        fireEvent.click(screen.getByRole('button', { name: 'Expand product' }))
        expect(podPanel('frontend')).toBeInTheDocument()
        expect(podPanel('product').querySelector('[data-pod-folded]')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Collapse sales' }))
        expect(screen.queryByRole('group', { name: 'Positions in sales' })).toBeNull()
        expect(podPanel('sales').querySelector('[data-pod-folded]')).toHaveTextContent('3 positions folded')
    })

    it('draws a pod under one the reader cannot see as a root that says so', () => {
        mount({ pods: [pod('finance', { parentHidden: true })], positions: [] })
        expect(within(podPanel('finance')).getByText('under a pod you can’t see')).toBeInTheDocument()
        expect(podPanel('finance').closest('ul')).toHaveClass('space-chart-forest')
        expect(within(podPanel('finance')).getByText('No lead position')).toBeInTheDocument()
    })
})
