import { mergeNote } from '@/lib/note-merge'

// Every save of an open note goes through here (2026-12-27, safe note saves).
// Autosave used to write whatever the editor held, so a line an agent had
// added since the note was read was gone 500 ms after the user stopped typing.

/** A note's file as we last read or wrote it. */
export type NoteOnDisk = { data: string; etag: string }

const MAX_ATTEMPTS = 5

const isEtagMismatch = (err: unknown) => (err instanceof Error ? err.message : String(err)).includes('ETag mismatch')

/**
 * Write `data`, which was edited from `base`. If the file is no longer `base`,
 * merge what changed on disk into `data` and write that. Returns what is on
 * disk now, which the caller compares with `data` to learn of a merge.
 */
export async function saveNote(path: string, data: string, base: NoteOnDisk): Promise<NoteOnDisk> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const { etag } = await window.ipc.invoke('workspace:writeFile', {
        path, data, opts: { encoding: 'utf8', expectedEtag: base.etag },
      })
      return { data, etag }
    } catch (err) {
      if (!isEtagMismatch(err)) throw err
    }
    if (!(await window.ipc.invoke('workspace:exists', { path })).exists) {
      // Deleted while it had unsaved edits: what the user typed is kept.
      const { etag } = await window.ipc.invoke('workspace:writeFile', { path, data, opts: { encoding: 'utf8' } })
      return { data, etag }
    }
    const disk = await window.ipc.invoke('workspace:readFile', { path, encoding: 'utf8' })
    data = mergeNote(base.data, data, disk.data)
    base = { data: disk.data, etag: disk.etag }
  }
  throw new Error('The file keeps changing on disk')
}

/**
 * Change a note that something other than its editor writes to, such as a
 * recording. `change` gets the file as it is now (null if it is gone) and is
 * asked again if someone else writes first, so it must only touch its own part.
 * It returns null to leave the file alone.
 */
export async function updateNote(path: string, change: (current: string | null) => string | null): Promise<void> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { exists } = await window.ipc.invoke('workspace:exists', { path })
    const disk = exists ? await window.ipc.invoke('workspace:readFile', { path, encoding: 'utf8' }) : null
    const data = change(disk?.data ?? null)
    if (data === null || data === disk?.data) return
    try {
      await window.ipc.invoke('workspace:writeFile', { path, data, opts: { encoding: 'utf8', expectedEtag: disk?.etag } })
      return
    } catch (err) {
      if (!isEtagMismatch(err)) throw err
    }
  }
  throw new Error('The file keeps changing on disk')
}
