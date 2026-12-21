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
            if (channel === 'todo:save') return { list: { blocks: [] } }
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
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:save', expect.anything()))
        const saved = invoke.mock.calls.find(([channel]) => channel === 'todo:save')![1] as { list: { blocks: { item: Record<string, unknown> }[] } }
        expect(saved.list.blocks[0].item).toMatchObject({ key: 'tabc12345', text: 'call Sam Smith due:2099-01-03' })
        expect(saved.list.blocks[0].item).not.toHaveProperty('due')
        expect(saved.list.blocks[0].item).not.toHaveProperty('priority')
    })
})
