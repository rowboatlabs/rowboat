// What the reader's attachment cards and preview do with a file
// (2026-12-19, 12:00 IST email cycle): fetch it if it isn't on disk yet, open
// it in its own app, save one, or save them all to one folder.

import { toast } from '@/components/kit/toast'
import type { EmailAttachment } from '@/lib/email-attachments'

/**
 * Make sure the file is on disk. Inbox attachments are saved during sync, but
 * search-result ones are fetched on demand; gmail:downloadAttachment returns
 * at once when the file is already there. We can't rely on shell:openPath to
 * report a missing file (xdg-open on Linux reports success either way).
 */
export async function ensureAttachmentOnDisk(att: EmailAttachment): Promise<boolean> {
  if (!att.messageId) return true
  const dl = await window.ipc.invoke('gmail:downloadAttachment', {
    messageId: att.messageId,
    savedPath: att.savedPath,
    attachmentId: att.attachmentId,
  })
  if (!dl.ok) toast.error(`Could not download ${att.filename}: ${dl.error ?? 'unknown error'}`)
  return dl.ok
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function openAttachmentExternally(att: EmailAttachment) {
  try {
    if (!(await ensureAttachmentOnDisk(att))) return
    const result = await window.ipc.invoke('shell:openPath', { path: att.savedPath })
    if (result?.error) toast.error(`Could not open ${att.filename}: ${result.error}`)
  } catch (err) {
    toast.error(`Could not open ${att.filename}: ${errorText(err)}`)
  }
}

export async function saveAttachment(att: EmailAttachment) {
  try {
    if (!(await ensureAttachmentOnDisk(att))) return
    // The file on disk carries a message-id prefix; the dialog offers its own name.
    const res = await window.ipc.invoke('workspace:exportCopy', { path: att.savedPath, name: att.filename })
    if (res.error) toast.error(`Could not save ${att.filename}: ${res.error}`)
    else if (res.saved) toast.success(`Saved ${att.filename}`)
  } catch (err) {
    toast.error(`Could not save ${att.filename}: ${errorText(err)}`)
  }
}

export async function saveAllAttachments(list: EmailAttachment[]) {
  if (list.length === 0) return
  if (list.length === 1) return saveAttachment(list[0])
  try {
    const ready: EmailAttachment[] = []
    for (const att of list) if (await ensureAttachmentOnDisk(att)) ready.push(att)
    if (ready.length === 0) return
    const res = await window.ipc.invoke('workspace:exportCopies', {
      files: ready.map((a) => ({ path: a.savedPath, name: a.filename })),
      title: `Save ${ready.length} attachments`,
    })
    if (res.errors.length) toast.error(`Could not save ${res.errors.length === 1 ? res.errors[0] : `${res.errors.length} files`}`)
    if (res.saved > 0) toast.success(`Saved ${res.saved} ${res.saved === 1 ? 'attachment' : 'attachments'}`)
  } catch (err) {
    toast.error(`Could not save attachments: ${errorText(err)}`)
  }
}

