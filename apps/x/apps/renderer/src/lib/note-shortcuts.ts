import type { SheetShortcut } from '@/lib/email-shortcuts'
import { SHORTCUTS, keyLabel, type ShortcutId } from '@/lib/shortcuts'

// A note's "?" sheet and its ⌘K commands as data (2026-12-22, sprint B4), as
// email's and the to-do list's are: one list the sheet shows and a test holds
// to the palette, so a command's keys are always on the sheet.

export type NoteShortcutCategory = 'Note' | 'Command & search'
export const NOTE_SHORTCUT_CATEGORIES: NoteShortcutCategory[] = ['Note', 'Command & search']

export interface NoteShortcut extends SheetShortcut {
    category: NoteShortcutCategory
}

const keysOf = (id: ShortcutId) => SHORTCUTS[id].map(keyLabel)

export function noteShortcuts(): NoteShortcut[] {
    return [
        { id: 'references', category: 'Note', label: 'Show or hide backlinks and unlinked mentions', keys: keysOf('toggleBacklinks'), keywords: ['backlinks', 'linked references', 'mentions', 'links'] },
        { id: 'find', category: 'Note', label: 'Find in the note', keys: keysOf('findInPage'), keywords: ['search', 'find'] },
        { id: 'link', category: 'Note', label: 'Link a note: type [[ and a name', keys: ['[['], keywords: ['wiki link', 'link', 'autocomplete'] },
        { id: 'palette', category: 'Command & search', label: 'Search and commands', keys: keysOf('search'), keywords: ['palette'] },
        { id: 'help', category: 'Command & search', label: 'Keyboard shortcuts (outside the text)', keys: ['?'], keywords: ['help', 'cheat sheet'] },
    ]
}

/** A note's rows in ⌘K while one is open. `keys` is what the sheet lists for it. */
export interface NoteCommand {
    id: 'toggle-references' | 'note-shortcuts'
    label: string
    keywords: string[]
    keys: string[]
}

export function noteCommands({ referencesOpen }: { referencesOpen: boolean }): NoteCommand[] {
    return [
        {
            id: 'toggle-references',
            label: referencesOpen ? 'Hide backlinks and mentions' : 'Show backlinks and mentions',
            keywords: ['backlinks', 'linked references', 'unlinked mentions', 'links to this note'],
            keys: keysOf('toggleBacklinks'),
        },
        { id: 'note-shortcuts', label: 'Note keyboard shortcuts', keywords: ['help', 'cheat sheet', 'keys'], keys: ['?'] },
    ]
}
