import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { ThreadDetail } from './email-view'
import { isMac } from '@/lib/shortcuts'

// The reader's attachments (2026-12-19): cards under a message, Shift+A opens
// the preview on the thread's files, ←/→ step, and the reader's own keys rest
// while it is open; Mod+Shift+S saves them all to one folder.

const invoke = vi.hoisted(() => vi.fn(async (channel: string) => {
  if (channel === 'gmail:downloadAttachment') return { ok: true }
  if (channel === 'shell:previewFile') return { url: 'app://file-preview/x', path: '/w/x', name: 'x.bin', size: 1, mtimeMs: 1 }
  if (channel === 'workspace:exportCopies') return { saved: 2, dest: '/d', errors: [] }
  return {}
}))
vi.hoisted(() => {
  ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {}, send: () => {} }
})
vi.mock('@/components/local-file-preview', () => ({
  LocalFilePreviewBody: ({ path }: { path: string }) => <div data-testid="preview-body">{path}</div>,
}))

const file = (name: string, messageId: string) => ({ filename: name, savedPath: `gmail_sync/attachments/${messageId}_${name}`, sizeBytes: 2048, messageId })
const thread: blocks.GmailThread = {
  threadId: 't1',
  threadUrl: 'https://mail.google.com/mail/u/0/#inbox/t1',
  subject: 'Contract',
  messages: [
    { id: 'm1', from: 'Ana <ana@example.com>', date: '2026-12-15T10:00:00Z', body: 'Draft attached', attachments: [file('draft.pdf', 'm1')] },
    { id: 'm2', from: 'Ben <ben@example.com>', date: '2026-12-16T10:00:00Z', body: 'Final + numbers', attachments: [file('final.pdf', 'm2'), file('numbers.xlsx', 'm2')] },
  ],
}

const press = (key: string, init: KeyboardEventInit = {}) => act(() => { fireEvent.keyDown(document.body, { key, ...init }) })
const mod = isMac ? { metaKey: true } : { ctrlKey: true }
const previewName = () => screen.queryByRole('dialog')?.querySelector('h2')?.textContent ?? null

describe('ThreadDetail attachments', () => {
  afterEach(() => { cleanup(); invoke.mockClear() })

  it('shows a card per file on the open message, with its type and size', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    expect(screen.getByRole('button', { name: 'Preview final.pdf' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Preview numbers.xlsx' }).textContent).toContain('XLSX · 2 KB')
    // The folded first message shows a clip in its one-line header instead.
    expect(screen.queryByRole('button', { name: 'Preview draft.pdf' })).toBeNull()
  })

  it('opens the preview with Shift+A on the latest message’s files, and steps with ←/→', async () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    press('A', { shiftKey: true })
    expect(previewName()).toBe('final.pdf')
    expect(await screen.findByTestId('preview-body')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('2 of 3')
    act(() => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' }) })
    expect(previewName()).toBe('numbers.xlsx')
    act(() => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' }) })
    expect(previewName()).toBe('numbers.xlsx')
    act(() => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' }) })
    act(() => { fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowLeft' }) })
    expect(previewName()).toBe('draft.pdf')
  })

  it('pauses the reader’s keys while previewing', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    press('A', { shiftKey: true })
    press('p')
    expect(document.querySelector('.gmail-message-focused')).toBeNull()
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Close preview' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    press('p')
    expect(document.querySelector('.gmail-message-focused')?.getAttribute('data-message-index')).toBe('0')
  })

  it('previews the card that was clicked', () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    act(() => { fireEvent.click(screen.getByRole('button', { name: 'Preview numbers.xlsx' })) })
    expect(previewName()).toBe('numbers.xlsx')
  })

  it('saves every file to one folder with Mod+Shift+S', async () => {
    render(<ThreadDetail thread={thread} onClose={() => {}} />)
    press('S', { shiftKey: true, ...mod })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('workspace:exportCopies', expect.anything()))
    const call = invoke.mock.calls.find(([channel]) => channel === 'workspace:exportCopies') as unknown as [string, { files: { name: string }[] }]
    expect(call[1].files.map((f) => f.name)).toEqual(['draft.pdf', 'final.pdf', 'numbers.xlsx'])
  })

  it('does nothing on a thread with no files', () => {
    render(<ThreadDetail thread={{ ...thread, messages: [{ id: 'm', from: 'a@b.c', body: 'hi' }] }} onClose={() => {}} />)
    press('A', { shiftKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
