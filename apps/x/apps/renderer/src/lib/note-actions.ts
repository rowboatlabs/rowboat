import { useSyncExternalStore } from 'react'

// The open note's ⌘K actions (2026-12-23, sprint B6): new note beside it,
// rename, move (also `m`), move to trash and copy its [[link]]. Rename and move
// go through workspace:rename, which rewrites the [[links]] to the note in
// every other note (core's workspace.rename), so a move breaks no link.

const KNOWLEDGE = 'knowledge'

/** The folder a note is in: "knowledge/Notes" for "knowledge/Notes/Plan.md". */
export function folderOf(path: string): string {
    const i = path.lastIndexOf('/')
    return i === -1 ? KNOWLEDGE : path.slice(0, i)
}

/** A note's file name without its extension: "Plan" for "knowledge/Notes/Plan.md". */
export function noteName(path: string): string {
    return (path.split('/').pop() ?? path).replace(/\.md$/i, '')
}

/** Where a note goes when moved into `folder`, keeping its file name. */
export function movedPath(path: string, folder: string): string {
    return `${folder}/${path.split('/').pop()}`
}

/** The [[link]] to a note, as the editor resolves it: its path under knowledge/, without .md. */
export function wikiLinkFor(path: string): string {
    const rel = path.startsWith(`${KNOWLEDGE}/`) ? path.slice(KNOWLEDGE.length + 1) : path
    return `[[${rel.replace(/\.md$/i, '')}]]`
}

/** A folder as the move picker shows it: "Brain" for the top, "Notes / Daily" below it. */
export function folderLabel(folder: string): string {
    if (folder === KNOWLEDGE) return 'Brain (top level)'
    return folder.slice(KNOWLEDGE.length + 1).split('/').join(' / ')
}

/**
 * The folders a note can move to: the top of knowledge/ first, then every
 * folder by path, numbers in order (Area 2 before Area 10), without the one it is in. Folders whose name starts
 * with a dot are the app's own and are left out.
 */
export function moveTargets(dirs: readonly string[], path: string): string[] {
    const here = folderOf(path)
    const below = dirs
        .filter((d) => d.startsWith(`${KNOWLEDGE}/`) && !d.split('/').some((p) => p.startsWith('.')))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    return [KNOWLEDGE, ...below].filter((d, i, all) => d !== here && all.indexOf(d) === i)
}

/** Why a new name cannot be used, or null when it can. */
export function renameProblem(name: string): string | null {
    const trimmed = name.trim()
    if (!trimmed) return 'A note needs a name.'
    if (/[/\\]/.test(trimmed)) return 'A name cannot hold / or \\. Use Move to change its folder.'
    if (trimmed === '.' || trimmed === '..' || trimmed.startsWith('.')) return 'A name cannot start with a dot.'
    return null
}

// Which of the note's dialogs is up. One store, so `m` (NoteKeyboard, beside the
// note) and ⌘K (App) open the same picker.
export type NoteDialog = { kind: 'move' | 'rename'; path: string } | null

let dialog: NoteDialog = null
const listeners = new Set<() => void>()

export const noteDialogs = {
    subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
            listeners.delete(listener)
        }
    },
    get: () => dialog,
    open(kind: 'move' | 'rename', path: string) {
        dialog = { kind, path }
        for (const l of listeners) l()
    },
    close() {
        dialog = null
        for (const l of listeners) l()
    },
}

export function useNoteDialog(): NoteDialog {
    return useSyncExternalStore(noteDialogs.subscribe, noteDialogs.get, noteDialogs.get)
}
