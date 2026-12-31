import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SpacesShortcutsSheet } from './spaces-shortcuts-dialog'

afterEach(cleanup)

const dialog = () => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })

// 2026-12-26, plans/keyboard-shortcuts-modal.md.
describe('SpacesShortcutsSheet', () => {
    it('opens on ?, lists the sections, and closes on Escape', async () => {
        render(<SpacesShortcutsSheet active />)
        expect(dialog()).toBeNull()
        act(() => { fireEvent.keyDown(window, { key: '?' }) })
        expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
        for (const name of ['Writing', 'Formatting', 'Messages & threads', 'Search & help']) expect(screen.getByRole('region', { name })).toBeInTheDocument()
        // ⌘K is search in Spaces, not a palette that runs these.
        expect(screen.queryByText(/runs any of these by name/)).toBeNull()
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        expect(dialog()).toBeNull()
    })

    it('ignores ? typed into a text field, and does nothing while Spaces is not the open view', () => {
        const { rerender } = render(<SpacesShortcutsSheet active />)
        const input = document.createElement('input')
        document.body.appendChild(input)
        fireEvent.keyDown(input, { key: '?' })
        expect(dialog()).toBeNull()
        input.remove()
        rerender(<SpacesShortcutsSheet active={false} />)
        fireEvent.keyDown(window, { key: '?' })
        expect(dialog()).toBeNull()
    })

    it('hands the focus back to what had it when the sheet opened', async () => {
        render(<SpacesShortcutsSheet active />)
        const row = document.createElement('div')
        row.tabIndex = 0
        document.body.appendChild(row)
        row.focus()
        act(() => { fireEvent.keyDown(row, { key: '?' }) })
        const sheet = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })
        expect(sheet).toHaveAttribute('aria-modal', 'true')
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await new Promise((r) => setTimeout(r, 0))
        expect(document.activeElement).toBe(row)
        row.remove()
    })
})
