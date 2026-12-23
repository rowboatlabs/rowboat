import type { SheetShortcut } from '@/lib/email-shortcuts'
import { SHORTCUTS, keyLabel, type ShortcutId } from '@/lib/shortcuts'

// A note's "?" sheet and its ⌘K commands as data (2026-12-22, sprint B4), as
// email's and the to-do list's are: one list the sheet shows and a test holds
// to the palette, so a command's keys are always on the sheet.

export type NoteShortcutCategory = 'Note' | 'Today’s note' | 'Command & search'
export const NOTE_SHORTCUT_CATEGORIES: NoteShortcutCategory[] = ['Note', 'Today’s note', 'Command & search']

export interface NoteShortcut extends SheetShortcut {
    category: NoteShortcutCategory
}

const keysOf = (id: ShortcutId) => SHORTCUTS[id].map(keyLabel)

export function noteShortcuts(): NoteShortcut[] {
    return [
        { id: 'references', category: 'Note', label: 'Show or hide backlinks and unlinked mentions', keys: keysOf('toggleBacklinks'), keywords: ['backlinks', 'linked references', 'mentions', 'links'] },
        { id: 'find', category: 'Note', label: 'Find in the note', keys: keysOf('findInPage'), keywords: ['search', 'find'] },
        { id: 'link', category: 'Note', label: 'Link a note: type [[ and a name', keys: ['[['], keywords: ['wiki link', 'link', 'autocomplete'] },
        // Today's scratch note (2026-12-23, sprint B5): both work from anywhere, not only from a note.
        { id: 'daily-note', category: 'Today’s note', label: 'Open today’s note', keys: keysOf('openDailyNote'), keywords: ['daily', 'journal', 'scratch', 'today'] },
        { id: 'daily-capture', category: 'Today’s note', label: 'Add a line to today’s note, from anywhere', keys: keysOf('captureDailyNote'), keywords: ['daily', 'capture', 'append', 'scratch', 'clip', 'journal'] },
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

/** Today's note's rows in ⌘K, from anywhere (2026-12-23, sprint B5). `keys` is what the sheet lists for it. */
export interface DailyNoteCommand {
    id: 'open-daily-note' | 'capture-daily-note'
    label: string
    keywords: string[]
    keys: string[]
}

export function dailyNoteCommands(): DailyNoteCommand[] {
    return [
        { id: 'open-daily-note', label: 'Open today’s note', keywords: ['daily note', 'journal', 'scratch', 'today'], keys: keysOf('openDailyNote') },
        { id: 'capture-daily-note', label: 'Capture to today’s note', keywords: ['daily note', 'append', 'add a line', 'scratch', 'clip', 'journal'], keys: keysOf('captureDailyNote') },
    ]
}
