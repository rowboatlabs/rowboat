import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { ThreadDetail } from './email-view'
import { OutboxContext, OutboxList, type OutboxActions } from './email-outbox'
import type { OutboxItemInfo } from '@/lib/email-outbox'

// Outbox (2026-12-19): a queued reply shows in its thread as sent, with its
// status and the banner's actions; the composer hands sends to the outbox and
// closes when one is queued.

const invoke = vi.hoisted(() => vi.fn(async (_channel: string, _args?: unknown): Promise<unknown> => ({})))
vi.hoisted(() => {
  ;(window as unknown as { ipc: unknown }).ipc = {
    invoke: (channel: string, args: unknown) => invoke(channel, args),
    on: () => () => {},
    send: () => {},
  }
})

beforeEach(() => { invoke.mockReset(); invoke.mockImplementation(async () => ({})) })
afterEach(cleanup)

const thread: blocks.GmailThread = {
  threadId: 't1',
  threadUrl: 'https://mail.google.com/mail/u/0/#all/t1',
  subject: 'Proposal',
  messages: [{ id: 'm1', from: 'Ana <ana@example.com>', to: 'me@acme.com', date: '2026-12-15T10:00:00Z', body: 'Any thoughts?', messageIdHeader: '<m1@example.com>' }],
}

const queued = (over: Partial<OutboxItemInfo> = {}): OutboxItemInfo => ({
  queueId: 'q1', threadId: 't1', to: 'ana@example.com', subject: 'Re: Proposal', bodyHtml: '<p>Looks good</p>', bodyText: 'Looks good',
  attachmentCount: 0, queuedAt: '2026-12-19T10:30:00Z', attempts: 1, lastError: 'getaddrinfo ENOTFOUND', lastErrorKind: 'offline',
  status: 'queued', nextAttemptAt: '2026-12-19T10:31:00Z', ...over,
})

function actions(items: OutboxItemInfo[], online = false): OutboxActions {
  return { items, online, retry: vi.fn(), edit: vi.fn(), discard: vi.fn() }
}

describe('a queued reply in its thread', () => {
  it('shows under the messages as sent, Queued (offline), with Retry now, Edit draft and Discard', () => {
    const outbox = actions([queued()])
    render(<OutboxContext.Provider value={outbox}><ThreadDetail thread={thread} onClose={() => {}} /></OutboxContext.Provider>)
    const card = document.querySelector('[data-outbox-id="q1"]') as HTMLElement
    expect(card.textContent).toContain('Looks good')
    expect(card.textContent).toContain('Queued (offline)')
    expect(screen.getByRole('status').textContent).toContain('Queued for sending · Waiting for network')
    fireEvent.click(screen.getByRole('button', { name: /Retry now/ }))
    expect(outbox.retry).toHaveBeenCalledWith('q1')
    fireEvent.click(screen.getByRole('button', { name: /Edit draft/ }))
    expect(outbox.edit).toHaveBeenCalledWith('q1')
    fireEvent.click(screen.getByRole('button', { name: /Discard/ }))
    expect(outbox.discard).toHaveBeenCalledWith('q1')
  })

  it('says Sending… with no actions while a try is in flight', () => {
    render(<OutboxContext.Provider value={actions([queued({ status: 'sending' })], true)}><ThreadDetail thread={thread} onClose={() => {}} /></OutboxContext.Provider>)
    expect(document.querySelector('[data-outbox-id="q1"]')?.textContent).toContain('Sending…')
    expect(screen.queryByRole('button', { name: /Retry now/ })).toBeNull()
  })

  it('offers Send anyway when it may already have gone', () => {
    render(<OutboxContext.Provider value={actions([queued({ status: 'failed', lastErrorKind: 'ambiguous' })], true)}><ThreadDetail thread={thread} onClose={() => {}} /></OutboxContext.Provider>)
    expect(screen.getByRole('status').textContent).toMatch(/Check Sent/)
    expect(screen.getByRole('button', { name: /Send anyway/ })).toBeTruthy()
  })

  it('leaves other threads alone', () => {
    render(<OutboxContext.Provider value={actions([queued({ threadId: 't2' })])}><ThreadDetail thread={thread} onClose={() => {}} /></OutboxContext.Provider>)
    expect(document.querySelector('[data-outbox-id]')).toBeNull()
  })
})

describe('the composer sends through the outbox', () => {
  function openReply() {
    render(<ThreadDetail thread={{ ...thread, draft_response: 'Looks good to me.' }} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Reply$/ }))
  }
  async function send() {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Send$/ })) })
  }

  it('queues without trying while offline, and closes with the words safe', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    invoke.mockImplementation(async (channel) => channel === 'gmail:outboxSend' ? { status: 'queued', queueId: 'q9', error: 'Offline' } : {})
    openReply()
    await send()
    const call = invoke.mock.calls.find(([c]) => c === 'gmail:outboxSend')
    expect(call?.[1]).toMatchObject({ offline: true, payload: { threadId: 't1', to: 'Ana <ana@example.com>', inReplyTo: '<m1@example.com>' } })
    expect(invoke.mock.calls.some(([c]) => c === 'gmail:sendReply')).toBe(false)
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Send$/ })).toBeNull())
    onLine.mockRestore()
  })

  it('keeps the composer open on a refusal', async () => {
    invoke.mockImplementation(async (channel) => channel === 'gmail:outboxSend' ? { status: 'failed', error: 'Invalid To header' } : {})
    openReply()
    await send()
    const call = invoke.mock.calls.find(([c]) => c === 'gmail:outboxSend')
    expect(call?.[1]).toMatchObject({ offline: false })
    expect(screen.getByRole('button', { name: /^Send$/ })).toBeTruthy()
  })
})

describe('OutboxList', () => {
  it('lists every queued message, new ones included, with Retry all', () => {
    const onRetryAll = vi.fn()
    render(
      <OutboxContext.Provider value={actions([queued(), queued({ queueId: 'q2', threadId: undefined, subject: 'Hello', attachmentCount: 2 })])}>
        <OutboxList onRetryAll={onRetryAll} />
      </OutboxContext.Provider>,
    )
    expect(screen.getByLabelText('Outbox').textContent).toContain('Outbox · Offline')
    expect(document.querySelector('[data-outbox-id="q2"]')?.textContent).toContain('2 attachments')
    fireEvent.click(screen.getByRole('button', { name: /Retry all/ }))
    expect(onRetryAll).toHaveBeenCalled()
  })

  it('says what the outbox is for when empty', () => {
    render(<OutboxContext.Provider value={actions([], true)}><OutboxList onRetryAll={() => {}} /></OutboxContext.Provider>)
    expect(screen.getByText(/Nothing waiting to send/)).toBeTruthy()
  })
})
