import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { NoteReferences } from '@x/shared/dist/note-references.js'
import { NoteKeyboard, NoteReferencesPanel } from './note-references-panel'
import { noteDialogs } from '@/lib/note-actions'
import { noteReferencesPanel } from '@/lib/note-references-panel'

const ADA = 'knowledge/People/Ada.md'
const refs = (over: Partial<NoteReferences> = {}): NoteReferences => ({
    path: ADA,
    backlinks: [{
        path: 'knowledge/Projects/Engine.md', title: 'Analytical Engine', more: 0,
        snippets: [{ line: 4, col: 7, match: '[[People/Ada]]', text: 'Notes [[People/Ada]] wrote.', start: 6, end: 20 }],
    }],
    mentions: [{
        path: 'knowledge/Inbox/Letters.md', title: 'Letters', more: 2,
        snippets: [{ line: 1, col: 4, match: 'Countess', text: 'The Countess replied.', start: 4, end: 12 }],
    }],
    ...over,
})

const invoke = vi.fn()
beforeEach(() => {
    noteReferencesPanel.reset()
    invoke.mockReset()
    invoke.mockImplementation(async (channel: string) => {
        if (channel === 'knowledge:references') return refs()
        if (channel === 'knowledge:linkMention') return { ok: true }
        if (channel === 'knowledge:noteIndex') return undefined
        throw new Error(`unexpected ipc ${channel}`)
    })
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {}, send: () => undefined }
    Element.prototype.scrollIntoView = vi.fn()
})
afterEach(cleanup)

describe('NoteReferencesPanel', () => {
    it('lists backlinks and unlinked mentions with highlighted snippets and counts', async () => {
        render(<NoteReferencesPanel path={ADA} onOpenNote={() => {}} />)
        expect(await screen.findByText('1 linked · 1 unlinked')).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('knowledge:references', { path: ADA })
        const linked = screen.getByText('Analytical Engine').closest('li')!
        expect(within(linked).getByText('[[People/Ada]]').tagName).toBe('MARK')
        expect(within(linked).getByText('Projects')).toBeInTheDocument()
        const mention = screen.getByText('Letters').closest('li')!
        expect(within(mention).getByText('Countess').tagName).toBe('MARK')
        expect(within(mention).getByText('and 2 more in this note')).toBeInTheDocument()
        // Backlinks have nothing to convert; mentions do.
        expect(within(linked).queryByRole('button', { name: 'Link' })).toBeNull()
    })

    it('opens a referencing note', async () => {
        const onOpenNote = vi.fn()
        render(<NoteReferencesPanel path={ADA} onOpenNote={onOpenNote} />)
        fireEvent.click(await screen.findByText('Letters'))
        expect(onOpenNote).toHaveBeenCalledWith('knowledge/Inbox/Letters.md')
    })

    it('turns a mention into a link in the note that holds it, then looks again', async () => {
        render(<NoteReferencesPanel path={ADA} onOpenNote={() => {}} />)
        const mention = (await screen.findByText('Letters')).closest('li')!
        invoke.mockImplementation(async (channel: string) => {
            if (channel === 'knowledge:references') return refs({ mentions: [], backlinks: [...refs().backlinks, { ...refs().mentions[0]!, snippets: [] }] })
            return { ok: true }
        })
        fireEvent.click(within(mention).getByRole('button', { name: 'Link' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('knowledge:linkMention', {
            path: 'knowledge/Inbox/Letters.md', line: 1, col: 4, match: 'Countess', target: ADA,
        }))
        expect(await screen.findByText('2 linked · 0 unlinked')).toBeInTheDocument()
        expect(screen.getByText('No note names this one without a link.')).toBeInTheDocument()
    })

    it('says so when there is nothing yet', async () => {
        invoke.mockImplementation(async () => refs({ backlinks: [], mentions: [] }))
        render(<NoteReferencesPanel path={ADA} onOpenNote={() => {}} />)
        expect(await screen.findByText('No note links here yet.')).toBeInTheDocument()
    })

    it('collapses to its header and asks nothing while closed; reopening scrolls it into view', async () => {
        render(<NoteReferencesPanel path={ADA} onOpenNote={() => {}} />)
        await screen.findByText('Letters')
        fireEvent.click(screen.getByRole('button', { name: /Backlinks/ }))
        expect(screen.queryByText('Letters')).toBeNull()
        expect(localStorage.getItem('rowboat.noteReferences.open')).toBe('false')
        invoke.mockClear()
        act(() => noteReferencesPanel.toggle())
        expect(await screen.findByText('Letters')).toBeInTheDocument()
        expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
    })

    it('shows ten notes and the rest on request', async () => {
        const many = Array.from({ length: 13 }, (_, i) => ({ path: `knowledge/n${i}.md`, title: `Note ${i}`, more: 0, snippets: [] }))
        invoke.mockImplementation(async () => refs({ backlinks: many }))
        render(<NoteReferencesPanel path={ADA} onOpenNote={() => {}} />)
        await screen.findByText('Note 0')
        expect(screen.queryByText('Note 10')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Show 3 more' }))
        expect(screen.getByText('Note 12')).toBeInTheDocument()
    })
})

describe('NoteKeyboard', () => {
    it('toggles the panel with ⌘⇧L, even from the text', () => {
        render(<NoteKeyboard path="knowledge/Notes/Plan.md" />)
        const editor = document.createElement('div')
        editor.setAttribute('contenteditable', 'true')
        document.body.appendChild(editor)
        fireEvent.keyDown(editor, { key: 'L', metaKey: true, shiftKey: true })
        expect(noteReferencesPanel.get().open).toBe(false)
        fireEvent.keyDown(window, { key: 'l', ctrlKey: true, shiftKey: true })
        expect(noteReferencesPanel.get().open).toBe(true)
        editor.remove()
    })

    it('opens the notes sheet with ? outside the text only', async () => {
        render(<NoteKeyboard path="knowledge/Notes/Plan.md" />)
        const editor = document.createElement('div')
        editor.setAttribute('contenteditable', 'true')
        document.body.appendChild(editor)
        fireEvent.keyDown(editor, { key: '?' })
        expect(noteReferencesPanel.get().sheetOpen).toBe(false)
        fireEvent.keyDown(document.body, { key: '?' })
        const dialog = await screen.findByRole('dialog')
        expect(within(dialog).getByText('Show or hide backlinks and unlinked mentions')).toBeInTheDocument()
        editor.remove()
    })

    it('opens the move picker for the note with m, outside the text only (B6)', () => {
        render(<NoteKeyboard path="knowledge/Notes/Plan.md" />)
        const editor = document.createElement('div')
        editor.setAttribute('contenteditable', 'true')
        document.body.appendChild(editor)
        fireEvent.keyDown(editor, { key: 'm' })
        expect(noteDialogs.get()).toBeNull()
        fireEvent.keyDown(document.body, { key: 'm', metaKey: true })
        expect(noteDialogs.get()).toBeNull()
        fireEvent.keyDown(document.body, { key: 'm' })
        expect(noteDialogs.get()).toEqual({ kind: 'move', path: 'knowledge/Notes/Plan.md' })
        noteDialogs.close()
        editor.remove()
    })
})
