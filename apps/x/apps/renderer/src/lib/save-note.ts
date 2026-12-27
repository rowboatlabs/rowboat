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
