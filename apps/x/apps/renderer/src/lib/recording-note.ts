// The parts of a note that a recording writes (2026-12-27, safe note saves).
// The user takes notes in the same file during the meeting, so each of these
// replaces its own part and leaves every other line as it is.

const TRANSCRIPT_BLOCK = /^```transcript\n[\s\S]*?\n```/m

const append = (note: string, text: string) => `${note.trimEnd()}\n\n${text}`

/** The meeting's transcript block, put back at the end if it was removed. */
export function withTranscript(note: string, block: string): string {
  return TRANSCRIPT_BLOCK.test(note) ? note.replace(TRANSCRIPT_BLOCK, () => block) : append(note, block)
}

/** The generated meeting notes, after what the user wrote and above the transcript. */
export function withMeetingNotes(note: string, notes: string): string {
  const at = note.search(TRANSCRIPT_BLOCK)
  if (at < 0) return append(note, notes.trim())
  return `${note.slice(0, at).trimEnd()}\n\n${notes.trim()}\n\n${note.slice(at)}`
}

export const VOICE_NOTE_RECORDING = '*Recording in progress...*'
export const VOICE_NOTE_TRANSCRIBING = '*Transcribing...*'

/** A voice note's placeholder replaced by `text`, or null if it is no longer there. */
export function replaceVoicePlaceholder(note: string, text: string): string | null {
  const placeholder = [VOICE_NOTE_RECORDING, VOICE_NOTE_TRANSCRIBING].find((p) => note.includes(p))
  return placeholder ? note.replace(placeholder, () => text) : null
}

/** The voice note's transcript in its place, or at the end if the user removed that. */
export function withVoiceTranscript(note: string, transcript: string): string {
  return replaceVoicePlaceholder(note, transcript) ?? append(note, `${transcript}\n`)
}
