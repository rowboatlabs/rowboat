import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmailShortcutsDialog } from './email-shortcuts-dialog'

afterEach(cleanup)

const filter = () => screen.getByLabelText('Filter shortcuts') as HTMLInputElement

describe('EmailShortcutsDialog', () => {
  it('shows every category and focuses the filter', () => {
    render(<EmailShortcutsDialog open onOpenChange={() => {}} />)
    for (const name of ['Triage', 'Navigation', 'Reading', 'Reply & compose', 'Command & search']) {
      expect(screen.getByRole('region', { name })).toBeTruthy()
    }
    expect(document.activeElement).toBe(filter())
  })

  it('filters as you type, and says when nothing matches', () => {
    render(<EmailShortcutsDialog open onOpenChange={() => {}} />)
    fireEvent.change(filter(), { target: { value: 'h' } })
    expect(screen.getByText('Snooze')).toBeTruthy()
    expect(screen.queryByText('Archive')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Navigation' })).toBeNull()
    fireEvent.change(filter(), { target: { value: 'zzzz' } })
    expect(screen.getByText(/No shortcut matches/)).toBeTruthy()
  })

  it('Esc clears the filter first, then closes', () => {
    const onOpenChange = vi.fn()
    render(<EmailShortcutsDialog open onOpenChange={onOpenChange} />)
    fireEvent.change(filter(), { target: { value: 'reply' } })
    fireEvent.keyDown(filter(), { key: 'Escape' })
    expect(filter().value).toBe('')
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(screen.getByText('Archive')).toBeTruthy()
    fireEvent.keyDown(filter(), { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  // 2026-12-22: the sheet ran off the window with no way to scroll. It is
  // capped at the window, and its list (not the page) scrolls under a pinned
  // title and filter.
  it('fits the window and scrolls its list', () => {
    render(<EmailShortcutsDialog open onOpenChange={() => {}} />)
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('max-h-[calc(100dvh-2rem)]')
    expect(dialog.className).toMatch(/\bflex-col\b/)
    expect(dialog.className).toMatch(/\boverflow-hidden\b/)
    const body = screen.getByTestId('shortcut-sheet-body')
    expect(body.className).toMatch(/\boverflow-y-auto\b/)
    expect(body.className).toMatch(/\bmin-h-0\b/)
    expect(body.className).toMatch(/\bflex-1\b/)
    expect(body.contains(filter())).toBe(false)
    expect(body.contains(screen.getByText('Archive'))).toBe(true)
  })
})
