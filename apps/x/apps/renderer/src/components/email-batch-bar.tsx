import { Archive, CheckCheck, Clock, Crown, Mail, Star, StarOff, Trash2, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button, IconButton } from '@/components/kit/button'
import { Keys } from '@/components/keys'

// The floating bar over the email list while rows are picked (2026-12-19,
// lib/email-selection): how many, and each batch action with the key that
// does it, so the keys are learned by looking. The labels follow the same
// rule as the keys: a mixed pick turns the state on for all.

export interface EmailBatchBarProps {
  count: number
  /** Any picked row is unread, so U marks them all read. */
  anyUnread: boolean
  /** Any picked row is not important, so I marks them all important. */
  anyNotImportant: boolean
  onArchive: () => void
  onSnooze: () => void
  onTrash: () => void
  onToggleRead: () => void
  onToggleImportant: () => void
  onToggleVip: () => void
  onClear: () => void
}

function Action({ label, keys, icon, onClick }: { label: string; keys: string[]; icon: ReactNode; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onClick}>
      {icon}
      <span>{label}</span>
      <Keys keys={keys} />
    </Button>
  )
}

export function EmailBatchBar({
  count, anyUnread, anyNotImportant, onArchive, onSnooze, onTrash, onToggleRead, onToggleImportant, onToggleVip, onClear,
}: EmailBatchBarProps) {
  return (
    <div className="gmail-batch-bar" role="toolbar" aria-label="Selected conversations">
      <span className="gmail-batch-count" aria-live="polite">{count} selected</span>
      <Action label="Archive" keys={['E']} icon={<Archive />} onClick={onArchive} />
      <Action label="Snooze" keys={['H']} icon={<Clock />} onClick={onSnooze} />
      <Action label={anyUnread ? 'Read' : 'Unread'} keys={['U']} icon={anyUnread ? <CheckCheck /> : <Mail />} onClick={onToggleRead} />
      <Action label={anyNotImportant ? 'Important' : 'Not important'} keys={['I']} icon={anyNotImportant ? <Star /> : <StarOff />} onClick={onToggleImportant} />
      <Action label="VIP" keys={['V']} icon={<Crown />} onClick={onToggleVip} />
      <Action label="Delete" keys={['#']} icon={<Trash2 />} onClick={onTrash} />
      <IconButton label="Clear selection" tooltip={<span className="inline-flex items-center gap-1.5">Clear selection <Keys keys={['Esc']} tone="dark" /></span>} onClick={onClear}>
        <X size={15} />
      </IconButton>
    </div>
  )
}
