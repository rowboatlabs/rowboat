import { Copy, FolderInput, Search, SquarePen, Star, StarOff, X } from 'lucide-react'
import type { blocks } from '@x/shared'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { SectionTitle, Spinner } from '@/components/kit/page'
import { Keys } from '@/components/keys'
import { AttachmentIcon } from '@/components/email-attachments'
import { formatAttachmentSize } from '@/lib/email-attachments'
import { contactInitials, historyDate, type ContactFile, type EmailContact } from '@/lib/email-contact'

// The contact drawer (2026-12-20, 14:00 IST email cycle, Superhuman-style
// Shift+I): beside the open thread, who the person is, what you can do about
// them, the conversations you have had and the files that went between you.
// EmailView owns the data (lib/email-contact) and the actions; this draws it.

type GmailThread = blocks.GmailThread

const HISTORY_SHOWN = 8

export interface ContactDrawerProps {
  contact: EmailContact
  /** The other people on the thread, to switch to. */
  others: EmailContact[]
  /** The VIP entry that covers the contact: their address, their @domain, or null. */
  vipEntry: string | null
  /** Conversations with the contact, newest first. */
  history: GmailThread[]
  /** True while the full-mailbox search for their address is out. */
  searching: boolean
  files: ContactFile[]
  /** The thread the drawer is open beside, marked in the history. */
  currentThreadId: string | null
  avatarColor: string
  onSelectContact: (email: string) => void
  onClose: () => void
  onCopy: () => void
  onToggleVip: (scope: 'sender' | 'domain') => void
  onMove: () => void
  onCompose: () => void
  onOpenThread: (thread: GmailThread) => void
  onSearchAll: () => void
  onOpenFile: (file: ContactFile) => void
}

export function ContactDrawer(props: ContactDrawerProps) {
  const { contact, others, vipEntry, history, searching, files, currentThreadId } = props
  const vipByDomain = vipEntry !== null && vipEntry.startsWith('@')
  const shown = history.slice(0, HISTORY_SHOWN)
  return (
    <aside className="gmail-contact-drawer" aria-label={`About ${contact.name}`}>
      <div className="gmail-contact-head">
        <span className="gmail-contact-avatar" style={{ background: props.avatarColor }} aria-hidden>
          {contactInitials(contact)}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <SectionTitle as="h2" size="sm" className="truncate">{contact.name}</SectionTitle>
          <span className="gmail-contact-email" title={contact.email}>{contact.email}</span>
          {contact.domain && (
            <span className="gmail-contact-meta">
              {contact.sharedDomain ? 'Personal address' : contact.domain}
              {vipEntry && <span className="gmail-contact-vip">VIP{vipByDomain ? ` via ${vipEntry}` : ''}</span>}
            </span>
          )}
        </div>
        <IconButton label="Close contact details" tooltip={<span className="flex items-center gap-2">Close <Keys keys={['Shift', 'I']} /></span>} onClick={props.onClose}>
          <X size={16} />
        </IconButton>
      </div>

      <div className="gmail-contact-actions">
        <Button variant="outline" size="sm" onClick={props.onCompose}><SquarePen size={14} />Email</Button>
        <IconButton variant="outline" label="Copy email address" tooltip="Copy email address" onClick={props.onCopy}><Copy size={14} /></IconButton>
        <IconButton
          variant="outline"
          label={vipEntry ? (vipByDomain ? `Remove @${contact.domain} from VIPs` : 'Remove from VIPs') : 'Make VIP'}
          tooltip={vipEntry ? (vipByDomain ? `Remove ${vipEntry} from VIPs` : 'Remove from VIPs') : 'Make VIP (always important)'}
          aria-pressed={vipEntry !== null}
          onClick={() => props.onToggleVip(vipByDomain ? 'domain' : 'sender')}
        >
          {vipEntry ? <StarOff size={14} /> : <Star size={14} />}
        </IconButton>
        <IconButton variant="outline" label="Move to a split" tooltip="Move to a split" onClick={props.onMove}><FolderInput size={14} /></IconButton>
      </div>

      {others.length > 0 && (
        <section className="gmail-contact-section">
          <SectionTitle as="h3" size="label">Also on this thread</SectionTitle>
          <div className="gmail-contact-others">
            {others.map((o) => (
              <Button key={o.email} variant="ghost" size="sm" pill tooltip={o.email} onClick={() => props.onSelectContact(o.email)}>
                {o.name}
              </Button>
            ))}
          </div>
        </section>
      )}

      <section className="gmail-contact-section">
        <div className="flex items-center justify-between gap-2">
          <SectionTitle as="h3" size="label">
            Conversations{history.length > 0 ? ` · ${history.length}${searching ? '' : history.length >= 100 ? '+' : ''}` : ''}
          </SectionTitle>
          {searching && <Spinner size="sm" />}
        </div>
        {shown.length === 0 && !searching && <p className="gmail-contact-empty">No conversations found.</p>}
        <ul className="gmail-contact-history">
          {shown.map((t) => (
            <li key={t.threadId}>
              <RowButton
                className="gmail-contact-history-row"
                selected={t.threadId === currentThreadId}
                aria-current={t.threadId === currentThreadId ? 'true' : undefined}
                onClick={() => props.onOpenThread(t)}
              >
                {t.unread && <span className="gmail-contact-unread" aria-label="Unread" />}
                <span className="gmail-contact-subject" data-unread={t.unread ? '' : undefined}>{t.subject || '(no subject)'}</span>
                <span className="gmail-contact-date">{historyDate(t.date)}</span>
              </RowButton>
            </li>
          ))}
        </ul>
        {history.length > 0 && (
          <Button variant="ghost" size="sm" className="self-start" onClick={props.onSearchAll}>
            <Search size={14} />All mail with {contact.name.split(' ')[0] || contact.email}
          </Button>
        )}
      </section>

      {files.length > 0 && (
        <section className="gmail-contact-section">
          <SectionTitle as="h3" size="label">Shared files</SectionTitle>
          <ul className="gmail-contact-history">
            {files.map((f) => (
              <li key={f.attachment.savedPath}>
                <RowButton className="gmail-contact-history-row" onClick={() => props.onOpenFile(f)} aria-label={`Open ${f.attachment.filename}`}>
                  <AttachmentIcon attachment={f.attachment} className="size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="gmail-contact-subject" title={f.attachment.filename}>{f.attachment.filename}</span>
                    <span className="gmail-contact-date">
                      {[formatAttachmentSize(f.attachment.sizeBytes), f.fromContact ? 'from them' : 'to them', historyDate(f.date)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </RowButton>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  )
}
