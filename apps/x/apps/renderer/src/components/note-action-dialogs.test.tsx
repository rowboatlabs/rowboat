import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MoveNoteDialog, RenameNoteDialog } from './note-action-dialogs'

// The open note's Move and Rename (2026-12-23, sprint B6).
afterEach(cleanup)

const FOLDERS = ['knowledge/Notes', 'knowledge/Notes/Daily', 'knowledge/People', 'knowledge/Projects']

describe('MoveNoteDialog', () => {
    it('lists the other folders, filters as you type, and moves on Enter', async () => {
        const onMove = vi.fn()
        render(<MoveNoteDialog path="knowledge/Notes/Plan.md" folders={FOLDERS} onMove={onMove} onOpenChange={() => {}} />)
        const options = () => screen.getAllByRole('option').map((o) => o.textContent)
        expect(options()).toEqual(['Brain (top level)', 'Notes / Daily', 'People', 'Projects'])
        const input = screen.getByRole('combobox')
        fireEvent.change(input, { target: { value: 'proj' } })
        await waitFor(() => expect(options()).toEqual(['Projects']))
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(onMove).toHaveBeenCalledWith('knowledge/Notes/Plan.md', 'knowledge/Projects')
    })

    it('moves with the arrow keys and a click too', () => {
        const onMove = vi.fn()
        render(<MoveNoteDialog path="knowledge/Notes/Plan.md" folders={FOLDERS} onMove={onMove} onOpenChange={() => {}} />)
        const input = screen.getByRole('combobox')
        fireEvent.keyDown(input, { key: 'ArrowDown' })
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(onMove).toHaveBeenLastCalledWith('knowledge/Notes/Plan.md', 'knowledge/Notes/Daily')
        fireEvent.click(screen.getByText('People'))
        expect(onMove).toHaveBeenLastCalledWith('knowledge/Notes/Plan.md', 'knowledge/People')
    })

    it('says so when no folder matches, and is closed without a note', () => {
        const { rerender } = render(<MoveNoteDialog path="knowledge/Notes/Plan.md" folders={FOLDERS} onMove={() => {}} onOpenChange={() => {}} />)
        fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzzz' } })
        expect(screen.getByText('No folder by that name.')).toBeInTheDocument()
        rerender(<MoveNoteDialog path={null} folders={FOLDERS} onMove={() => {}} onOpenChange={() => {}} />)
        expect(screen.queryByRole('dialog')).toBeNull()
    })
})

describe('RenameNoteDialog', () => {
    const field = () => screen.getByRole('textbox', { name: 'Note name' }) as HTMLInputElement

    it('starts from the name, renames on Enter and closes', async () => {
        const onRename = vi.fn(async () => true)
        const onOpenChange = vi.fn()
        render(<RenameNoteDialog path="knowledge/Notes/Plan.md" onRename={onRename} onOpenChange={onOpenChange} />)
        expect(field().value).toBe('Plan')
        fireEvent.change(field(), { target: { value: 'Q4 plan' } })
        fireEvent.keyDown(field(), { key: 'Enter' })
        await waitFor(() => expect(onRename).toHaveBeenCalledWith('knowledge/Notes/Plan.md', 'Q4 plan'))
        await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    })

    it('refuses a name with a slash, and stays open when the rename fails', async () => {
        const onRename = vi.fn(async () => false)
        const onOpenChange = vi.fn()
        render(<RenameNoteDialog path="knowledge/Notes/Plan.md" onRename={onRename} onOpenChange={onOpenChange} />)
        fireEvent.change(field(), { target: { value: 'a/b' } })
        expect(screen.getByRole('status')).toHaveTextContent(/Move/)
        expect(screen.getByRole('button', { name: 'Rename' })).toBeDisabled()
        fireEvent.change(field(), { target: { value: 'Other' } })
        fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
        await waitFor(() => expect(onRename).toHaveBeenCalled())
        expect(onOpenChange).not.toHaveBeenCalled()
    })
})
