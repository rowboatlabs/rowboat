import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))

import { resetChartStore } from '@/lib/spaces-chart'
import { MEMBERS, sampleChart } from '@/lib/spaces-chart-fixtures.test-util'
import { PodDialog, podFormOps } from './chart-pod-dialog'

// New pod, and Put on the org chart (2026-12-01): one batch, all or none.

let refusal: string | null
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel !== 'spaces:applyChart') throw new Error(`unexpected ${channel}`)
    if (refusal) throw new Error(refusal)
    return { chart: sampleChart(), created: { pods: { 'new:pod': 'NEWSPACE' }, positions: {} } }
})
const onDone = vi.fn()
const onClose = vi.fn()
function mount(props: Partial<Parameters<typeof PodDialog>[0]> = {}) {
    return render(<PodDialog orgId="org" chart={sampleChart()} members={MEMBERS} selfMemberId="arjun" selfIsAdmin onClose={onClose} onDone={onDone} {...props} />)
}
const sentOps = (): spaces.ChartOp[] => (invoke.mock.calls.at(-1)![1] as { ops: spaces.ChartOp[] }).ops
const pick = (label: string, name: RegExp, nth = 0) => {
    fireEvent.click(screen.getAllByRole('button', { name: label })[nth]!)
    fireEvent.click(screen.getByRole('option', { name }))
}

beforeEach(() => {
    resetChartStore()
    refusal = null
    invoke.mockClear()
    onDone.mockClear()
    onClose.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(cleanup)

describe('the batch a filled form is', () => {
    it('is the pod with its lead, then its positions: a count for open ones, one position for a holder', () => {
        expect(podFormOps({
            name: ' design ', visibility: 'open', purpose: ' How it looks ', parent: 'product', lead: { title: '', holder: 'arjun' },
            rows: [{ title: 'Designer', holder: undefined, count: 3 }, { title: 'Illustrator', holder: 'scout', count: 1 }, { title: '  ', holder: undefined, count: 2 }],
        })).toEqual({
            ref: 'new:pod',
            ops: [
                { op: 'create_pod', ref: 'new:pod', name: 'design', visibility: 'open', purpose: 'How it looks', parent: 'product', lead: { title: 'Lead', holder: 'arjun' } },
                { op: 'create_position', pod: 'new:pod', title: 'Designer', count: 3 },
                { op: 'create_position', pod: 'new:pod', title: 'Illustrator', holder: 'scout' },
            ],
        })
    })

    it('puts an existing space on the chart with adopt_space, its positions named by the space', () => {
        expect(podFormOps({ adopt: 'S9', name: '', visibility: 'private', purpose: '', parent: undefined, lead: { title: 'Design Lead', holder: undefined }, rows: [{ title: 'Designer', holder: undefined, count: 1 }] })).toEqual({
            ref: 'S9',
            ops: [{ op: 'adopt_space', spaceId: 'S9', lead: { title: 'Design Lead' } }, { op: 'create_position', pod: 'S9', title: 'Designer' }],
        })
    })
})

describe('the New pod form', () => {
    it('defaults to an open top-level pod led by you, applies it as one batch, and hands back the new space', async () => {
        mount()
        expect(screen.getByRole('button', { name: 'Create pod' })).toBeDisabled()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        expect(screen.getByLabelText('Lead title')).toHaveValue('Lead')
        expect(screen.getByRole('button', { name: 'Lead holder' })).toHaveTextContent('Arjun')
        expect(screen.getByRole('radio', { name: /^Open/ })).toBeChecked()
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onDone).toHaveBeenCalledWith('NEWSPACE'))
        expect(invoke).toHaveBeenCalledTimes(1)
        expect(sentOps()).toEqual([{ op: 'create_pod', ref: 'new:pod', name: 'growth', visibility: 'open', lead: { title: 'Lead', holder: 'arjun' } }])
        expect(onClose).toHaveBeenCalled()
    })

    it('takes more positions, a private space, and what the pod is for', async () => {
        mount()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        fireEvent.change(screen.getByLabelText('What it is for'), { target: { value: 'More of the right customers.' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add a position' }))
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Growth Engineer' } })
        fireEvent.change(screen.getByLabelText('How many'), { target: { value: '2' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add a position' }))
        fireEvent.change(screen.getAllByLabelText('Title')[1]!, { target: { value: 'Analyst' } })
        pick('Holder', /Scout/, 1)
        // One position for one holder: the count is not offered beside a name.
        expect(screen.getAllByLabelText('How many')[1]).toBeDisabled()
        expect(screen.getByText('Scout will join #growth, and one message there names their position. An agent is not started by it: give it a task or mention it.')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('radio', { name: /^Private/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onDone).toHaveBeenCalled())
        expect(sentOps()).toEqual([
            { op: 'create_pod', ref: 'new:pod', name: 'growth', visibility: 'private', purpose: 'More of the right customers.', lead: { title: 'Lead', holder: 'arjun' } },
            { op: 'create_position', pod: 'new:pod', title: 'Growth Engineer', count: 2 },
            { op: 'create_position', pod: 'new:pod', title: 'Analyst', holder: 'scout' },
        ])
    })

    it('offers people and team agents as holders, never a personal agent', () => {
        mount()
        fireEvent.click(screen.getByRole('button', { name: 'Lead holder' }))
        const offered = within(screen.getByRole('listbox', { name: 'Lead holder' })).getAllByRole('option').map((o) => o.textContent)
        expect(offered.some((text) => text?.includes('Scout'))).toBe(true)
        expect(offered.some((text) => text?.includes('Helper'))).toBe(false)
        expect(screen.getByPlaceholderText('Search people and agents')).toBeInTheDocument()
    })

    it('says what the app can already see is wrong: a top-level pod led by an agent, a member picked twice', () => {
        mount()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'robots' } })
        pick('Lead holder', /Scout/)
        expect(screen.getByText('The lead of a top-level pod must be a person: pick one, or put this pod under another.')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create pod' })).toBeDisabled()
        pick('Lead holder', /Arjun/)
        fireEvent.click(screen.getByRole('button', { name: 'Add a position' }))
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Second' } })
        pick('Holder', /Arjun/)
        expect(screen.getByText('Arjun is picked twice: a member holds one position in a pod.')).toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalled()
    })

    it('does not drop a position that was filled in and not named: it says which row, and waits', async () => {
        mount()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        fireEvent.click(screen.getByRole('button', { name: 'Add a position' }))
        // The title's placeholder is a prompt, not a title: a holder picked beside it is not a position yet.
        expect(screen.getByLabelText('Title')).toHaveAttribute('placeholder', 'Position title')
        pick('Holder', /Scout/)
        expect(screen.getByText('Scout’s position needs a title: type one, or remove the row.')).toBeInTheDocument()
        expect(screen.getByLabelText('Title')).toHaveAttribute('aria-invalid', 'true')
        expect(screen.getByRole('button', { name: 'Create pod' })).toBeDisabled()
        // Nor is Scout promised a place the batch would not have made.
        expect(screen.queryByText(/Scout will join/)).toBeNull()
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Analyst' } })
        expect(screen.getByText('Scout will join #growth, and one message there names their position. An agent is not started by it: give it a task or mention it.')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Add a position' }))
        fireEvent.change(screen.getAllByLabelText('How many')[1]!, { target: { value: '3' } })
        expect(screen.getByText('The row of 3 open positions needs a title: type one, or remove the row.')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Create pod' })).toBeDisabled()
        // A row nothing was put in is no position, and stops nothing.
        fireEvent.change(screen.getAllByLabelText('How many')[1]!, { target: { value: '1' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onDone).toHaveBeenCalled())
        expect(sentOps()).toEqual([
            { op: 'create_pod', ref: 'new:pod', name: 'growth', visibility: 'open', lead: { title: 'Lead', holder: 'arjun' } },
            { op: 'create_position', pod: 'new:pod', title: 'Analyst', holder: 'scout' },
        ])
    })

    it('keeps its buttons, and what stops it, out of the part that scrolls', () => {
        mount()
        const body = document.querySelector('[data-pod-form-body]')!
        expect(body.className).toContain('overflow-y-auto')
        expect(body.contains(screen.getByLabelText('Name'))).toBe(true)
        expect(body.contains(screen.getByRole('button', { name: 'Create pod' }))).toBe(false)
        pick('Lead holder', /Scout/)
        expect(body.contains(document.querySelector('[data-pod-problem]'))).toBe(false)
    })

    it('opens under the pod a lead manages, since the top of the chart is an admin’s', async () => {
        // Tushar leads frontend and is no admin.
        mount({ selfMemberId: 'tushar', selfIsAdmin: false })
        expect(screen.getByRole('combobox', { name: 'Under' })).toHaveTextContent('#frontend')
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'web' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        await waitFor(() => expect(onDone).toHaveBeenCalled())
        expect(sentOps()[0]).toMatchObject({ op: 'create_pod', name: 'web', parent: 'frontend', lead: { holder: 'tushar' } })
    })

    it('shows Harbor’s refusal as it came back, and keeps what was typed', async () => {
        refusal = 'only an admin can make a top-level pod'
        mount()
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'growth' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create pod' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('only an admin can make a top-level pod')
        expect(onDone).not.toHaveBeenCalled()
        expect(screen.getByLabelText('Name')).toHaveValue('growth')
    })

    it('puts an existing space on the chart: no name to type, no visibility to choose', async () => {
        mount({ adopt: { id: 'S9', name: 'design', visibility: 'private' } })
        expect(screen.getByRole('heading', { name: 'Put #design on the org chart' })).toBeInTheDocument()
        expect(screen.queryByLabelText('Name')).toBeNull()
        expect(screen.queryByRole('radio')).toBeNull()
        fireEvent.change(screen.getByLabelText('Lead title'), { target: { value: 'Design Lead' } })
        fireEvent.click(screen.getByRole('button', { name: 'Put on the chart' }))
        await waitFor(() => expect(onDone).toHaveBeenCalledWith('S9'))
        expect(sentOps()).toEqual([{ op: 'adopt_space', spaceId: 'S9', lead: { title: 'Design Lead', holder: 'arjun' } }])
    })
})
