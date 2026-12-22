import { useSyncExternalStore } from 'react'

// Whether a note shows its backlinks and mentions panel, and whether the
// notes' "?" sheet is up (B4, 2026-12-22). One store, so the panel, its
// shortcut (⌘⇧L), the ⌘K command and the sheet agree. Open by default; a
// person's choice is kept across notes and restarts.

const KEY = 'rowboat.noteReferences.open'

interface State {
    open: boolean
    /** Bumped when the panel is opened on purpose (shortcut, ⌘K), so it scrolls into view. */
    reveal: number
    sheetOpen: boolean
}

function initialOpen(): boolean {
    try {
        return globalThis.localStorage?.getItem(KEY) !== 'false'
    } catch {
        return true
    }
}

let state: State = { open: initialOpen(), reveal: 0, sheetOpen: false }
const listeners = new Set<() => void>()

function set(next: Partial<State>) {
    state = { ...state, ...next }
    if (next.open !== undefined) {
        try {
            globalThis.localStorage?.setItem(KEY, String(next.open))
        } catch {
            // Private mode or no storage: the choice lasts the session.
        }
    }
    for (const l of listeners) l()
}

export const noteReferencesPanel = {
    subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
            listeners.delete(listener)
        }
    },
    get: () => state,
    setOpen: (open: boolean) => set({ open }),
    /** Show or hide; showing scrolls the panel into view. */
    toggle: () => set(state.open ? { open: false } : { open: true, reveal: state.reveal + 1 }),
    setSheetOpen: (sheetOpen: boolean) => set({ sheetOpen }),
    /** For tests. */
    reset: () => set({ open: true, reveal: 0, sheetOpen: false }),
}

export function useNoteReferencesPanel(): State {
    return useSyncExternalStore(noteReferencesPanel.subscribe, noteReferencesPanel.get, noteReferencesPanel.get)
}
