import { Component, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import {
  ChevronLeft, ChevronRight, Download, ExternalLink, File, FileArchive, FileAudio, FileCode, FileImage,
  FileSpreadsheet, FileText, FileVideo, FolderOpen, Presentation, X,
} from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { IconButton, Pressable } from '@/components/kit/button'
import { Keys } from '@/components/keys'
import { toast } from '@/components/kit/toast'
import { ErrorState, LoadingState, PaneHeader } from '@/components/kit/page'
import { LocalFilePreviewBody } from '@/components/local-file-preview'
import {
  attachmentExtLabel, attachmentKind, formatAttachmentSize,
  type AttachmentKind, type EmailAttachment, type ThreadAttachment,
} from '@/lib/email-attachments'

// The reader's attachments (2026-12-19, 12:00 IST email cycle, Superhuman-
// style): a card per file, opened in a preview that steps through every file
// in the thread, with Save and Open beside it. The preview reuses the app's
// local file viewers (PDF, images, docx/pptx, sheets, text).

const KIND_ICON: Record<AttachmentKind, ComponentType<{ className?: string }>> = {
  image: FileImage, pdf: FileText, sheet: FileSpreadsheet, doc: FileText, slides: Presentation,
  archive: FileArchive, audio: FileAudio, video: FileVideo, code: FileCode, other: File,
}

export function AttachmentIcon({ attachment, className }: { attachment: EmailAttachment; className?: string }) {
  const Icon = KIND_ICON[attachmentKind(attachment.filename, attachment.mimeType)]
  return <Icon className={className} />
}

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

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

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

/** The cards under one message. A click previews; Save and Open sit on hover. */
export function MessageAttachments({ attachments, onPreview }: {
  attachments: EmailAttachment[]
  onPreview: (att: EmailAttachment) => void
}) {
  return (
    <div className="gmail-message-attachments" role="list" aria-label="Attachments">
      {attachments.map((att) => {
        const size = formatAttachmentSize(att.sizeBytes)
        const ext = attachmentExtLabel(att.filename)
        return (
          <div key={att.savedPath} role="listitem" className="gmail-attachment-card group">
            {/* Exception (kit/button): an attachment card, whose icon tile, name over type and size, and hover actions are one design in App.css (.gmail-attachment-card). */}
            <Pressable
              className="gmail-attachment-main"
              onClick={() => onPreview(att)}
              aria-label={`Preview ${att.filename}`}
              title={att.filename}
            >
              <span className="gmail-attachment-icon" data-kind={attachmentKind(att.filename, att.mimeType)}>
                <AttachmentIcon attachment={att} className="size-4" />
              </span>
              <span className="flex min-w-0 flex-col items-start">
                <span className="gmail-attachment-name">{att.filename}</span>
                <span className="gmail-attachment-size">{[ext, size].filter(Boolean).join(' · ')}</span>
              </span>
            </Pressable>
            <span className="gmail-attachment-actions">
              <IconButton size="sm" label={`Save ${att.filename}`} tooltip="Save…" onClick={() => void saveAttachment(att)}>
                <Download />
              </IconButton>
              <IconButton size="sm" label={`Open ${att.filename} in its app`} tooltip="Open in its app" onClick={() => void openAttachmentExternally(att)}>
                <ExternalLink />
              </IconButton>
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** Steps through every file in the thread: ←/→ (or j/k), Esc closes. */
export function AttachmentPreviewDialog({ items, index, onIndexChange, onClose }: {
  items: ThreadAttachment[]
  index: number | null
  onIndexChange: (index: number) => void
  onClose: () => void
}) {
  const open = index !== null && items.length > 0
  const current = open ? items[Math.min(index, items.length - 1)] : null
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent
        size="screen"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex flex-col gap-0 overflow-hidden p-0 font-sans"
        // Focus the preview itself, not its first button: a focused button
        // shows its tooltip, and the first Esc would only close that.
        onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus() }}
        onKeyDown={(event) => {
          // Keys stay in here: the reader underneath would act on e, r, n…
          event.stopPropagation()
          const target = event.target as HTMLElement | null
          if (event.altKey || event.ctrlKey || event.metaKey || target?.isContentEditable || target?.tagName === 'INPUT') return
          const delta = event.key === 'ArrowRight' || event.key === 'j' ? 1 : event.key === 'ArrowLeft' || event.key === 'k' ? -1 : 0
          if (delta === 0 || index === null) return
          const next = index + delta
          if (next < 0 || next >= items.length) return
          event.preventDefault()
          onIndexChange(next)
        }}
      >
        {current && index !== null && (
          <>
            <PaneHeader as="header" className="gap-2 px-3">
              <AttachmentIcon attachment={current.attachment} className="size-4 shrink-0 text-muted-foreground" />
              <DialogTitle className="min-w-0 truncate text-base font-medium">{current.attachment.filename}</DialogTitle>
              <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                {formatAttachmentSize(current.attachment.sizeBytes)}
              </span>
              <span className="flex-1" />
              {items.length > 1 && (
                <span className="flex items-center gap-1 text-sm text-muted-foreground tabular-nums">
                  <IconButton size="sm" label="Previous attachment" tooltip={<span className="flex items-center gap-1.5">Previous <Keys keys={['←']} /></span>} disabled={index === 0} onClick={() => onIndexChange(index - 1)}>
                    <ChevronLeft />
                  </IconButton>
                  <span role="status">{index + 1} of {items.length}</span>
                  <IconButton size="sm" label="Next attachment" tooltip={<span className="flex items-center gap-1.5">Next <Keys keys={['→']} /></span>} disabled={index === items.length - 1} onClick={() => onIndexChange(index + 1)}>
                    <ChevronRight />
                  </IconButton>
                </span>
              )}
              <IconButton size="sm" label={`Save ${current.attachment.filename}`} tooltip="Save…" onClick={() => void saveAttachment(current.attachment)}>
                <Download />
              </IconButton>
              <IconButton size="sm" label="Show in folder" tooltip="Show in folder" onClick={() => {
                void ensureAttachmentOnDisk(current.attachment)
                  .then(async (ok) => { if (ok) await window.ipc.invoke('shell:showItemInFolder', { path: current.attachment.savedPath }) })
                  .catch((err) => toast.error(errorText(err)))
              }}>
                <FolderOpen />
              </IconButton>
              <IconButton size="sm" label={`Open ${current.attachment.filename} in its app`} tooltip="Open in its app" onClick={() => void openAttachmentExternally(current.attachment)}>
                <ExternalLink />
              </IconButton>
              <IconButton size="sm" label="Close preview" tooltip={<span className="flex items-center gap-1.5">Close <Keys keys={['Esc']} /></span>} onClick={onClose}>
                <X />
              </IconButton>
            </PaneHeader>
            <AttachmentPreviewBody key={current.attachment.savedPath} attachment={current.attachment} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Downloads the file if it isn't on disk yet, then shows it. */
function AttachmentPreviewBody({ attachment }: { attachment: EmailAttachment }) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  useEffect(() => {
    let cancelled = false
    ensureAttachmentOnDisk(attachment)
      .then((ok) => { if (!cancelled) setState(ok ? 'ready' : 'failed') })
      .catch(() => { if (!cancelled) setState('failed') })
    return () => { cancelled = true }
  }, [attachment])
  if (state === 'failed') return <ErrorState align="center" title="Could not download this attachment" />
  if (state === 'loading') return <LoadingState align="center" label="Downloading…" />
  return <PreviewBoundary><LocalFilePreviewBody path={attachment.savedPath} /></PreviewBoundary>
}

/**
 * A viewer that throws on a malformed file (a sheet it can't parse) says so
 * here, instead of taking the open thread down with it. Keyed per file by the
 * caller, so the next file starts clean.
 */
class PreviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <ErrorState align="center" title="Could not preview this file">Use Open in its app or Save instead.</ErrorState>
      : this.props.children
  }
}
