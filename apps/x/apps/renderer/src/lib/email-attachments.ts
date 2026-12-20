// Attachments in the email reader (2026-12-19, 12:00 IST email cycle,
// Superhuman-style): a card per file with its kind and size, a preview that
// steps through every file in the thread, and keys to open the preview
// (Shift+A) and save them all (Mod+Shift+S). Kept apart from the view so the
// rules are tested without rendering a thread.

import type { blocks } from '@x/shared'

export type EmailAttachment = NonNullable<blocks.GmailThreadMessage['attachments']>[number]

/** One attachment and the message it came on, in thread order. */
export interface ThreadAttachment {
  attachment: EmailAttachment
  messageIndex: number
}

export function threadAttachments(messages: blocks.GmailThreadMessage[]): ThreadAttachment[] {
  const out: ThreadAttachment[] = []
  const seen = new Set<string>()
  messages.forEach((message, messageIndex) => {
    for (const attachment of message.attachments ?? []) {
      // A forward or a reply that re-attaches a file lands on the same saved
      // path: the preview shows it once.
      if (seen.has(attachment.savedPath)) continue
      seen.add(attachment.savedPath)
      out.push({ attachment, messageIndex })
    }
  })
  return out
}

/**
 * Where Shift+A opens the preview: the first file on the message under the
 * n / p cursor, else the first file on the latest message that has one, as
 * that is the one the reader is looking at.
 */
export function previewStart(list: ThreadAttachment[], focusedMessage: number | null): number {
  if (list.length === 0) return -1
  if (focusedMessage !== null) {
    const onFocused = list.findIndex((a) => a.messageIndex === focusedMessage)
    if (onFocused >= 0) return onFocused
  }
  const lastMessage = list[list.length - 1].messageIndex
  return list.findIndex((a) => a.messageIndex === lastMessage)
}

export type AttachmentKind = 'image' | 'pdf' | 'sheet' | 'doc' | 'slides' | 'archive' | 'audio' | 'video' | 'code' | 'other'

const KIND_BY_EXT: Record<string, AttachmentKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', heic: 'image', svg: 'image', bmp: 'image', tif: 'image', tiff: 'image',
  pdf: 'pdf',
  xls: 'sheet', xlsx: 'sheet', csv: 'sheet', tsv: 'sheet', numbers: 'sheet', ods: 'sheet',
  doc: 'doc', docx: 'doc', rtf: 'doc', txt: 'doc', md: 'doc', pages: 'doc', odt: 'doc',
  ppt: 'slides', pptx: 'slides', key: 'slides', odp: 'slides',
  zip: 'archive', gz: 'archive', tgz: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio', aac: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video', avi: 'video',
  json: 'code', js: 'code', ts: 'code', py: 'code', html: 'code', xml: 'code', yml: 'code', yaml: 'code', sql: 'code', ics: 'code',
}

/** What kind of file it is, for its icon: by extension, then by MIME type. */
export function attachmentKind(filename: string, mimeType?: string): AttachmentKind {
  const dot = filename.lastIndexOf('.')
  const ext = dot >= 0 ? filename.slice(dot + 1).toLowerCase() : ''
  const byExt = KIND_BY_EXT[ext]
  if (byExt) return byExt
  const mime = (mimeType ?? '').toLowerCase()
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime.startsWith('video/')) return 'video'
  if (mime === 'application/pdf') return 'pdf'
  if (mime.startsWith('text/')) return 'doc'
  return 'other'
}

/** The type badge on a card: the extension, upper-cased ("PDF", "XLSX"). */
export function attachmentExtLabel(filename: string): string {
  const dot = filename.lastIndexOf('.')
  if (dot <= 0 || dot === filename.length - 1) return ''
  return filename.slice(dot + 1).toUpperCase().slice(0, 5)
}

export function formatAttachmentSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The list row's hint: the first file's name, and how many more. */
export function rowAttachmentLabel(list: ThreadAttachment[]): string | null {
  if (list.length === 0) return null
  const first = list[0].attachment.filename
  return list.length === 1 ? first : `${first} +${list.length - 1}`
}

/** Gmail rejects messages over ~25MB. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** The composer's footer line: "2 files · 3.1 MB of 25 MB". */
export function composerTotalLabel(sizes: number[]): string {
  const total = sizes.reduce((sum, n) => sum + n, 0)
  const files = `${sizes.length} ${sizes.length === 1 ? 'file' : 'files'}`
  return `${files} · ${formatAttachmentSize(total) || '0 B'} of 25 MB`
}

interface KeyLike {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

export type AttachmentKeyAction = 'preview' | 'save-all'

/** Shift+A previews the thread's files; Mod+Shift+S saves them all. */
export function attachmentActionFor(e: KeyLike, isMac: boolean): AttachmentKeyAction | null {
  if (e.altKey || !e.shiftKey) return null
  const mod = isMac ? e.metaKey : e.ctrlKey
  const otherMod = isMac ? e.ctrlKey : e.metaKey
  if (otherMod) return null
  const key = e.key.toLowerCase()
  if (!mod && key === 'a') return 'preview'
  if (mod && key === 's') return 'save-all'
  return null
}
