import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

// Keyboard triage on the list (2026-12-22, sprint T3): a j/k cursor, x / e / #
// / ⌥↑⌥↓ on its row, z to undo, ? for the sheet and ⌘K for the commands.
describe('keyboard triage', () => {
    const step = (key: string) => ({ key, text: `step ${key}`, checked: false, delegated: false, receipts: [], children: [] })
    const row = (key: string, children: unknown[] = []) => ({ key, text: `item ${key}`, checked: false, delegated: false, receipts: [], children })
    const blocks = () => [{ kind: 'item', item: row('a', [step('a1')]) }, { kind: 'item', item: row('b') }, { kind: 'item', item: row('c') }]
    let list = blocks()
    let dismissGate: Promise<void> | undefined
    beforeEach(() => {
        list = blocks()
        dismissGate = undefined
        invoke.mockImplementation(async (channel: string): Promise<unknown> => {
            if (channel === 'todo:get') return { list: { blocks: list }, running: [], sessions: {}, suggestions: [] }
            if (channel === 'todo:listArchived') return { items: [] }
            if (channel === 'sessions:list') return { sessions: [] }
            if (channel === 'home:threads') return { threads: [] }
            if (channel === 'todo:getPlanner') return null
            if (channel === 'todo:toggle' || channel === 'todo:move' || channel === 'todo:update') return { success: true }
            if (channel === 'todo:dismiss') {
                await dismissGate
                return { success: true, wasProposed: false }
            }
            return {}
        })
    })

    const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key, ...init })
    const cursor = () => document.querySelector('[data-cursor]')?.getAttribute('data-todo-key') ?? null
    const order = () => [...document.querySelectorAll('[data-todo-key]')].map((el) => el.getAttribute('data-todo-key'))
    const mount = async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await screen.findByText('item c')
    }

    it('walks the rows with j/k and the arrows, steps included, and Esc lets go', async () => {
        await mount()
        expect(cursor()).toBeNull()
        press('j')
        expect(cursor()).toBe('a')
        press('j')
        expect(cursor()).toBe('a1')
        press('ArrowDown')
        expect(cursor()).toBe('b')
        press('k')
        press('ArrowUp')
        expect(cursor()).toBe('a')
        press('k')
        expect(cursor()).toBe('a')
        press('Escape')
        expect(cursor()).toBeNull()
    })

    it('a click puts the cursor on the row', async () => {
        await mount()
        fireEvent.mouseDown(document.querySelector('[data-todo-key="c"]')!)
        expect(cursor()).toBe('c')
    })

    it('keys still work with focus on a row’s checkbox', async () => {
        await mount()
        const box = document.querySelector('[data-todo-key="c"] input[type="checkbox"]') as HTMLInputElement
        box.focus()
        fireEvent.keyDown(box, { key: 'j' })
        expect(cursor()).toBe('a')
    })

    it('x completes the cursor row and z reopens it', async () => {
        await mount()
        press('j'); press('j'); press('j')
        press('x')
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:toggle', { key: 'b', checked: true }))
        expect(screen.getByText('item b').closest('[class*="line-through"]')).toBeTruthy()
        press('z')
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:toggle', { key: 'b', checked: false }))
    })

    it('⌥↓ moves the row down, and z puts it back', async () => {
        await mount()
        press('j'); press('j'); press('j')
        press('ArrowDown', { altKey: true })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:move', { key: 'b', targetKey: 'c', position: 'after' }))
        expect(order()).toEqual(['a', 'a1', 'c', 'b'])
        expect(cursor()).toBe('b')
        press('z')
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:move', { key: 'b', targetKey: 'c', position: 'before' }))
        expect(order()).toEqual(['a', 'a1', 'b', 'c'])
    })

    it('⌥↑ on the first row does nothing', async () => {
        await mount()
        press('j')
        press('ArrowUp', { altKey: true })
        expect(invoke).not.toHaveBeenCalledWith('todo:move', expect.anything())
    })

    it('# takes the row off at once but dismisses only after the undo window', async () => {
        await mount()
        press('j'); press('j'); press('j')
        vi.useFakeTimers()
        try {
            press('#')
            expect(order()).toEqual(['a', 'a1', 'c'])
            // The cursor moves on to the next row.
            expect(cursor()).toBe('c')
            expect(invoke).not.toHaveBeenCalledWith('todo:dismiss', expect.anything())
            await vi.advanceTimersByTimeAsync(5000)
        } finally {
            vi.useRealTimers()
        }
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:dismiss', { key: 'b' }))
    })

    it('on quit, sends # immediately and waits for the dismissal before answering main', async () => {
        let finish!: () => void
        dismissGate = new Promise((resolve) => { finish = resolve })
        let flush!: (request: { requestId: string }) => void
        vi.stubGlobal('ipc', {
            invoke,
            on: (channel: string, handler: typeof flush) => {
                if (channel === 'email:flushPending') flush = handler
                return () => {}
            },
            send: () => {},
        })
        await mount()
        press('j')
        press('#')
        expect(invoke).toHaveBeenCalledWith('email:heldCount', { count: 1 })
        expect(invoke).not.toHaveBeenCalledWith('todo:dismiss', expect.anything())
        await act(async () => flush({ requestId: 'quit' }))
        expect(invoke).toHaveBeenCalledWith('todo:dismiss', { key: 'a' })
        expect(invoke).not.toHaveBeenCalledWith('email:pendingFlushed', expect.anything())
        await act(async () => finish())
        expect(invoke).toHaveBeenCalledWith('email:heldCount', { count: 0 })
        expect(invoke).toHaveBeenCalledWith('email:pendingFlushed', { requestId: 'quit' })
        expect(invoke.mock.calls.filter(([channel]) => channel === 'todo:dismiss')).toHaveLength(1)
    })

    it('sends # on pagehide before telling main the page holds nothing', async () => {
        await mount()
        press('j')
        press('#')
        await act(async () => {
            window.dispatchEvent(new Event('pagehide'))
            expect(invoke).toHaveBeenCalledWith('todo:dismiss', { key: 'a' })
            expect(invoke).toHaveBeenLastCalledWith('email:heldCount', { count: 0 })
        })
    })

    it('z inside the window cancels the dismiss and brings the row back', async () => {
        await mount()
        press('j'); press('j'); press('j')
        vi.useFakeTimers()
        try {
            press('#')
            expect(order()).toEqual(['a', 'a1', 'c'])
            press('z')
            expect(invoke).toHaveBeenCalledWith('email:heldCount', { count: 0 })
            await vi.advanceTimersByTimeAsync(6000)
        } finally {
            vi.useRealTimers()
        }
        await waitFor(() => expect(order()).toEqual(['a', 'a1', 'b', 'c']))
        expect(invoke).not.toHaveBeenCalledWith('todo:dismiss', expect.anything())
    })

    it('e opens the cursor row’s editor; keys typed there stay text', async () => {
        await mount()
        press('j')
        press('e')
        const input = await screen.findByDisplayValue('item a')
        fireEvent.keyDown(input, { key: 'j' })
        fireEvent.keyDown(input, { key: 'x' })
        expect(invoke).not.toHaveBeenCalledWith('todo:toggle', expect.anything())
        expect(cursor()).toBe('a')
    })

    it('? opens the shortcut sheet, with Shift+J for the waiting queue', async () => {
        await mount()
        press('?', { shiftKey: true })
        const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
        expect(sheet).toHaveTextContent('Next thread waiting on you')
        expect(sheet).toHaveTextContent('Complete / reopen')
    })

    // Quick add in the add-row (2026-12-22, sprint T4).
    it('the add-row reads a day and a priority as you type', async () => {
        await mount()
        const add = screen.getByLabelText('Add a to-do')
        fireEvent.change(add, { target: { value: 'pay rent in 3 days !2' } })
        expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('!2')
        fireEvent.keyDown(add, { key: 'Enter' })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:addItem', expect.objectContaining({ text: expect.stringMatching(/^pay rent due:\d{4}-\d{2}-\d{2} !2$/) })))
    })

    it('reloads when ⌘⇧T added one elsewhere', async () => {
        await mount()
        const before = invoke.mock.calls.filter(([c]) => c === 'todo:get').length
        window.dispatchEvent(new Event('rowboat:todo-added'))
        await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'todo:get').length).toBeGreaterThan(before))
    })

    it('⌘K lists the to-do commands for the cursor row', async () => {
        await mount()
        press('j')
        press('k', { ctrlKey: true, metaKey: false })
        const palette = await screen.findByRole('dialog', { name: 'To-do commands' })
        expect(palette).toHaveTextContent('Complete')
        expect(palette).toHaveTextContent('Move down')
        expect(palette).not.toHaveTextContent('Move up')
    })
})

// The tabs (2026-12-22, sprint T5): All · Today · Upcoming · Someday · Done,
// on 1–5 and Tab, with counts; the cursor walks only what a tab shows.
describe('the view tabs', () => {
    const day = (offset: number) => {
        const d = new Date()
        d.setDate(d.getDate() + offset)
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }
    const mk = (key: string, extra: Record<string, unknown> = {}) => ({ key, text: key, checked: false, delegated: false, receipts: [], children: [], ...extra })
    const items = [
        mk('someday-a'),
        mk('due-today', { due: day(0) }),
        mk('overdue', { due: day(-2) }),
        mk('later', { due: day(3) }),
        mk('snoozed', { snoozeUntil: day(1) }),
        mk('someday-b'),
        mk('done', { checked: true }),
    ]
    beforeEach(() => {
        localStorage.removeItem('todo.view')
        invoke.mockImplementation(async (channel: string): Promise<unknown> => {
            if (channel === 'todo:get') return { list: { blocks: items.map((item) => ({ kind: 'item', item })) }, running: [], sessions: {}, suggestions: [] }
            if (channel === 'todo:listArchived') return { items: [] }
            if (channel === 'sessions:list') return { sessions: [] }
            if (channel === 'home:threads') return { threads: [] }
            if (channel === 'todo:getPlanner') return null
            if (channel.startsWith('todo:')) return { success: true }
            return {}
        })
    })
    afterEach(() => localStorage.removeItem('todo.view'))
    const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key, ...init })
    const shown = () => [...document.querySelectorAll('[data-todo-key]')].map((el) => el.getAttribute('data-todo-key'))
    const tab = (name: RegExp) => screen.getByRole('button', { name })
    const ready = async () => {
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await screen.findByRole('button', { name: 'Edit to-do: someday-a' })
    }
    const cursorOn = () => document.querySelector('[data-cursor]')?.getAttribute('data-todo-key') ?? null

    it('opens on All, the file as it is, with counts on the tabs', async () => {
        await ready()
        expect(shown()).toEqual(['someday-a', 'due-today', 'overdue', 'later', 'snoozed', 'someday-b', 'done'])
        expect(tab(/^All/)).toHaveAttribute('aria-pressed', 'true')
        expect(tab(/^All/)).toHaveTextContent('All6')
        expect(tab(/^Today/)).toHaveTextContent('Today2')
        expect(tab(/^Upcoming/)).toHaveTextContent('Upcoming2')
        expect(tab(/^Someday/)).toHaveTextContent('Someday2')
    })

    it('2 shows Today with the overdue item first under its own heading', async () => {
        await ready()
        press('2')
        expect(shown()).toEqual(['overdue', 'due-today'])
        expect(screen.getByText('Overdue')).toBeInTheDocument()
        press('3')
        expect(shown()).toEqual(['snoozed', 'later'])
        expect(screen.getByText('Tomorrow')).toBeInTheDocument()
        press('4')
        expect(shown()).toEqual(['someday-a', 'someday-b'])
        press('5')
        expect(shown()).toEqual(['done'])
        // Done takes no new to-dos.
        expect(screen.queryByPlaceholderText(/Add a to-do/)).toBeNull()
    })

    it('Tab and Shift+Tab cycle, and the tab is remembered', async () => {
        await ready()
        press('Tab')
        expect(tab(/^Today/)).toHaveAttribute('aria-pressed', 'true')
        press('Tab', { shiftKey: true })
        press('Tab', { shiftKey: true })
        expect(tab(/^Done/)).toHaveAttribute('aria-pressed', 'true')
        expect(localStorage.getItem('todo.view')).toBe('done')
        cleanup()
        render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} />)
        await waitFor(() => expect(shown()).toEqual(['done']))
        expect(tab(/^Done/)).toHaveAttribute('aria-pressed', 'true')
    })

    it('the cursor walks only the tab\'s rows', async () => {
        await ready()
        press('2')
        press('j')
        expect(cursorOn()).toBe('overdue')
        press('j'); press('j')
        expect(cursorOn()).toBe('due-today')
    })

    it('does not reorder on Today, where the order is by date', async () => {
        await ready()
        press('2')
        press('j')
        press('ArrowDown', { altKey: true })
        expect(invoke.mock.calls.filter(([c]) => c === 'todo:move')).toEqual([])
    })

    it('reorders on Someday past only what it shows', async () => {
        await ready()
        press('4')
        press('j')
        press('ArrowDown', { altKey: true })
        await waitFor(() => expect(invoke.mock.calls.filter(([c]) => c === 'todo:move').map(([, a]) => a))
            .toEqual([{ key: 'someday-a', targetKey: 'someday-b', position: 'after' }]))
    })

    it('a to-do typed on Today with no day is due today', async () => {
        await ready()
        press('2')
        const input = screen.getByPlaceholderText(/Add a to-do/)
        fireEvent.change(input, { target: { value: 'water plants' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:addItem', { text: `water plants due:${day(0)}`, run: false }))
    })
})
