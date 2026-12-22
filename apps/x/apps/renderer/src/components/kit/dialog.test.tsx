import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Dialog, DialogContent, DialogTitle, type DialogSize } from './dialog'

afterEach(cleanup)

// Every dialog fits the window (2026-12-22, the email "?" sheet ran off-screen
// and could not be scrolled): its height is capped and it scrolls inside, at
// every size, unless a dialog lays out its own scrolling body.
const SIZES: DialogSize[] = ['sm', 'md', 'lg', 'xl', '2xl', '3xl', 'wide', 'screen']

function open(size: DialogSize, className?: string) {
  render(
    <Dialog open>
      <DialogContent size={size} className={className} aria-describedby={undefined}>
        <DialogTitle>Title</DialogTitle>
      </DialogContent>
    </Dialog>,
  )
  return screen.getByRole('dialog')
}

describe('DialogContent', () => {
  for (const size of SIZES) {
    it(`fits the window and scrolls at size ${size}`, () => {
      const dialog = open(size)
      expect(dialog.className).toContain('max-h-[calc(100dvh-2rem)]')
      expect(dialog.className).toMatch(/\boverflow-y-auto\b/)
    })
  }

  it('lets a dialog choose its own cap and scrolling body', () => {
    const dialog = open('lg', 'flex max-h-[90vh] flex-col overflow-hidden')
    expect(dialog.className).toContain('max-h-[90vh]')
    expect(dialog.className).not.toContain('max-h-[calc(100dvh-2rem)]')
    expect(dialog.className).toMatch(/\boverflow-hidden\b/)
    expect(dialog.className).not.toMatch(/\boverflow-y-auto\b/)
  })
})
