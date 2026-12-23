import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emailCommands } from '@/lib/email-commands'
import { EmailCommandPalette } from './email-command-palette'

afterEach(cleanup)

const commands = emailCommands({
  hasTarget: true, targetImportant: false, targetUnread: false, threadOpen: true, inComposer: false, inDrafts: false, canUndo: false,
}, true)

describe('EmailCommandPalette', () => {
  it('groups the commands and shows their keys', () => {
    render(<EmailCommandPalette commands={commands} onOpenChange={() => {}} onRun={() => {}} />)
    expect(screen.getByText('Triage')).toBeTruthy()
    expect(screen.getByText('Go to')).toBeTruthy()
    const archive = screen.getByText('Archive').closest('[cmdk-item]')!
    expect(archive.textContent).toContain('E')
    const snoozed = screen.getByText('Go to snoozed').closest('[cmdk-item]')!
    expect(snoozed.textContent).toContain('G')
    expect(snoozed.textContent).toContain('S')
  })

  it('fuzzy-filters, including by keyword, and runs on Enter', async () => {
    const onRun = vi.fn()
    render(<EmailCommandPalette commands={commands} onOpenChange={() => {}} onRun={onRun} />)
    const input = screen.getByPlaceholderText('Type a command…')
    fireEvent.change(input, { target: { value: 'star' } })
    await waitFor(() => expect(screen.queryByText('Archive')).toBeNull())
    expect(screen.getByText('Mark important')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'important' }))
  })

  it('renders nothing when closed', () => {
    render(<EmailCommandPalette commands={null} onOpenChange={() => {}} onRun={() => {}} />)
    expect(screen.queryByPlaceholderText('Type a command…')).toBeNull()
  })
})
