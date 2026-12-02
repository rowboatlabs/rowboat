import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/spaces/atoms', () => ({ MemberAvatar: ({ name, agent }: { name: string; agent?: boolean }) => <span data-testid="avatar" data-agent={agent ? 'true' : 'false'}>{name[0]}</span> }))

import { ChartCanvas, type ChartDrops, type ChartFilter } from './chart-canvas'
import { memberMap, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'

// The chart's canvas (2026-12-02, autonomous spaces): each space as its DRI's
// box with the space's name on it, its other members below, and drops.

const onOpenSpace = vi.fn()
const onOpenCharter = vi.fn()
const onOpenTask = vi.fn()
function mount(chart: spaces.Chart = sampleChart(), props: { filter?: ChartFilter; drops?: ChartDrops } = {}) {
    return render(<ChartCanvas orgId="org" chart={chart} members={memberMap()} filter={props.filter ?? 'everyone'} onOpenSpace={onOpenSpace} onOpenCharter={onOpenCharter} onOpenTask={onOpenTask} {...(props.drops ? { drops: props.drops } : {})} />)
}
const space = (name: string) => screen.getByRole('region', { name: `Space ${name}` })
const box = (id: string) => document.querySelector<HTMLElement>(`[data-chart-member="${id}"]`)!

afterEach(() => {
    cleanup()
    onOpenSpace.mockClear(); onOpenCharter.mockClear(); onOpenTask.mockClear()
})

describe('the chart canvas', () => {
    it('draws each space as its DRI under the space’s name, with everyone else hanging below', () => {
        mount()
        const fe = space('frontend')
        expect(fe).toContainElement(box('scout'))
        expect(within(box('scout')).getByText('DRI')).toBeInTheDocument()
        const below = screen.getByRole('group', { name: 'Members of frontend' })
        expect([...below.querySelectorAll('[data-chart-member]')].map((n) => n.getAttribute('data-chart-member'))).toEqual(['tushar', 'ada'])
        expect(within(box('ada')).getByText('Agent')).toBeInTheDocument()
        expect(within(box('ada')).getByText('Build the login screen')).toBeInTheDocument()
        expect(within(box('ada')).getByText('+1')).toBeInTheDocument()
        expect(within(box('tushar')).getByText('Idle')).toBeInTheDocument()
        expect(fe.querySelector('[data-space-tasks]')).toHaveAccessibleName('3 open tasks')
    })

    it('opens the space from its name, its charter, and a member’s task', () => {
        mount()
        fireEvent.click(within(space('frontend')).getByRole('button', { name: 'frontend' }))
        expect(onOpenSpace).toHaveBeenCalledWith('frontend')
        fireEvent.click(screen.getByRole('button', { name: 'Open the charter of frontend' }))
        expect(onOpenCharter).toHaveBeenCalledWith('frontend')
        fireEvent.click(within(box('ada')).getByRole('button'))
        expect(onOpenTask).toHaveBeenCalledWith('frontend', 't2')
        // sales has no charter.
        expect(screen.queryByRole('button', { name: 'Open the charter of sales' })).toBeNull()
    })

    it('says when a space has no DRI, and marks a private one', () => {
        mount()
        const sales = space('sales')
        expect(within(sales).getByText('No DRI')).toBeInTheDocument()
        expect(sales).toHaveAttribute('data-private', 'true')
        expect(within(sales).getByLabelText('Private space')).toBeInTheDocument()
    })

    it('dims the other kind under People and Agents', () => {
        mount(sampleChart(), { filter: 'people' })
        expect(box('ada')).toHaveAttribute('data-dim', 'true')
        expect(box('tushar')).toHaveAttribute('data-dim', 'false')
    })

    it('folds a space’s members away and brings them back', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Collapse frontend' }))
        expect(box('ada')).toBeNull()
        expect(box('scout')).not.toBeNull()
        expect(space('frontend').querySelector('[data-space-folded]')).toHaveTextContent('2 members folded')
        fireEvent.click(screen.getByRole('button', { name: 'Expand frontend' }))
        expect(box('ada')).not.toBeNull()
    })

    it('says where a drop landed: a space, its DRI, or the empty canvas', () => {
        const onDrop = vi.fn()
        mount(sampleChart(), { drops: { accepts: () => true, onDrop } })
        const drop = (el: HTMLElement) => {
            fireEvent.dragOver(el, { dataTransfer: { dropEffect: '' } })
            fireEvent(el, createEvent.drop(el, { dataTransfer: {} }))
        }
        drop(space('sales'))
        drop(box('scout'))
        drop(screen.getByRole('group', { name: 'Chart canvas' }))
        expect(onDrop.mock.calls.map((c) => c[0])).toEqual([{ kind: 'space', spaceId: 'sales' }, { kind: 'dri', spaceId: 'frontend' }, { kind: 'canvas' }])
    })
})
