import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmailBatchBar, type EmailBatchBarProps } from './email-batch-bar'

afterEach(cleanup)

const props = (over: Partial<EmailBatchBarProps> = {}): EmailBatchBarProps => ({
  count: 3, anyUnread: true, anyNotImportant: true,
  onArchive: vi.fn(), onSnooze: vi.fn(), onTrash: vi.fn(), onToggleRead: vi.fn(),
  onToggleImportant: vi.fn(), onToggleVip: vi.fn(), onClear: vi.fn(),
  ...over,
})

describe('EmailBatchBar', () => {
  it('counts the pick and shows each action with its key', () => {
    render(<EmailBatchBar {...props()} />)
    expect(screen.getByText('3 selected')).toBeTruthy()
    const archive = screen.getByRole('button', { name: /Archive/ })
    expect(archive.textContent).toContain('E')
    expect(screen.getByRole('button', { name: /Read/ }).textContent).toContain('U')
  })

  it('labels the toggles by what they will do to the pick', () => {
    render(<EmailBatchBar {...props({ anyUnread: false, anyNotImportant: false })} />)
    expect(screen.getByRole('button', { name: /Unread/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Not important/ })).toBeTruthy()
  })

  it('runs the actions and clears', () => {
    const p = props()
    render(<EmailBatchBar {...p} />)
    fireEvent.click(screen.getByRole('button', { name: /Archive/ }))
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(p.onArchive).toHaveBeenCalledTimes(1)
    expect(p.onTrash).toHaveBeenCalledTimes(1)
    expect(p.onClear).toHaveBeenCalledTimes(1)
  })
})
