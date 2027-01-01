import { useSyncExternalStore } from 'react'
import type { NoteEntry, NoteIndexCursor, NoteIndexDelta } from '@x/shared/dist/note-index.js'

// The renderer's copy of main's note index (B3, 2026-12-22). One store for the
// window: it pulls the whole index once, then on each `knowledge:noteIndexChanged`
// asks for what changed since the version it holds and swaps in a new map, so
// ⌘K, the [[ menu and the graph all read the same snapshot and none of them
// touches the disk.

export interface NoteIndexSnapshot {
    /** Keyed by workspace path, e.g. `knowledge/People/Ada.md`. */
    notes: ReadonlyMap<string, NoteEntry>
    /** False until the first read lands. */
    ready: boolean
    version: number
}

export interface NoteIndexIpc {
    invoke(channel: 'knowledge:noteIndex', args: { since?: NoteIndexCursor | null }): Promise<NoteIndexDelta>
    on(channel: 'knowledge:noteIndexChanged', handler: (cursor: NoteIndexCursor) => void): () => void
}

const EMPTY: NoteIndexSnapshot = { notes: new Map(), ready: false, version: 0 }

export function createNoteIndexStore(getIpc: () => NoteIndexIpc | undefined) {
    let snapshot = EMPTY
    let cursor: NoteIndexCursor | null = null
    let started = false
    let inFlight = false
    let again = false
    const listeners = new Set<() => void>()

    const merge = (delta: NoteIndexDelta | undefined) => {
        // A test's stub ipc answers anything with undefined.
        if (!delta || !Array.isArray(delta.notes)) return
        const notes = delta.full ? new Map<string, NoteEntry>() : new Map(snapshot.notes)
        for (const note of delta.notes) notes.set(note.path, note)
        for (const path of delta.removed) notes.delete(path)
        cursor = { epoch: delta.epoch, version: delta.version }
        const unchanged = snapshot.ready && !delta.full && delta.notes.length === 0 && delta.removed.length === 0
        if (unchanged) return
        snapshot = { notes, ready: true, version: delta.version }
        for (const listener of listeners) listener()
    }

    const pull = async () => {
        const ipc = getIpc()
        if (!ipc) return
        if (inFlight) {
            again = true
            return
        }
        inFlight = true
        try {
            do {
                again = false
                try {
                    merge(await ipc.invoke('knowledge:noteIndex', { since: cursor }))
                } catch (err) {
                    console.error('[note-index] read failed', err)
                }
            } while (again)
        } finally {
            inFlight = false
        }
    }

    const start = () => {
        if (started) return
        const ipc = getIpc()
        if (!ipc) return
        started = true
        ipc.on('knowledge:noteIndexChanged', (next) => {
            if (cursor && next.epoch === cursor.epoch && next.version === cursor.version) return
            void pull()
        })
        void pull()
    }

    return {
        subscribe(listener: () => void) {
            listeners.add(listener)
            start()
            return () => {
                listeners.delete(listener)
            }
        },
        getSnapshot: () => snapshot,
        /** For tests and benchmarks. */
        pull,
    }
}

export type NoteIndexStore = ReturnType<typeof createNoteIndexStore>

const windowStore = createNoteIndexStore(() =>
    typeof window !== 'undefined' && window.ipc ? (window.ipc as unknown as NoteIndexIpc) : undefined,
)

/** The note index as of now; re-renders when it moves on. */
export function useNoteIndex(store: NoteIndexStore = windowStore): NoteIndexSnapshot {
    return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
