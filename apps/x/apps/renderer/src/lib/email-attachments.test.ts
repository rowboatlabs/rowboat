import { describe, expect, it } from 'vitest'
import {
  attachmentActionFor, attachmentExtLabel, attachmentKind, composerTotalLabel, formatAttachmentSize,
  previewStart, rowAttachmentLabel, threadAttachments,
} from './email-attachments'

const att = (filename: string, extra: { sizeBytes?: number; mimeType?: string; savedPath?: string } = {}) =>
  ({ filename, savedPath: extra.savedPath ?? `gmail_sync/attachments/${filename}`, ...extra })

const messages = [
  { attachments: [att('brief.pdf'), att('photo.jpg')] },
  { body: 'no files' },
  { attachments: [att('brief.pdf'), att('numbers.xlsx')] },
]

describe('threadAttachments', () => {
  it('lists every file once, in thread order, with its message', () => {
    expect(threadAttachments(messages).map((a) => [a.attachment.filename, a.messageIndex])).toEqual([
      ['brief.pdf', 0], ['photo.jpg', 0], ['numbers.xlsx', 2],
    ])
    expect(threadAttachments([{}])).toEqual([])
  })
})

describe('previewStart', () => {
  const list = threadAttachments(messages)
  it('starts on the cursor message’s first file', () => {
    expect(previewStart(list, 0)).toBe(0)
  })
  it('falls back to the latest message with a file', () => {
    expect(previewStart(list, null)).toBe(2)
    expect(previewStart(list, 1)).toBe(2)
  })
  it('is -1 with no files', () => {
    expect(previewStart([], null)).toBe(-1)
  })
})

describe('attachmentKind', () => {
  it('reads the extension, then the MIME type', () => {
    expect(attachmentKind('Q3.PDF')).toBe('pdf')
    expect(attachmentKind('plan.xlsx')).toBe('sheet')
    expect(attachmentKind('deck.pptx')).toBe('slides')
    expect(attachmentKind('scan', 'image/png')).toBe('image')
    expect(attachmentKind('noext', 'application/octet-stream')).toBe('other')
  })
  it('labels the extension', () => {
    expect(attachmentExtLabel('a.docx')).toBe('DOCX')
    expect(attachmentExtLabel('.env')).toBe('')
    expect(attachmentExtLabel('README')).toBe('')
  })
})

describe('sizes and labels', () => {
  it('formats sizes', () => {
    expect(formatAttachmentSize(undefined)).toBe('')
    expect(formatAttachmentSize(900)).toBe('900 B')
    expect(formatAttachmentSize(20 * 1024)).toBe('20 KB')
    expect(formatAttachmentSize(3.25 * 1024 * 1024)).toBe('3.3 MB')
  })
  it('names the first file on a row, and counts the rest', () => {
    expect(rowAttachmentLabel([])).toBeNull()
    expect(rowAttachmentLabel(threadAttachments(messages))).toBe('brief.pdf +2')
  })
  it('totals the composer’s files against the limit', () => {
    expect(composerTotalLabel([1024 * 1024, 2 * 1024 * 1024])).toBe('2 files · 3.0 MB of 25 MB')
    expect(composerTotalLabel([500])).toBe('1 file · 500 B of 25 MB')
  })
})

describe('attachmentActionFor', () => {
  it('maps Shift+A to preview and Mod+Shift+S to save all', () => {
    expect(attachmentActionFor({ key: 'A', shiftKey: true }, true)).toBe('preview')
    expect(attachmentActionFor({ key: 'S', shiftKey: true, metaKey: true }, true)).toBe('save-all')
    expect(attachmentActionFor({ key: 'S', shiftKey: true, ctrlKey: true }, false)).toBe('save-all')
  })
  it('leaves plain a (reply all) and other chords alone', () => {
    expect(attachmentActionFor({ key: 'a' }, true)).toBeNull()
    expect(attachmentActionFor({ key: 'A', shiftKey: true, metaKey: true }, true)).toBeNull()
    expect(attachmentActionFor({ key: 'S', shiftKey: true, ctrlKey: true }, true)).toBeNull()
    expect(attachmentActionFor({ key: 'A', shiftKey: true, altKey: true }, true)).toBeNull()
  })
})
