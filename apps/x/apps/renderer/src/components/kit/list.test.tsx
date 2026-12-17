import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { List, ListHeader, ListRow, ListRowActions, ListRowTarget } from './list'

// The kit's list (2026-12-10, "pages look the same"): a row opens from its
// target, a real button, and its other controls do their own thing.
afterEach(cleanup)

function Rows({ onOpen, onRemove }: { onOpen: (name: string) => void; onRemove: (name: string) => void }) {
    return (
        <List aria-label="Notes">
            <ListHeader className="grid grid-cols-2"><span>Note</span><span>Updated</span></ListHeader>
            {['Design review', 'Weekly sync'].map((name) => (
                <ListRow key={name} selected={name === 'Weekly sync'}>
                    <ListRowTarget onClick={() => onOpen(name)}>{name}</ListRowTarget>
                    <span>2 d</span>
                    <ListRowActions reveal>
                        <button type="button" aria-label={`Remove ${name}`} onClick={() => onRemove(name)}>×</button>
                    </ListRowActions>
                </ListRow>
            ))}
        </List>
    )
}

describe('a kit list', () => {
    it('is a list of its rows; the column titles are for the eye alone', () => {
        render(<Rows onOpen={vi.fn()} onRemove={vi.fn()} />)
        const list = screen.getByRole('list', { name: 'Notes' })
        expect(within(list).getAllByRole('listitem')).toHaveLength(2)
        expect(within(list).queryByText('Updated')?.closest('[aria-hidden="true"]')).not.toBeNull()
    })

    it('keeps a sortable header reachable: its titles are buttons', () => {
        const onSort = vi.fn()
        render(
            <List aria-label="Files">
                <ListHeader sortable><button type="button" onClick={onSort}>Name</button></ListHeader>
            </List>,
        )
        const sort = screen.getByRole('button', { name: 'Name' })
        expect(sort.closest('[aria-hidden="true"]')).toBeNull()
        fireEvent.click(sort)
        expect(onSort).toHaveBeenCalledOnce()
    })

    it('opens a row from its target, a button, and leaves its actions to themselves', () => {
        const onOpen = vi.fn()
        const onRemove = vi.fn()
        render(<Rows onOpen={onOpen} onRemove={onRemove} />)
        const target = screen.getByRole('button', { name: 'Design review' })
        expect(target.tagName).toBe('BUTTON')
        fireEvent.click(target)
        expect(onOpen).toHaveBeenCalledWith('Design review')
        fireEvent.click(screen.getByRole('button', { name: 'Remove Design review' }))
        expect(onRemove).toHaveBeenCalledWith('Design review')
        expect(onOpen).toHaveBeenCalledTimes(1)
    })

    it('marks the selected row', () => {
        render(<Rows onOpen={vi.fn()} onRemove={vi.fn()} />)
        expect(screen.getByRole('button', { name: 'Weekly sync' }).closest('li')).toHaveAttribute('data-selected', 'true')
        expect(screen.getByRole('button', { name: 'Design review' }).closest('li')).not.toHaveAttribute('data-selected')
    })
})
