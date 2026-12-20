import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { blocks } from '@x/shared'
import { TooltipProvider } from '@/components/kit/tooltip'
import { ContactDrawer, type ContactDrawerProps } from './email-contact-drawer'

afterEach(cleanup)

const thread = (id: string, subject: string, unread = false) => ({
  threadId: id, threadUrl: `https://mail.google.com/${id}`, subject, unread, date: '2026-12-18T10:00:00Z', messages: [],
}) as unknown as blocks.GmailThread

const props = (over: Partial<ContactDrawerProps> = {}): ContactDrawerProps => ({
  contact: { email: 'ada@acme.io', name: 'Ada Lovelace', domain: 'acme.io', sharedDomain: false },
  others: [{ email: 'grace@navy.mil', name: 'Grace Hopper', domain: 'navy.mil', sharedDomain: false }],
  vipEntry: null,
  history: [thread('t1', 'Intro', true), thread('t2', 'Pricing')],
  searching: false,
  files: [{ attachment: { filename: 'deck.pdf', savedPath: '/a/deck.pdf', sizeBytes: 2048 }, threadId: 't1', date: '2026-12-18T10:00:00Z', fromContact: true }],
  currentThreadId: 't1',
  avatarColor: 'var(--identity-1)',
  onSelectContact: vi.fn(), onClose: vi.fn(), onCopy: vi.fn(), onToggleVip: vi.fn(), onMove: vi.fn(),
  onCompose: vi.fn(), onOpenThread: vi.fn(), onSearchAll: vi.fn(), onOpenFile: vi.fn(),
  ...over,
})

const renderDrawer = (p: ContactDrawerProps) => render(<TooltipProvider><ContactDrawer {...p} /></TooltipProvider>)

describe('ContactDrawer', () => {
  it('shows who the person is, their conversations and files', () => {
    renderDrawer(props())
    expect(screen.getByRole('complementary', { name: 'About Ada Lovelace' })).toBeTruthy()
    expect(screen.getByText('AL')).toBeTruthy()
    expect(screen.getByText('ada@acme.io')).toBeTruthy()
    expect(screen.getByText('acme.io')).toBeTruthy()
    expect(screen.getByText('Conversations · 2')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Intro/ }).getAttribute('aria-current')).toBe('true')
    expect(screen.getByLabelText('Unread')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open deck.pdf' }).textContent).toContain('from them')
  })

  it('runs its actions on the person', () => {
    const p = props()
    renderDrawer(p)
    fireEvent.click(screen.getByRole('button', { name: /Email/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy email address' }))
    fireEvent.click(screen.getByRole('button', { name: 'Make VIP' }))
    fireEvent.click(screen.getByRole('button', { name: 'Move to a split' }))
    fireEvent.click(screen.getByRole('button', { name: /Pricing/ }))
    fireEvent.click(screen.getByRole('button', { name: /All mail with Ada/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Open deck.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Grace Hopper' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close contact details' }))
    expect(p.onCompose).toHaveBeenCalled()
    expect(p.onCopy).toHaveBeenCalled()
    expect(p.onToggleVip).toHaveBeenCalledWith('sender')
    expect(p.onMove).toHaveBeenCalled()
    expect(p.onOpenThread).toHaveBeenCalledWith(p.history[1])
    expect(p.onSearchAll).toHaveBeenCalled()
    expect(p.onOpenFile).toHaveBeenCalledWith(p.files[0])
    expect(p.onSelectContact).toHaveBeenCalledWith('grace@navy.mil')
    expect(p.onClose).toHaveBeenCalled()
  })

  it('says a VIP by domain, and removes the domain', () => {
    const p = props({ vipEntry: '@acme.io' })
    renderDrawer(p)
    expect(screen.getByText('VIP via @acme.io')).toBeTruthy()
    const vip = screen.getByRole('button', { name: 'Remove @acme.io from VIPs' })
    expect(vip.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(vip)
    expect(p.onToggleVip).toHaveBeenCalledWith('domain')
  })

  it('says when nothing else was found, and calls a shared domain personal', () => {
    renderDrawer(props({
      contact: { email: 'bo@gmail.com', name: 'Bo', domain: 'gmail.com', sharedDomain: true },
      history: [], files: [], others: [],
    }))
    expect(screen.getByText('Personal address')).toBeTruthy()
    expect(screen.getByText('No conversations found.')).toBeTruthy()
    expect(screen.queryByText('Shared files')).toBeNull()
    expect(screen.queryByText('Also on this thread')).toBeNull()
  })
})
