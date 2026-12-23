import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TodoView } from './todo-view'
import { snoozeValue } from '@/lib/todo-snooze'

// `h` snoozes with email's picker, z undoes it, a snooze comes back to Today
// on its own, and a planner item's source chip opens where it came from
// (2026-12-22, Brain & Todo sprint T6).

const day = (offset: number) => {
    const d = new Date()
    d.setDate(d.getDate() + offset)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const mk = (key: string, extra: Record<string, unknown> = {}) => ({ key, text: key, checked: false, delegated: false, receipts: [], children: [], ...extra })

let items: ReturnType<typeof mk>[] = []
let suggestions: string[] = []
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'todo:get') return { list: { blocks: items.map((item) => ({ kind: 'item', item })) }, running: [], sessions: {}, suggestions }
    if (channel === 'todo:listArchived') return { items: [] }
    if (channel === 'sessions:list') return { sessions: [] }
    if (channel === 'home:threads') return { threads: [] }
    if (channel === 'todo:getPlanner') return null
    if (channel.startsWith('todo:')) return { success: true }
    return {}
})

beforeEach(() => {
    invoke.mockClear()
    suggestions = []
    localStorage.setItem('todo.view', 'today')
    vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.removeItem('todo.view')
})

const press = (key: string) => fireEvent.keyDown(document.body, { key })
const shown = () => [...document.querySelectorAll('[data-todo-key]')].map((el) => el.getAttribute('data-todo-key'))
const mount = async (props: Partial<Parameters<typeof TodoView>[0]> = {}) => {
    render(<TodoView onOpenNote={() => {}} onOpenInChat={() => {}} {...props} />)
    await screen.findAllByRole('button', { name: /^Edit to-do: / })
}

describe('snooze (h)', () => {
    beforeEach(() => {
        items = [mk('call Sam', { due: day(0), children: [mk('step one')] }), mk('pay rent', { due: day(0) })]
    })

    it('opens the picker on the cursor row, moves the pick to Upcoming, and z brings it back', async () => {
        await mount()
        expect(shown()).toEqual(['call Sam', 'step one', 'pay rent'])
        press('j')
        press('h')
        expect(screen.getByRole('heading', { name: 'Snooze until…' })).toBeInTheDocument()
        fireEvent.click(screen.getAllByRole('option').find((o) => /^Tomorrow/.test(o.textContent ?? ''))!)

        const tomorrow = new Date()
        tomorrow.setDate(tomorrow.getDate() + 1)
        tomorrow.setHours(8, 0, 0, 0)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:update', { key: 'call Sam', snoozeUntil: snoozeValue(tomorrow) }))
        expect(shown()).toEqual(['pay rent'])
        // The cursor moved on to what is left on the tab.
        expect(document.querySelector('[data-cursor]')?.getAttribute('data-todo-key')).toBe('pay rent')

        press('z')
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:update', { key: 'call Sam', snoozeUntil: null }))
        expect(shown()).toEqual(['call Sam', 'step one', 'pay rent'])
    })

    it('takes a custom time from the picker', async () => {
        await mount()
        press('j')
        press('h')
        fireEvent.change(screen.getByLabelText('Custom time'), { target: { value: `${day(5)}T14:30` } })
        fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:update', { key: 'call Sam', snoozeUntil: `${day(5)}T14:30` }))
    })

    it('does nothing on a step, which goes where its parent does', async () => {
        await mount()
        press('j'); press('j')
        press('h')
        expect(screen.queryByRole('heading', { name: 'Snooze until…' })).toBeNull()
    })

    it('offers to unsnooze a snoozed to-do', async () => {
        items = [mk('later one', { snoozeUntil: day(2) }), mk('pay rent', { due: day(0) })]
        localStorage.setItem('todo.view', 'upcoming')
        await mount()
        press('j')
        press('h')
        expect(screen.getByRole('heading').textContent).toMatch(/^Snoozed until /)
        fireEvent.click(screen.getAllByRole('option').find((o) => /Unsnooze now/.test(o.textContent ?? ''))!)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:update', { key: 'later one', snoozeUntil: null }))
    })

    it('a snooze comes back to Today at its time with nobody touching the list', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
        const soon = new Date(Date.now() + 2 * 60 * 1000)
        items = [mk('back soon', { snoozeUntil: snoozeValue(soon) }), mk('pay rent', { due: day(0) })]
        // Late in the day the snooze can land tomorrow; the test needs it today.
        if (snoozeValue(soon).slice(0, 10) !== day(0)) return
        await mount()
        expect(shown()).toEqual(['pay rent'])
        await act(async () => { vi.advanceTimersByTime(3 * 60 * 1000) })
        expect(shown()).toContain('back soon')
    })
})

describe('source links', () => {
    const source = { label: 'Re: Q3 pricing', path: 'gmail_sync/18c3f.md' }
    beforeEach(() => {
        items = [mk('send Maya the deck', { due: day(0), proposed: true, source })]
    })

    it('shows a chip that opens the source', async () => {
        const onOpenSource = vi.fn()
        await mount({ onOpenSource })
        fireEvent.click(screen.getByRole('button', { name: 'From email: Re: Q3 pricing' }))
        expect(onOpenSource).toHaveBeenCalledWith(source)
        // The chip is not the row: its editor did not open.
        expect(screen.getByRole('button', { name: 'Edit to-do: send Maya the deck' })).toBeInTheDocument()
    })

    it('opens a path source as a note without a handler', async () => {
        const onOpenNote = vi.fn()
        await mount({ onOpenNote })
        fireEvent.click(screen.getByRole('button', { name: 'From email: Re: Q3 pricing' }))
        expect(onOpenNote).toHaveBeenCalledWith('gmail_sync/18c3f.md')
    })

    it('a suggestion shows its text and its source as a chip, and accepts with the token', async () => {
        suggestions = ['prep the board agenda from:[Board sync](calendar_sync/ev42.json)']
        const onOpenSource = vi.fn()
        await mount({ onOpenSource })
        expect(screen.getByText('prep the board agenda')).toBeInTheDocument()
        expect(screen.queryByText(/from:\[/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'From meeting: Board sync' }))
        expect(onOpenSource).toHaveBeenCalledWith({ label: 'Board sync', path: 'calendar_sync/ev42.json' })
        fireEvent.click(screen.getByRole('button', { name: 'Accept suggestion' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:acceptSuggestion', { text: suggestions[0] }))
    })
})
