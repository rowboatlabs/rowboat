import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: ({ name, agent }: { name: string; agent?: boolean }) => <span data-testid="avatar" data-agent={agent ? 'true' : 'false'}>{name[0]}</span> }))

import { ChartCanvas, type ChartFilter } from './chart-canvas'
import { memberMap, pod, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'

// The org chart's canvas (2026-12-01): what it draws of a chart, and what
// collapses, dims and opens.

const onOpenPosition = vi.fn()
const onOpenPod = vi.fn()
function mount(chart: spaces.Chart = sampleChart(), props: { filter?: ChartFilter; selected?: string } = {}) {
    return render(<ChartCanvas orgId="org" chart={chart} members={memberMap()} filter={props.filter ?? 'everyone'} selected={props.selected} onOpenPosition={onOpenPosition} onOpenPod={onOpenPod} />)
}
const podPanel = (name: string) => screen.getByRole('region', { name: `Pod ${name}` })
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

    it('draws a forest: top-level pods side by side, each with the pods under it hanging below', () => {
        mount()
        const forest = document.querySelector('.space-chart-forest')!
        const roots = [...forest.children].map((node) => within(node as HTMLElement).getAllByRole('region')[0]!.getAttribute('aria-label'))
        expect(roots).toEqual(['Pod product', 'Pod sales'])
        const under = podPanel('product').closest('li')!.querySelector('.space-chart-children')!
        expect([...under.children].map((node) => node.querySelector('section')!.getAttribute('aria-label'))).toEqual(['Pod backend', 'Pod frontend'])
        // sales has nothing under it, so it draws no bar to hang pods from.
        expect(podPanel('sales').closest('li')!.querySelector('.space-chart-children')).toBeNull()
    })

    it('a pod says its name, whether it is private, its open tasks, and who is in it', () => {
        mount()
        const frontend = podPanel('frontend')
        expect(within(frontend).getByRole('button', { name: 'frontend' })).toBeInTheDocument()
        expect(frontend).toHaveAttribute('data-private', 'false')
        expect(frontend.querySelector('[data-pod-tasks]')).toHaveAccessibleName('3 open tasks')
        expect(frontend.querySelector('[data-pod-counts]')).toHaveTextContent('1 person · 1 agent · 1 open')
        // A private pod carries a lock, and its panel the dashed outline.
        expect(podPanel('backend')).toHaveAttribute('data-private', 'true')
        expect(within(podPanel('backend')).getByLabelText('Private pod')).toBeInTheDocument()
        expect(within(podPanel('product')).getByText('What we build')).toBeInTheDocument()
        fireEvent.click(within(frontend).getByRole('button', { name: 'frontend' }))
        expect(onOpenPod).toHaveBeenCalledWith('frontend')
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
        // The lead is first in its pod, and the others sit under it.
        expect(lead.closest('.space-chart-reports')).toBeNull()
        fireEvent.click(within(lead).getByRole('button', { name: 'Frontend Lead' }))
        expect(onOpenPosition).toHaveBeenCalledWith('p-fe-lead')
    })

    it('folds a run of one title into a row that opens on click, and shows an open position as an empty seat', () => {
        mount()
        const run = within(podPanel('sales')).getByRole('button', { name: /SDR × 3, 2 open/ })
        expect(run).toHaveAttribute('aria-expanded', 'false')
        expect(box('p-sdr-1')).toBeNull()
        fireEvent.click(run)
        expect(run).toHaveAttribute('aria-expanded', 'true')
        expect(within(box('p-sdr-1')).getByText('Priya')).toBeInTheDocument()
        expect(box('p-sdr-2')).toHaveAttribute('data-open', 'true')
        expect(within(box('p-sdr-2')).getByText('Open')).toBeInTheDocument()
        expect(box('p-sdr-1').closest('.space-chart-reports')).not.toBeNull()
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
        fireEvent.click(within(podPanel('sales')).getByRole('button', { name: /SDR × 3/ }))
        expect(box('p-sdr-2')).toHaveAttribute('data-dim', 'false')
    })

    it('collapses a pod to a line, with the pods under it, and expands it again', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Collapse product' }))
        expect(box('p-pm')).toBeNull()
        expect(screen.queryByRole('region', { name: 'Pod frontend' })).toBeNull()
        expect(within(podPanel('product')).getByText('1 position · 2 pods under it')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Expand product' }))
        expect(box('p-pm')).not.toBeNull()
        expect(podPanel('frontend')).toBeInTheDocument()
    })

    it('draws a pod under one the reader cannot see as a root that says so', () => {
        mount({ pods: [pod('finance', { parentHidden: true })], positions: [] })
        expect(within(podPanel('finance')).getByText('under a pod you can’t see')).toBeInTheDocument()
        expect(podPanel('finance').closest('ul')).toHaveClass('space-chart-forest')
        expect(within(podPanel('finance')).getByText('No lead position')).toBeInTheDocument()
    })
})
