import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { EmptyState, ErrorState, LoadingState } from './page'

// The kit's three states (2026-12-10, "pages look the same"): each page and
// pane says loading, failed and nothing-here the same way.
afterEach(cleanup)

describe('the kit states', () => {
    it('says it is loading, once, as a status', () => {
        render(<LoadingState />)
        expect(screen.getByRole('status')).toHaveTextContent('Loading…')
        render(<LoadingState label="Loading spaces…" />)
        expect(screen.getAllByRole('status')[1]).toHaveTextContent('Loading spaces…')
    })

    it('says what failed and why, as an alert, and tries again', () => {
        const onRetry = vi.fn()
        const onBack = vi.fn()
        render(<ErrorState title="Could not load the graph" onRetry={onRetry} action={<button type="button" onClick={onBack}>All tasks</button>}>Network down</ErrorState>)
        const alert = screen.getByRole('alert')
        expect(alert).toHaveTextContent('Could not load the graph')
        expect(alert).toHaveTextContent('Network down')
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        expect(onRetry).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByRole('button', { name: 'All tasks' }))
        expect(onBack).toHaveBeenCalledTimes(1)
    })

    it('says a failure once when its detail only repeats its title', () => {
        render(<ErrorState title="Could not load live notes">Could not load live notes.</ErrorState>)
        expect(screen.getByRole('alert').textContent).toBe('Could not load live notes')
    })

    it('offers no Try again when there is nothing to retry', () => {
        render(<ErrorState title="Could not update suggested topics" />)
        expect(screen.queryByRole('button')).toBeNull()
    })

    it('sits at the page edge, or in the middle of a pane', () => {
        const { container } = render(<><EmptyState title="Nothing here" /><EmptyState align="center" title="Nothing in the column" /></>)
        const [page, pane] = container.querySelectorAll('[data-slot="empty-state"]')
        expect(page!.className).toContain('items-start')
        expect(page!.className).not.toMatch(/\bpx-/)
        expect(pane!.className).toContain('items-center')
    })
})
