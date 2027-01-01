import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { ThemeProvider } from '@/contexts/theme-context'
import { usePendingActions } from '@/hooks/use-pending-actions'
import { EmailView } from './email-view'
import { UNDO_WINDOW_MS } from '@/lib/email-undo'

// The whole Superhuman loop on the real EmailView over a fake mailbox
// (2026-12-20, Day 3 18:00 IST cycle: end-to-end integration and state-clash
// pass). Each feature has its own unit tests; this one runs them together, so
// a change in one (a key, a held action, the warm set) that breaks another
// shows up here. The IPC below plays core: it records what the view sends.

// Modules read window.ipc at import; the real fake goes in per test.
vi.hoisted(() => {
  ;(window as unknown as { ipc: unknown }).ipc = { invoke: async () => ({}), on: () => () => {}, send: () => {} }
  // jsdom has none of these; the view and the theme read them.
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  ;(globalThis as { IntersectionObserver?: unknown }).IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollIntoView ??= function () {}
  Element.prototype.scrollTo ??= function () {}
})

type Call = { channel: string; args: Record<string, unknown> }

const NOW = Date.now()
const iso = (agoMin: number) => new Date(NOW - agoMin * 60_000).toISOString()

function thread(id: string, i: number, extra: Partial<blocks.GmailThread> = {}): blocks.GmailThread {
  return {
    threadId: id,
    threadUrl: `https://mail.google.com/mail/u/0/#all/${id}`,
    subject: `Subject ${id}`,
    date: iso(i),
    unread: false,
    messages: [{ id: `${id}-m1`, from: `Ann ${id} <ann-${id}@example.com>`, to: 'me@acme.com', date: iso(i), body: `Body of ${id}` }],
    ...extra,
  } as blocks.GmailThread
}

let mailbox: blocks.GmailThread[]
let calls: Call[]
let reminders: string[]
let muted: string[]
// Main → renderer messages (email:flushPending on quit), by channel.
let listeners: Map<string, Set<(payload: unknown) => void>>
// Set to hold muteThread's answer, as a slow provider would.
let muteGate: Promise<void> | null

function fakeIpc() {
  return {
    invoke: async (channel: string, args: Record<string, unknown> = {}) => {
      calls.push({ channel, args })
      const id = args.threadId as string | undefined
      switch (channel) {
        case 'gmail:getConnectionStatus':
          return { connected: true, hasRequiredScope: true, missingScopes: [], email: 'me@acme.com' }
        case 'gmail:getAccountEmail':
          return { email: 'me@acme.com' }
        case 'gmail:getAccountName':
          return { name: 'Me' }
        case 'gmail:getImportant':
          return { threads: mailbox.filter((t) => !muted.includes(t.threadId)), nextCursor: null, vipUnreadIds: [], splitUnreadIds: {} }
        case 'gmail:getEverythingElse':
          return { threads: [], nextCursor: null, categoryCounts: {} }
        case 'gmail:getMutedIds':
          return { threadIds: muted }
        case 'gmail:getMuted':
          return { threads: mailbox.filter((t) => muted.includes(t.threadId)).map((t) => ({ ...t, muted: true })) }
        case 'gmail:getReminders':
          return { threads: mailbox.filter((t) => reminders.includes(t.threadId)).map((t) => ({ ...t, reminderAt: new Date(NOW + 86_400_000).toISOString() })) }
        case 'gmail:muteThread':
          if (muteGate) await muteGate
          // Core's muteThread drops the thread's reminder too (mute.ts).
          muted.push(id!)
          reminders = reminders.filter((r) => r !== id)
          return { ok: true }
        case 'gmail:archiveThread':
        case 'gmail:trashThread':
        case 'gmail:snoozeThread':
          mailbox = mailbox.filter((t) => t.threadId !== id)
          return { ok: true }
        case 'gmail:getSplits':
          return { splits: [] }
        case 'gmail:getVips':
          return { entries: [] }
        case 'gmail:getSnoozed':
        case 'gmail:getDrafts':
        case 'gmail:getScheduled':
        case 'gmail:getOutbox':
          return { threads: [], drafts: [], items: [], entries: [] }
        case 'gmail:getEmailLabels':
          return { labels: [] }
        case 'gmail:search':
          return { threads: [] }
        default:
          return { ok: true }
      }
    },
    on: (channel: string, handler: (payload: unknown) => void) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set())
      listeners.get(channel)!.add(handler)
      return () => { listeners.get(channel)?.delete(handler) }
    },
    send: () => {},
  }
}

const emit = (channel: string, payload: unknown) => {
  act(() => { for (const handler of listeners.get(channel) ?? []) handler(payload) })
}
const heldCounts = () => calls.filter((c) => c.channel === 'email:heldCount').map((c) => c.args.count)
const channels = () => calls.map((c) => c.channel)

const key = (k: string, init: KeyboardEventInit = {}) => {
  act(() => { fireEvent.keyDown(document.body, { key: k, ...init }) })
}
const sent = (channel: string) => calls.filter((c) => c.channel === channel).map((c) => c.args.threadId)
const rowIds = () => [...document.querySelectorAll('[data-thread-id]')].map((el) => el.getAttribute('data-thread-id'))
const focusedRow = () => document.querySelector('.gmail-row-focused')?.closest('[data-thread-id]')?.getAttribute('data-thread-id') ?? null
// Threads whose detail is mounted (open, kept, or warmed by prefetch).
const mountedIds = () => [...document.querySelectorAll('.gmail-detail .gmail-thread-subject-inline')]
  .map((el) => el.textContent?.replace('Subject ', ''))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  mailbox = ['t1', 't2', 't3', 't4', 't5', 't6'].map((id, i) => thread(id, i + 1))
  calls = []
  reminders = ['t5']
  muted = []
  listeners = new Map()
  muteGate = null
  ;(window as unknown as { ipc: unknown }).ipc = fakeIpc()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

async function mount() {
  render(<ThemeProvider><EmailView /></ThemeProvider>)
  await waitFor(() => expect(rowIds()).toContain('t1'))
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

describe('EmailView end to end', () => {
  it('j/k moves the cursor, Enter opens, e archives with auto-advance, z brings it back without a provider call', async () => {
    await mount()
    key('j')
    key('j')
    expect(focusedRow()).toBe('t2')
    key('k')
    expect(focusedRow()).toBe('t1')
    key('j')
    key('Enter')
    await waitFor(() => expect(screen.getAllByText('Subject t2').length).toBeGreaterThan(1))
    key('e')
    await advance(300)
    // The archived row is hidden, the next one opened in its place.
    expect(rowIds()).not.toContain('t2')
    await waitFor(() => expect(screen.getAllByText('Subject t3').length).toBeGreaterThan(1))
    key('z')
    await advance(50)
    expect(rowIds()).toContain('t2')
    await advance(UNDO_WINDOW_MS + 100)
    expect(sent('gmail:archiveThread')).toEqual([])
  })

  it('a held archive commits once after the window', async () => {
    await mount()
    key('j')
    key('e')
    await advance(UNDO_WINDOW_MS + 500)
    expect(sent('gmail:archiveThread')).toEqual(['t1'])
  })

  it('x picks rows, e archives them as one batch, one z undoes all of it and they come back picked', async () => {
    await mount()
    key('j')
    key('x')
    key('j')
    key('x')
    key('e')
    await advance(300)
    expect(rowIds()).not.toContain('t1')
    expect(rowIds()).not.toContain('t2')
    key('z')
    await advance(50)
    expect(rowIds()).toEqual(expect.arrayContaining(['t1', 't2']))
    await advance(UNDO_WINDOW_MS + 100)
    expect(sent('gmail:archiveThread')).toEqual([])
    // Picked again, so a slip of `e` can become `#` at once.
    key('#')
    await advance(UNDO_WINDOW_MS + 500)
    expect(sent('gmail:trashThread').sort()).toEqual(['t1', 't2'])
  })

  it('warms the row a batch lands on, so the cursor lands on a painted thread', async () => {
    await mount()
    key('j')
    key('x')
    key('J')
    // t1 and t2 picked, cursor on t2 (index 1). After `e` the cursor keeps its
    // index in t3…t6, so it lands on t4 — two rows past anything j/k warms.
    await advance(400)
    expect(mountedIds()).toContain('t4')
    key('e')
    await advance(300)
    expect(focusedRow()).toBe('t4')
    expect(mountedIds()).toContain('t4')
  })

  it('Shift+M on a thread with a follow-up reminder mutes it and its reminder leaves the Reminders list', async () => {
    await mount()
    for (let i = 0; i < 5; i++) key('j')
    key('M')
    await advance(300)
    expect(rowIds()).not.toContain('t5')
    // Undo inside the window: nothing reached core.
    key('z')
    await advance(50)
    expect(rowIds()).toContain('t5')
    expect(sent('gmail:muteThread')).toEqual([])
    key('M')
    await advance(UNDO_WINDOW_MS + 500)
    expect(sent('gmail:muteThread')).toEqual(['t5'])
    expect(sent('gmail:archiveThread')).toEqual(['t5'])
    // The view reloads Reminders after a mute, so the wake timer forgets it.
    const reminderLoads = calls.filter((c) => c.channel === 'gmail:getReminders')
    expect(reminderLoads.length).toBeGreaterThan(1)
    expect(reminders).toEqual([])
  })
  it('the tour: Tab cycles views, n/p walk messages, Shift+A previews, Shift+I opens the drawer, Mod+Shift+R the reminder picker', async () => {
    mailbox[0] = thread('t1', 1, {
      unread: true,
      messages: [
        { id: 't1-m1', from: 'Ann <ann@example.com>', to: 'me@acme.com', date: iso(30), body: 'First' },
        { id: 't1-m2', from: 'Me <me@acme.com>', to: 'ann@example.com', date: iso(20), body: 'Second' },
        {
          id: 't1-m3', from: 'Ann <ann@example.com>', to: 'me@acme.com', date: iso(10), body: 'Third',
          attachments: [{ filename: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 1200, savedPath: '/tmp/plan.pdf' }],
        },
      ] as blocks.GmailThread['messages'],
    })
    await mount()
    key('j')
    key('Enter')
    await waitFor(() => expect(document.querySelector('.gmail-detail:not(.gmail-detail-hidden)')).toBeTruthy())
    const focusedMessage = () => [...document.querySelectorAll('.gmail-detail:not(.gmail-detail-hidden) .gmail-message')]
      .findIndex((el) => el.classList.contains('gmail-message-focused'))
    // p to the top (it stops at the first message), then n walks down.
    key('p')
    key('p')
    key('p')
    expect(focusedMessage()).toBe(0)
    key('n')
    expect(focusedMessage()).toBe(1)
    key('n')
    expect(focusedMessage()).toBe(2)
    key('p')
    expect(focusedMessage()).toBe(1)
    // Shift+A: the attachment preview opens on the thread's file; Esc closes it.
    key('A', { shiftKey: true })
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('plan.pdf'))
    key('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // Shift+I: who's on the thread.
    key('I', { shiftKey: true })
    await waitFor(() => expect(document.querySelector('.gmail-contact-drawer')).toBeTruthy())
    key('I', { shiftKey: true })
    await waitFor(() => expect(document.querySelector('.gmail-contact-drawer')).toBeNull())
    // Mod+Shift+R: the reminder picker for the open thread.
    key('R', { shiftKey: true, ctrlKey: true, metaKey: true })
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    key('Escape')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // From the list, 1 picks the first tab (VIP: no VIPs, so empty) and Tab
    // walks on from it (Important, where the mail is). Shift+Tab goes back.
    key('1')
    await advance(50)
    expect(rowIds()).toEqual([])
    key('Tab')
    await advance(50)
    expect(rowIds()).toContain('t1')
    key('Tab', { shiftKey: true })
    await advance(50)
    expect(rowIds()).toEqual([])
  })
})

// Flush on quit (2026-12-21): a quit or reload inside the undo window used to
// drop the held action, since neither unmounts the view.
describe('EmailView held actions on quit and reload', () => {
  it('tells main while it holds something, so a quit knows to wait', async () => {
    await mount()
    key('j')
    key('e')
    await advance(300)
    expect(heldCounts()).toEqual([1])
    await advance(UNDO_WINDOW_MS + 500)
    expect(sent('gmail:archiveThread')).toEqual(['t1'])
    // Still 1 while the archive is being sent, then 0 once it is done.
    expect(heldCounts()).toEqual([1, 0])
  })

  it('on quit, sends held actions at once and answers main only after they finish', async () => {
    await mount()
    key('j')
    key('e')
    await advance(300)
    key('#')
    await advance(300)
    expect(sent('gmail:archiveThread')).toEqual([])
    emit('email:flushPending', { requestId: 'q1' })
    await advance(50)
    expect(sent('gmail:archiveThread')).toEqual(['t1'])
    expect(sent('gmail:trashThread')).toEqual(['t2'])
    const answer = calls.findIndex((c) => c.channel === 'email:pendingFlushed')
    expect(calls[answer].args).toEqual({ requestId: 'q1' })
    expect(answer).toBeGreaterThan(channels().indexOf('gmail:archiveThread'))
    expect(answer).toBeGreaterThan(channels().indexOf('gmail:trashThread'))
    // Nothing is sent twice when the window would have expired.
    await advance(UNDO_WINDOW_MS + 500)
    expect(sent('gmail:archiveThread')).toEqual(['t1'])
  })

  it('answers once for both views when a Home dismissal is still being written after switching to Email', async () => {
    let finish!: () => void
    const write = new Promise<void>((resolve) => { finish = resolve })
    const home = renderHook(() => usePendingActions(() => write))
    home.result.current.add({ threadId: 'todo' })
    home.unmount()
    await mount()
    key('j')
    key('e')
    await advance(300)
    expect(heldCounts()).toEqual([1, 2])
    emit('email:flushPending', { requestId: 'both' })
    await advance(50)
    expect(sent('gmail:archiveThread')).toEqual(['t1'])
    expect(heldCounts().at(-1)).toBe(1)
    expect(channels()).not.toContain('email:pendingFlushed')
    finish()
    await advance(50)
    expect(heldCounts().at(-1)).toBe(0)
    expect(calls.filter((c) => c.channel === 'email:pendingFlushed').map((c) => c.args)).toEqual([{ requestId: 'both' }])
  })

  it('on quit, waits for a mute’s archive too, not just its first call', async () => {
    let openGate!: () => void
    muteGate = new Promise((resolve) => { openGate = resolve })
    await mount()
    for (let i = 0; i < 5; i++) key('j')
    key('M')
    await advance(300)
    emit('email:flushPending', { requestId: 'q2' })
    await advance(50)
    expect(sent('gmail:muteThread')).toEqual(['t5'])
    expect(channels()).not.toContain('email:pendingFlushed')
    openGate()
    await advance(50)
    expect(sent('gmail:archiveThread')).toEqual(['t5'])
    expect(channels().indexOf('email:pendingFlushed')).toBeGreaterThan(channels().indexOf('gmail:archiveThread'))
  })

  it('on reload or window close (pagehide), sends held actions at once, a mute’s archive alongside it', async () => {
    muteGate = new Promise(() => {}) // the page will never see mute's answer
    await mount()
    key('j')
    key('e')
    await advance(300)
    for (let i = 0; i < 3; i++) key('j')
    key('M')
    await advance(300)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(sent('gmail:archiveThread').sort()).toEqual(['t1', 't5'])
    expect(sent('gmail:muteThread')).toEqual(['t5'])
    // Main tracks those calls itself; this page holds nothing any more.
    expect(heldCounts().at(-1)).toBe(0)
  })

  it('does nothing on pagehide when nothing is held', async () => {
    await mount()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(channels()).not.toContain('gmail:archiveThread')
    expect(channels()).not.toContain('email:heldCount')
  })
})
