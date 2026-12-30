import { appendCapture, captureTime, dailyNoteDate, dailyNotePath } from '@x/shared/dist/daily-note.js'
import { sayFailed } from '@/lib/say-failed'

// Today's scratch note from the renderer (2026-12-23, sprint B5). The day is
// the user's own (local midnight, not UTC); main makes the note and appends.

/** Today's note, made if need be. Its path, or null when it could not be opened (said in a toast). */
export async function openDailyNote(now: Date = new Date()): Promise<string | null> {
  try {
    const { path } = await window.ipc.invoke('knowledge:dailyNote', { date: dailyNoteDate(now) })
    return path
  } catch (err) {
    sayFailed('Could not open today’s note', err)
    return null
  }
}

/** The note open in the editor: its path, its text as the editor has it, and how to change that text. */
export interface OpenNote {
  path: string | null
  content: string
  apply: (next: string) => void
}

/**
 * Add one capture to today's note. When today's note is the one open, the
 * capture goes into the editor, which saves it: autosave writes the editor's
 * text over the file, so a capture written to disk under unsaved typing would
 * be lost. Otherwise main appends to the file. Whether it was added.
 */
export async function captureToDailyNote(text: string, open?: OpenNote | null, now: Date = new Date()): Promise<boolean> {
  if (!text.trim()) return false
  const date = dailyNoteDate(now)
  const time = captureTime(now)
  if (open && open.path === dailyNotePath(date)) {
    open.apply(appendCapture(open.content, text, time))
    return true
  }
  try {
    await window.ipc.invoke('knowledge:captureDaily', { date, text, time })
    return true
  } catch (err) {
    sayFailed('Could not add to today’s note', err)
    return false
  }
}
