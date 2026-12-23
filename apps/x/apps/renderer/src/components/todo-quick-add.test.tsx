import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TODO_ADDED_EVENT } from '@/lib/todo-quick-add'
import { TodoQuickAddDialog } from './todo-quick-add'

// ⌘⇧T's box (2026-12-22, sprint T4).
const invoke = vi.fn(async (): Promise<unknown> => ({ success: true }))
beforeEach(() => {
  invoke.mockClear()
  vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 22, 15, 0))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const field = () => screen.getByRole('textbox', { name: 'New to-do' }) as HTMLInputElement

describe('TodoQuickAddDialog', () => {
  it('shows what it read and saves the line with tokens, then closes', async () => {
    const onOpenChange = vi.fn()
    const added = vi.fn()
    window.addEventListener(TODO_ADDED_EVENT, added)
    render(<TodoQuickAddDialog open onOpenChange={onOpenChange} />)
    expect(document.activeElement).toBe(field())
    fireEvent.change(field(), { target: { value: 'call Sam tomorrow 3pm !1' } })
    expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('Tomorrow')
    expect(screen.getByTestId('quick-add-preview')).toHaveTextContent('!1')
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:addItem', { text: 'call Sam due:2026-12-23T15:00 !1', run: false }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    await waitFor(() => expect(added).toHaveBeenCalled())
    window.removeEventListener(TODO_ADDED_EVENT, added)
  })

  it('Shift+Enter adds and stays open for the next one', async () => {
    const onOpenChange = vi.fn()
    render(<TodoQuickAddDialog open onOpenChange={onOpenChange} />)
    fireEvent.change(field(), { target: { value: 'buy milk' } })
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:addItem', { text: 'buy milk', run: false }))
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(field().value).toBe('')
  })

  it('hands a line that tags @rowboat straight to a run', async () => {
    render(<TodoQuickAddDialog open onOpenChange={() => {}} />)
    fireEvent.change(field(), { target: { value: '@rowboat draft the memo fri' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('todo:addItem', { text: '@rowboat draft the memo due:2026-12-25', run: true }))
  })

  it('adds nothing for an empty line, and shows no preview without a date', () => {
    render(<TodoQuickAddDialog open onOpenChange={() => {}} />)
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.change(field(), { target: { value: 'buy sun cream' } })
    expect(screen.queryByTestId('quick-add-preview')).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })
})
