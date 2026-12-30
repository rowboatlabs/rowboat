import type { SheetShortcut } from '@/lib/email-shortcuts'
import { SHORTCUTS, keyLabel, type ShortcutId } from '@/lib/shortcuts'

// A note's "?" sheet and its ⌘K commands as data (2026-12-22, sprint B4), as
// email's and the to-do list's are: one list the sheet shows and a test holds
// to the palette, so a command's keys are always on the sheet.

// The Brain's own keys, whatever view they work from, are its own section
// (2026-12-23, sprint B6): new note, today's note and its capture, Brain itself.
export type NoteShortcutCategory = 'Note' | 'Brain' | 'Command & search'
export const NOTE_SHORTCUT_CATEGORIES: NoteShortcutCategory[] = ['Note', 'Brain', 'Command & search']

export interface NoteShortcut extends SheetShortcut {
    category: NoteShortcutCategory
}

const keysOf = (id: ShortcutId) => SHORTCUTS[id].map(keyLabel)

/** The note's own move key (2026-12-23, sprint B6): outside the text, as `?` is. */
export const MOVE_NOTE_KEY = 'm'

export function noteShortcuts(): NoteShortcut[] {
    return [
        { id: 'references', category: 'Note', label: 'Show or hide backlinks and unlinked mentions', keys: keysOf('toggleBacklinks'), keywords: ['backlinks', 'linked references', 'mentions', 'links'] },
        { id: 'move', category: 'Note', label: 'Move the note to another folder (outside the text)', keys: [MOVE_NOTE_KEY], keywords: ['move', 'folder', 'file', 'organize'] },
        { id: 'find', category: 'Note', label: 'Find in the note', keys: keysOf('findInPage'), keywords: ['search', 'find'] },
        { id: 'link', category: 'Note', label: 'Link a note: type [[ and a name', keys: ['[['], keywords: ['wiki link', 'link', 'autocomplete'] },
        // The editor's block menu (2026-12-23, sprint B6, lib/slash-commands.ts).
        { id: 'slash', category: 'Note', label: 'Insert a block: type / on an empty line', keys: ['/'], keywords: ['slash', 'heading', 'list', 'table', 'quote', 'code', 'divider', 'callout', 'todo'] },
        { id: 'new-note', category: 'Brain', label: 'New note', keys: keysOf('newNote'), keywords: ['create', 'add', 'note'] },
        // Today's scratch note (2026-12-23, sprint B5): both work from anywhere, not only from a note.
        { id: 'daily-note', category: 'Brain', label: 'Open today’s note', keys: keysOf('openDailyNote'), keywords: ['daily', 'journal', 'scratch', 'today'] },
        { id: 'daily-capture', category: 'Brain', label: 'Add a line to today’s note, from anywhere', keys: keysOf('captureDailyNote'), keywords: ['daily', 'capture', 'append', 'scratch', 'clip', 'journal'] },
        { id: 'brain', category: 'Brain', label: 'Go to Brain', keys: keysOf('brain'), keywords: ['notes', 'knowledge'] },
        { id: 'palette', category: 'Command & search', label: 'Search and commands', keys: keysOf('search'), keywords: ['palette'] },
        { id: 'help', category: 'Command & search', label: 'Keyboard shortcuts (outside the text)', keys: ['?'], keywords: ['help', 'cheat sheet'] },
    ]
}

/** A note's rows in ⌘K while one is open. `keys` is what the sheet lists for it; an action with no key has none. */
export interface NoteCommand {
    id: 'toggle-references' | 'new-note-here' | 'rename-note' | 'move-note' | 'copy-note-link' | 'trash-note' | 'note-shortcuts'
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
        // The note's actions (2026-12-23, sprint B6).
        { id: 'move-note', label: 'Move note to…', keywords: ['folder', 'file', 'organize'], keys: [MOVE_NOTE_KEY] },
        { id: 'rename-note', label: 'Rename note…', keywords: ['title', 'name', 'file name'], keys: [] },
        { id: 'copy-note-link', label: 'Copy [[link]] to this note', keywords: ['wiki link', 'reference', 'clipboard'], keys: [] },
        { id: 'new-note-here', label: 'New note in this folder', keywords: ['create', 'add', 'sibling'], keys: [] },
        { id: 'trash-note', label: 'Move note to trash', keywords: ['delete', 'remove', 'trash'], keys: [] },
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
