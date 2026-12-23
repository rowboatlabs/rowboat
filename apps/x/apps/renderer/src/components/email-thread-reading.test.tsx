import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { ThreadDetail } from './email-view'
import { isMac } from '@/lib/shortcuts'

// The open thread's reading view (2026-12-19): which messages start folded,
// and what n / p, o / Enter, ; / : and Mod+' do to a rendered thread.

// Hoisted: email-view's imports subscribe to IPC feeds as they load.
vi.hoisted(() => {
  ;(window as unknown as { ipc: unknown }).ipc = {
    invoke: async () => ({}),
    on: () => () => {},
    send: () => {},
  }
})

const thread: blocks.GmailThread = {
  threadId: 't1',
  threadUrl: 'https://mail.google.com/mail/u/0/#inbox/t1',
  subject: 'Launch plan',
  messages: [
    { id: 'm1', from: 'Ana <ana@example.com>', date: '2026-12-15T10:00:00Z', body: 'First read message' },
    { id: 'm2', from: 'Ben <ben@example.com>', date: '2026-12-16T10:00:00Z', body: 'Second unread message', unread: true },
    { id: 'm3', from: 'Cy <cy@example.com>', date: '2026-12-17T10:00:00Z', body: 'Third read message' },
    {
      id: 'm4', from: 'Dee <dee@example.com>', date: '2026-12-18T10:00:00Z',
      body: 'Latest reply\n\nOn Tue, Dec 17, 2026 at 10:00 AM Cy <cy@example.com> wrote:\n> Third read message',
    },
  ],
}

const headers = () => screen.getAllByRole('button', { expanded: undefined }).filter((b) => b.hasAttribute('aria-expanded') && b.closest('.gmail-message-main') && !b.getAttribute('aria-label'))
const expanded = () => headers().map((h) => h.getAttribute('aria-expanded') === 'true')
const focusedIndex = () => document.querySelector('.gmail-message-focused')?.getAttribute('data-message-index') ?? null
const press = (key: string, init: KeyboardEventInit = {}) => act(() => { fireEvent.keyDown(document.body, { key, ...init }) })
const mod = isMac ? { metaKey: true } : { ctrlKey: true }
const bodies = () => Array.from(document.querySelectorAll('.gmail-message-pre')).map((n) => n.textContent)

describe('ThreadDetail reading view', () => {
  afterEach(cleanup)

  it('opens the unread messages and the latest, folding older read ones', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    expect(expanded()).toEqual([false, true, false, true])
    expect(bodies()).toEqual(['Second unread message', 'Latest reply'])
  })

  it('walks the messages with n / p and folds the one under the cursor with o / Enter', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    press('p')
    expect(focusedIndex()).toBe('2')
    press('p')
    press('p')
    press('p')
    expect(focusedIndex()).toBe('0')
    press('o')
    expect(expanded()[0]).toBe(true)
    press('Enter')
    expect(expanded()[0]).toBe(false)
    press('n')
    expect(focusedIndex()).toBe('1')
  })

  it('leaves Enter to the list until a message has the cursor', () => {
    let closed = false
    render(<ThreadDetail thread={thread} onClose={() => { closed = true }} />)
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
    expect(closed).toBe(false)
    expect(expanded()).toEqual([false, true, false, true])
  })

  it('expands all with ; and collapses all with :', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    press(';')
    expect(expanded()).toEqual([true, true, true, true])
    press(':', { shiftKey: true })
    expect(expanded()).toEqual([false, false, false, false])
  })

  it('shows and hides the latest message\'s quoted text with Mod+\'', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    const toggle = screen.getByRole('button', { name: 'Show quoted text' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    press("'", mod)
    expect(screen.getByRole('button', { name: 'Hide quoted text' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/wrote:/)).toBeInTheDocument()
    press("'", mod)
    expect(screen.queryByText(/wrote:/)).toBeNull()
  })

  it('unfolds a folded message to show its quotes', () => {
    const quoted = { ...thread, messages: [{ ...thread.messages[3]!, id: 'q' }, { ...thread.messages[0]!, id: 'last' }] }
    render(<ThreadDetail thread={quoted} onClose={() => {}} />)
    press('p')
    press("'", mod)
    expect(expanded()).toEqual([true, true])
    expect(screen.getByText(/wrote:/)).toBeInTheDocument()
  })

  it('keeps its keys to itself while a dialog is over the inbox', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} keysDisabled />)
    press(';')
    expect(expanded()).toEqual([false, true, false, true])
  })
})
