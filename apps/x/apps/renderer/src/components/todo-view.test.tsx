import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TodoView } from './todo-view'

// Deleting a dismissed to-do can't be undone, so it asks first (2026-12-10).
const item = { raw: '- [x] Ship the theme', done: true, checked: true, text: 'Ship the theme', key: 'k1', assignee: null, details: [], receipts: [] }
const invoke = vi.fn(async (channel: string) => {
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
