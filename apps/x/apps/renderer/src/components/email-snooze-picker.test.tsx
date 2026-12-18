import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SnoozePicker } from './email-snooze-picker'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

// Wednesday 2026-12-16, 9:20 local: all four quick picks are offered.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 16, 9, 20))
})

function renderPicker(props: Partial<Parameters<typeof SnoozePicker>[0]> = {}) {
  const onPick = vi.fn<(until: Date) => void>()
  const onUnsnooze = vi.fn()
  render(<SnoozePicker open onOpenChange={() => {}} onPick={onPick} {...props} />)
  return { onPick, onUnsnooze }
}

describe('SnoozePicker', () => {
  it('lists the quick picks', () => {
    renderPicker()
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options[0]).toMatch(/^Later today/)
    expect(options[1]).toMatch(/^Tomorrow/)
    expect(options[2]).toMatch(/^This weekend/)
    expect(options[3]).toMatch(/^Next week/)
  })

  it('picks with a number key', () => {
    const { onPick } = renderPicker()
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '2' })
    expect(onPick).toHaveBeenCalledWith(new Date(2026, 11, 17, 8))
  })

  it('moves with the arrows and picks with Enter', () => {
    const { onPick } = renderPicker()
    const list = screen.getByRole('listbox')
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    fireEvent.keyDown(list, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith(new Date(2026, 11, 19, 8))
  })

  it('snoozes to a custom time', () => {
    const { onPick } = renderPicker()
    const field = screen.getByLabelText('Custom snooze time')
    fireEvent.change(field, { target: { value: '2026-12-24T17:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    expect(onPick).toHaveBeenCalledWith(new Date(2026, 11, 24, 17, 30))
  })

  it('offers to wake a snoozed thread now', () => {
    const onUnsnooze = vi.fn()
    renderPicker({ snoozedUntil: new Date(2026, 11, 17, 8).toISOString(), onUnsnooze })
    expect(screen.getByRole('heading').textContent).toMatch(/^Snoozed until Tomorrow/)
    fireEvent.keyDown(screen.getByRole('listbox'), { key: '5' })
    expect(onUnsnooze).toHaveBeenCalled()
  })
})
