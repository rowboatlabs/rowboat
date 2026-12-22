import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TodoView } from './todo-view'

// Deleting a dismissed to-do can't be undone, so it asks first (2026-12-10).
const item = { raw: '- [x] Ship the theme', done: true, checked: true, text: 'Ship the theme', key: 'k1', assignee: null, details: [], receipts: [] }
// Typed wide so each describe can swap in its own fixtures (2026-12-21, #1814).
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'todo:get') return { list: { blocks: [] }, running: [], sessions: {}, suggestions: [] }
    if (channel === 'todo:listArchived') return { items: [{ month: '2026-12', blockIndex: 0, date: null, item }] }
    if (channel === 'sessions:list') return { sessions: [] }
    if (channel === 'home:threads') return { threads: [] }
    if (channel === 'todo:getPlanner') return null
    if (channel === 'todo:deleteArchived') return { success: true }
    return {}
})
beforeEach(() => {
    invoke.mockClear()
    vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('a dismissed to-do', () => {
    it('is deleted forever only after the confirmation', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        fireEvent.click(await screen.findByRole('button', { name: /Done & dismissed/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }))
        const dialog = screen.getByRole('alertdialog', { name: 'Delete this to-do forever?' })
        expect(dialog).toHaveTextContent('Ship the theme')
        expect(invoke).not.toHaveBeenCalledWith('todo:deleteArchived', expect.anything())
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(invoke).not.toHaveBeenCalledWith('todo:deleteArchived', expect.anything())
        fireEvent.click(screen.getByRole('button', { name: 'Delete forever' }))
        fireEvent.click(screen.getAllByRole('button', { name: 'Delete forever' }).at(-1)!)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:deleteArchived', { month: '2026-12', blockIndex: 0, key: 'k1' }))
    })
})

// An item's key is its id, so an edit keeps it; the due, snooze and priority
// tokens show as chips and edit as text (2026-12-21, sprint T1).
describe('an item with metadata', () => {
    const sam = { key: 'tabc12345', text: 'call Sam', due: '2099-01-02', priority: 1, checked: false, delegated: false, receipts: [], children: [] }
    beforeEach(() => {
        invoke.mockImplementation(async (channel: string): Promise<unknown> => {
            if (channel === 'todo:get') return { list: { blocks: [{ kind: 'item', item: sam }] }, running: [], sessions: {}, suggestions: [] }
            if (channel === 'todo:listArchived') return { items: [] }
            if (channel === 'sessions:list') return { sessions: [] }
            if (channel === 'home:threads') return { threads: [] }
            if (channel === 'todo:getPlanner') return null
            if (channel === 'todo:update') return { success: true }
            return {}
        })
    })

    it('shows its priority and due date', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        expect(await screen.findByTitle('Priority 1')).toHaveTextContent('!1')
        expect(screen.getByTitle('Due 2099-01-02')).toHaveTextContent(/Jan/)
    })

    it('edits the tokens as text and keeps its key', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        fireEvent.click(await screen.findByRole('button', { name: 'Edit to-do: call Sam' }))
        const input = screen.getByDisplayValue('call Sam due:2099-01-02 !1')
        fireEvent.change(input, { target: { value: 'call Sam Smith due:2099-01-03' } })
        fireEvent.blur(input)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:update', { key: 'tabc12345', text: 'call Sam Smith due:2099-01-03' }))
    })
})

// Each edit goes to core as one targeted op by id, in order, instead of a
// debounced save of the whole list (2026-12-21, sprint T2).
describe('editing the list', () => {
    const step = { key: 'tstep0001', text: 'book venue', checked: false, delegated: false, receipts: [], children: [] }
    const plan = { key: 'tplan0001', text: 'Plan offsite', checked: false, delegated: false, receipts: [], children: [step] }
    let handlers: Record<string, (event: unknown) => void>
    let failNext: string | null
    beforeEach(() => {
        handlers = {}
        failNext = null
        vi.stubGlobal('ipc', {
            invoke,
            on: (channel: string, fn: (event: unknown) => void) => { handlers[channel] = fn; return () => {} },
            send: () => {},
        })
        invoke.mockImplementation(async (channel: string): Promise<unknown> => {
            if (channel === 'todo:get') return { list: { blocks: [{ kind: 'item', item: plan }] }, running: [], sessions: {}, suggestions: [] }
            if (channel === 'todo:listArchived') return { items: [] }
            if (channel === 'sessions:list') return { sessions: [] }
            if (channel === 'home:threads') return { threads: [] }
            if (channel === 'todo:getPlanner') return null
            if (channel === failNext) return { success: false, error: 'disk full' }
            if (channel.startsWith('todo:')) return { success: true }
            return {}
        })
    })
    const calls = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

    it('checks a parent with one toggle op, and its steps show checked at once', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await screen.findByRole('button', { name: 'Edit to-do: Plan offsite' })
        const [parentBox, stepBox] = screen.getAllByRole('checkbox') as HTMLInputElement[]
        fireEvent.click(parentBox)
        expect(stepBox.checked).toBe(true)
        await waitFor(() => expect(calls('todo:toggle')).toEqual([{ key: 'tplan0001', checked: true }]))
        expect(calls('todo:save')).toEqual([])
    })

    it('renames a step by its own key and removes a cleared line', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        fireEvent.click(await screen.findByRole('button', { name: 'Edit to-do: book venue' }))
        const input = screen.getByDisplayValue('book venue')
        fireEvent.change(input, { target: { value: 'book the barn' } })
        fireEvent.blur(input)
        fireEvent.click(await screen.findByRole('button', { name: 'Edit to-do: Plan offsite' }))
        const parent = screen.getByDisplayValue('Plan offsite')
        fireEvent.change(parent, { target: { value: '' } })
        fireEvent.blur(parent)
        await waitFor(() => expect(calls('todo:remove')).toEqual([{ key: 'tplan0001' }]))
        expect(calls('todo:update')).toEqual([{ key: 'tstep0001', text: 'book the barn' }])
        // Sent in the order typed.
        const order = invoke.mock.calls.map(([c]) => c).filter((c) => c === 'todo:update' || c === 'todo:remove')
        expect(order).toEqual(['todo:update', 'todo:remove'])
        expect(screen.queryByText('Plan offsite')).toBeNull()
    })

    it('reloads from disk when an op fails', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await screen.findByRole('button', { name: 'Edit to-do: Plan offsite' })
        failNext = 'todo:toggle'
        const gets = calls('todo:get').length
        fireEvent.click(screen.getAllByRole('checkbox')[1])
        await waitFor(() => expect(calls('todo:get').length).toBe(gets + 1))
        expect((screen.getAllByRole('checkbox')[1] as HTMLInputElement).checked).toBe(false)
    })

    it('reloads when core says the list changed (a hand edit to todo.md)', async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await screen.findByRole('button', { name: 'Edit to-do: Plan offsite' })
        const gets = calls('todo:get').length
        handlers['todo:events']({ type: 'list_changed' })
        await waitFor(() => expect(calls('todo:get').length).toBe(gets + 1))
    })
})
