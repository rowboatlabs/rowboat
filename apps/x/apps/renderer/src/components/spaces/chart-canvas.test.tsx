import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: ({ name, agent }: { name: string; agent?: boolean }) => <span data-testid="avatar" data-agent={agent ? 'true' : 'false'}>{name[0]}</span> }))

import { ChartCanvas, type ChartEdit, type ChartFilter } from './chart-canvas'
import { chartOf, memberMap, position, sampleChart, team } from '@/lib/spaces-chart-fixtures.test-util'

// The org chart's canvas (2026-12-01; a tree of positions with named teams
// since 2026-12-02): what it draws of a chart, and what collapses, dims and
// opens. One box per position, a line is whom it reports to, and a named
// team is the label on its head's box.

const onOpenPosition = vi.fn()
const onOpenChannel = vi.fn()
function mount(chart: spaces.Chart = sampleChart(), props: { filter?: ChartFilter; selected?: string; edit?: ChartEdit } = {}) {
    return render(<ChartCanvas orgId="org" chart={chart} members={memberMap()} filter={props.filter ?? 'everyone'} selected={props.selected} onOpenPosition={onOpenPosition} onOpenChannel={onOpenChannel} {...(props.edit ? { edit: props.edit } : {})} />)
}
const teamPanel = (name: string) => screen.getByRole('region', { name: `Team ${name}` })
const box = (id: string) => document.querySelector<HTMLElement>(`[data-position="${id}"]`)!
const head = (id: string) => document.querySelector<HTMLElement>(`[data-head="${id}"]`)!
/** What hangs from a box, in order: its column of reports, and the boxes with reports (or teams) of their own. */
const reports = (id: string) => [...(head(id).closest('li')!.querySelector(':scope > .space-chart-children')?.children ?? [])]
    .map((node) => node.querySelector(':scope > [data-reports]') ? `column of ${node.querySelector(':scope > [data-reports]')!.getAttribute('data-reports')}` : node.querySelector(':scope > [data-head]')?.getAttribute('data-head'))

afterEach(() => {
    cleanup()
    onOpenPosition.mockClear()
    onOpenChannel.mockClear()
})

describe('the org chart canvas', () => {
    it('pans with the wheel, and zooms with Ctrl or Cmd held, as a pinch does', () => {
        const onZoom = vi.fn()
        render(<ChartCanvas orgId="org" chart={sampleChart()} members={memberMap()} filter="everyone" onOpenPosition={onOpenPosition} onOpenChannel={onOpenChannel} onZoom={onZoom} />)
        const canvas = screen.getByRole('group', { name: 'Org chart canvas' })
        const layer = document.querySelector<HTMLElement>('.space-chart-layer')!
        fireEvent.wheel(canvas, { deltaX: 120, deltaY: 40 })
        expect(layer.style.transform).toBe('translate(-120px, -40px) scale(1)')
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

    it('draws a forest of positions: each root, with whoever reports to it hanging below (2026-12-02)', () => {
        mount()
        const forest = document.querySelector('.space-chart-forest')!
        expect([...forest.children].map((node) => node.querySelector(':scope > [data-head]')!.getAttribute('data-head'))).toEqual(['p-ops', 'p-pm', 'p-sales'])
        // The Analyst has no reports and heads no team: it hangs in the column. Each lead heads a team, so is a node of its own.
        expect(reports('p-pm')).toEqual(['column of p-pm', 'p-be-lead', 'p-fe-lead'])
        expect(within(screen.getByRole('group', { name: 'Reports to Product Manager' })).getByRole('button', { name: 'Analyst' })).toBeInTheDocument()
        expect(reports('p-fe-lead')).toEqual(['column of p-fe-lead'])
        expect(reports('p-be-lead')).toEqual([])
        // An agent reports to an agent like anyone (Arjun, 2026-12-02).
        const chart = chartOf([position('a', undefined, { holder: 'arjun' }), position('b', 'a', { holder: 'scout' }), position('c', 'b', { holder: 'scout', title: 'Helper' })], [])
        cleanup()
        mount(chart)
        expect(reports('a')).toEqual(['b'])
        expect(reports('b')).toEqual(['column of b'])
    })

    it('labels a team on its head: its name opens its channel, a lock when private, its open tasks, the rest as its tooltip', () => {
        mount()
        const frontend = teamPanel('frontend')
        expect(frontend).toContainElement(box('p-fe-lead'))
        expect(frontend.querySelector('[data-team-tasks]')).toHaveAccessibleName('3 open tasks')
        expect(frontend.querySelector('header')).toHaveAttribute('title', expect.stringContaining('1 person · 1 agent · 1 open'))
        expect(teamPanel('product').querySelector('header')).toHaveAttribute('title', expect.stringContaining('What we build'))
        expect(within(teamPanel('backend')).getByLabelText('Private channel')).toBeInTheDocument()
        // A position in no team has no label.
        expect(head('p-ops').querySelector('header')).toBeNull()
        fireEvent.click(within(frontend).getByRole('button', { name: 'frontend' }))
        expect(onOpenChannel).toHaveBeenCalledWith('s-frontend')
    })

    it('marks an autonomous channel on its team’s label, names a channel called something else, and tags its DRI’s box (2026-12-02)', () => {
        const chart = sampleChart()
        // web is named on the Analyst and shares frontend's channel, so it says where it is.
        mount(chartOf(chart.positions, [...chart.teams, team('web', 'p-pa', { spaceId: 's-frontend', spaceName: 'frontend', autonomous: true, dri: 'scout' })], chart.defaultSpace))
        expect(within(teamPanel('frontend')).getByRole('img', { name: 'Autonomous channel' })).toHaveAttribute('title', 'Autonomous: Scout runs #frontend as its DRI')
        expect(teamPanel('frontend').querySelector('[data-team-channel]')).toBeNull()
        expect(teamPanel('product').querySelector('[data-team-autonomous]')).toBeNull()
        expect(teamPanel('web').querySelector('[data-team-channel]')).toHaveTextContent('in #frontend')
        fireEvent.click(within(teamPanel('web')).getByRole('button', { name: 'web' }))
        expect(onOpenChannel).toHaveBeenCalledWith('s-frontend')
        // Scout, the DRI, holds an engineer's position in frontend: that box says so; his Backend Lead box, in a regular channel, does not.
        fireEvent.click(within(document.querySelector<HTMLElement>('[data-reports="p-fe-lead"]')!).getByRole('button', { name: /Frontend Engineer × 2/ }))
        expect(box('p-fe-1').querySelector('[data-position-dri]')).toHaveTextContent('DRI')
        expect(box('p-be-lead').querySelector('[data-position-dri]')).toBeNull()
        expect(box('p-fe-lead').querySelector('[data-position-dri]')).toBeNull()
    })

    it('a position says its title, who holds it, and what it is working on', () => {
        mount()
        const lead = box('p-fe-lead')
        expect(within(lead).getByRole('button', { name: 'Frontend Lead' })).toBeInTheDocument()
        expect(within(lead).getByText('Tushar')).toBeInTheDocument()
        expect(lead.querySelector('.space-task-dot')).toHaveAttribute('data-status', 'in_review')
        expect(within(lead).getByText('Review the login screen')).toBeInTheDocument()
        const agentHeld = box('p-be-lead')
        expect(within(agentHeld).getByText('Agent')).toBeInTheDocument()
        expect(within(agentHeld).getByTestId('avatar')).toHaveAttribute('data-agent', 'true')
        expect(within(agentHeld).getByText('Idle')).toBeInTheDocument()
        fireEvent.click(within(lead).getByRole('button', { name: 'Frontend Lead' }))
        expect(onOpenPosition).toHaveBeenCalledWith('p-fe-lead')
    })

    it('folds a run of one title into a row that opens on click, and shows an open position as an empty seat', () => {
        mount()
        const run = screen.getByRole('button', { name: /SDR × 3, 2 open/ })
        expect(run).toHaveAttribute('aria-expanded', 'false')
        expect(box('p-sdr-1')).toBeNull()
        fireEvent.click(run)
        expect(within(box('p-sdr-1')).getByText('Priya')).toBeInTheDocument()
        expect(box('p-sdr-2')).toHaveAttribute('data-open', 'true')
        fireEvent.click(run)
        expect(box('p-sdr-1')).toBeNull()
    })

    it('dims the other kind under People and Agents, and never an open position', () => {
        const { rerender } = mount(sampleChart(), { filter: 'people' })
        expect(box('p-be-lead')).toHaveAttribute('data-dim', 'true')
        expect(box('p-fe-lead')).toHaveAttribute('data-dim', 'false')
        rerender(<ChartCanvas orgId="org" chart={sampleChart()} members={memberMap()} filter="agents" onOpenPosition={onOpenPosition} onOpenChannel={onOpenChannel} />)
        expect(box('p-be-lead')).toHaveAttribute('data-dim', 'false')
        expect(box('p-fe-lead')).toHaveAttribute('data-dim', 'true')
        expect(box('p-pa')).toHaveAttribute('data-dim', 'false')
    })

    it('folds everything under a box away, saying how much, and brings it back', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Collapse Product Manager' }))
        expect(box('p-pm')).not.toBeNull()
        expect(box('p-fe-lead')).toBeNull()
        expect(head('p-pm').querySelector('[data-folded]')).toHaveTextContent('5 positions folded')
        fireEvent.click(screen.getByRole('button', { name: 'Expand Product Manager' }))
        expect(box('p-fe-lead')).not.toBeNull()
        // A box with no reports has nothing to fold.
        expect(screen.queryByRole('button', { name: 'Collapse Ops Lead' })).toBeNull()
    })

    it('draws a position whose manager the reader cannot see at the top, saying so', () => {
        mount(chartOf([position('finance', undefined, { title: 'Finance Lead', reportsToHidden: true })], []))
        expect(within(head('finance')).getByText('reports to a position you can’t see')).toBeInTheDocument()
        expect(head('finance').closest('ul')).toHaveClass('space-chart-forest')
    })

    it('while it can be changed: boxes are dragged and carry their menu, each has a place for a new report, and a team’s name still opens its channel in place', () => {
        const edit: ChartEdit = {
            pending: { positions: new Set(['p-sdr-1']), teams: new Set(['sales']) }, problems: { positions: new Set(), teams: new Set() },
            onDragStart: vi.fn(), onDragEnd: vi.fn(), accepts: () => false, onDrop: vi.fn(), renaming: null, onStartRename: vi.fn(), onRename: vi.fn(), onAddReport: vi.fn(),
            positionMenu: (p) => <button type="button">Options for {p.title}</button>,
            inPlace: true,
        }
        mount(sampleChart(), { edit })
        expect(box('p-sales')).toHaveAttribute('draggable', 'true')
        expect(within(box('p-sales')).getByRole('button', { name: 'Options for Head of Sales' })).toBeInTheDocument()
        expect(teamPanel('sales').querySelector('header')).toHaveAttribute('data-pending', 'true')
        fireEvent.click(within(teamPanel('sales')).getByRole('button', { name: 'sales' }))
        expect(onOpenChannel).toHaveBeenCalledWith('s-sales')
        fireEvent.click(within(head('p-sales')).getByRole('button', { name: 'Add a report to Head of Sales' }))
        expect(edit.onAddReport).toHaveBeenCalledWith('p-sales')
        fireEvent.doubleClick(within(box('p-sales')).getByRole('button', { name: 'Head of Sales' }))
        expect(edit.onStartRename).toHaveBeenCalledWith('p-sales')
    })
})
