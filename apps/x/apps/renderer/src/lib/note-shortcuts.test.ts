import { describe, expect, it } from 'vitest'
import { filterEmailShortcuts } from './email-shortcuts'
import { MOVE_NOTE_KEY, NOTE_SHORTCUT_CATEGORIES, dailyNoteCommands, noteCommands, noteShortcuts } from './note-shortcuts'
import { SHORTCUTS, keyLabel } from './shortcuts'

// The notes' "?" sheet and their ⌘K commands are two lists of one set of keys
// (2026-12-22, sprint B4), held together as email's and the to-do list's are.
describe('noteShortcuts', () => {
    it.each([true, false])('lists every ⌘K command’s keys (referencesOpen=%s)', (referencesOpen) => {
        const listed = new Set(noteShortcuts().flatMap((s) => [s.keys, s.alt].filter(Boolean).map((k) => k!.join(' '))))
        for (const command of noteCommands({ referencesOpen })) {
            if (command.keys.length === 0) continue // an action with no key of its own
            expect(listed, `${command.id}: ${command.keys.join(' ')}`).toContain(command.keys.join(' '))
        }
    })

    it('lists today’s note’s ⌘K commands’ keys too (B5)', () => {
        const listed = new Set(noteShortcuts().flatMap((s) => [s.keys, s.alt].filter(Boolean).map((k) => k!.join(' '))))
        for (const command of dailyNoteCommands()) {
            expect(listed, `${command.id}: ${command.keys.join(' ')}`).toContain(command.keys.join(' '))
        }
    })

    it('shows today’s note’s keys the app binds, from the one registry (B5)', () => {
        const sheet = noteShortcuts()
        expect(sheet.find((s) => s.id === 'daily-note')!.keys).toEqual(SHORTCUTS.openDailyNote.map(keyLabel))
        expect(sheet.find((s) => s.id === 'daily-capture')!.keys).toEqual(SHORTCUTS.captureDailyNote.map(keyLabel))
        expect(SHORTCUTS.openDailyNote.at(-1)).toBe('J')
        expect(filterEmailShortcuts(sheet, 'journal').map((s) => s.id)).toEqual(['daily-note', 'daily-capture'])
    })

    it('has a Brain section with every Brain key, from the registry (B6)', () => {
        const brain = noteShortcuts().filter((s) => s.category === 'Brain')
        expect(brain.map((s) => s.keys)).toEqual([
            SHORTCUTS.newNote.map(keyLabel),
            SHORTCUTS.openDailyNote.map(keyLabel),
            SHORTCUTS.captureDailyNote.map(keyLabel),
            SHORTCUTS.brain.map(keyLabel),
        ])
    })

    it('lists the note’s move key, and ⌘K’s Move shows the same one (B6)', () => {
        expect(noteShortcuts().find((s) => s.id === 'move')!.keys).toEqual([MOVE_NOTE_KEY])
        expect(noteCommands({ referencesOpen: true }).find((c) => c.id === 'move-note')!.keys).toEqual([MOVE_NOTE_KEY])
        expect(filterEmailShortcuts(noteShortcuts(), 'folder').map((s) => s.id)).toEqual(['move'])
    })

    it('shows the backlinks key the app binds, from the one registry', () => {
        const row = noteShortcuts().find((s) => s.id === 'references')!
        expect(row.keys).toEqual(SHORTCUTS.toggleBacklinks.map(keyLabel))
        expect(SHORTCUTS.toggleBacklinks.at(-1)).toBe('L')
    })

    it('puts every shortcut in a known category, once', () => {
        const sheet = noteShortcuts()
        expect(new Set(sheet.map((s) => s.id)).size).toBe(sheet.length)
        for (const s of sheet) expect(NOTE_SHORTCUT_CATEGORIES).toContain(s.category)
    })

    it('filters by name', () => {
        expect(filterEmailShortcuts(noteShortcuts(), 'backlinks').map((s) => s.id)).toEqual(['references'])
        expect(filterEmailShortcuts(noteShortcuts(), 'mentions').map((s) => s.id)).toEqual(['references'])
    })
})

describe('noteCommands', () => {
    it('offers the note’s actions (B6), each once', () => {
        const ids = noteCommands({ referencesOpen: false }).map((c) => c.id)
        expect(new Set(ids).size).toBe(ids.length)
        for (const id of ['new-note-here', 'rename-note', 'move-note', 'copy-note-link', 'trash-note'] as const) expect(ids).toContain(id)
    })

    it('names the toggle for what it will do', () => {
        expect(noteCommands({ referencesOpen: true })[0]!.label).toBe('Hide backlinks and mentions')
        expect(noteCommands({ referencesOpen: false })[0]!.label).toBe('Show backlinks and mentions')
    })
})
