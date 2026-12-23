import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyCaptureDialog } from './daily-capture'

// ⌘⇧D's box (2026-12-23, sprint B5).
afterEach(cleanup)

const field = () => screen.getByRole('textbox', { name: 'Capture to today’s note' }) as HTMLTextAreaElement

function setup(captured = true) {
  const onOpenChange = vi.fn()
  const onCapture = vi.fn<(text: string) => Promise<boolean>>(async () => captured)
  const onOpenNote = vi.fn()
  render(<DailyCaptureDialog open onOpenChange={onOpenChange} onCapture={onCapture} onOpenNote={onOpenNote} />)
  return { onOpenChange, onCapture, onOpenNote }
}

describe('DailyCaptureDialog', () => {
  it('Enter adds what was typed and closes', async () => {
    const { onOpenChange, onCapture } = setup()
    expect(document.activeElement).toBe(field())
    fireEvent.change(field(), { target: { value: 'call Sam about the launch' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(onCapture).toHaveBeenCalledWith('call Sam about the launch'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('Shift+Enter is a new line, for a clip of several', () => {
    const { onCapture } = setup()
    fireEvent.change(field(), { target: { value: 'first line' } })
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })
    expect(onCapture).not.toHaveBeenCalled()
  })

  it('adds nothing for blank text', () => {
    const { onCapture, onOpenChange } = setup()
    fireEvent.change(field(), { target: { value: '   ' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onCapture).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('opens today’s note from its footer', () => {
    const { onOpenNote, onOpenChange } = setup()
    fireEvent.click(screen.getByRole('button', { name: /Open today’s note/ }))
    expect(onOpenNote).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('keeps the text in the box when the capture fails', async () => {
    const onCapture = vi.fn(async () => false)
    const { rerender } = render(<DailyCaptureDialog open onOpenChange={() => {}} onCapture={onCapture} onOpenNote={() => {}} />)
    fireEvent.change(field(), { target: { value: 'do not lose me' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    await waitFor(() => expect(onCapture).toHaveBeenCalled())
    rerender(<DailyCaptureDialog open onOpenChange={() => {}} onCapture={onCapture} onOpenNote={() => {}} />)
    await waitFor(() => expect(field().value).toBe('do not lose me'))
  })
})
