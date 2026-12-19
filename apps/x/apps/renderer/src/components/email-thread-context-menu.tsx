import type { ReactNode } from 'react'
import { AlarmClock, Archive, Building2, CheckCheck, Crown, Mail, Rows3, Star, StarOff, Trash2 } from 'lucide-react'
import type { EmailLabelInfo } from '@/lib/email-labels'
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuRadioGroup,
  ContextMenuRadioItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/kit/context-menu'

export function EmailThreadContextMenu({
  children, threadId, unread, category, section, labels, vipSenderOn, vipDomain, vipDomainOn, onToggleVip, onMoveToSplit,
  onMarkRead, onSetImportance, onSetCategory, onArchive, onTrash, onSnooze,
}: {
  children: ReactNode
  threadId: string
  unread: boolean
  category?: string | null
  section: 'important' | 'other' | null
  labels: EmailLabelInfo[]
  /** The sender's own address is a VIP. */
  vipSenderOn?: boolean
  /** The sender's domain ('' hides the domain item, as for gmail.com). */
  vipDomain?: string
  vipDomainOn?: boolean
  /** v / Shift+V: the sender, or their whole domain, as a VIP. */
  onToggleVip?: (threadId: string, scope: 'sender' | 'domain') => void
  /** m (2026-12-19): move the sender to a custom split. */
  onMoveToSplit?: (threadId: string) => void
  onMarkRead: (threadId: string, read?: boolean) => Promise<void>
  onSetImportance: (threadId: string, importance: 'important' | 'other') => Promise<void>
  onSetCategory?: (threadId: string, category: string) => Promise<void>
  onArchive: (threadId: string) => Promise<void>
  onTrash: (threadId: string) => Promise<void>
  /** Opens the snooze picker for the thread. */
  onSnooze?: (threadId: string) => void
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {/* Menu typeahead must not trigger the inbox's document-level shortcuts. */}
      <ContextMenuContent className="font-sans" onKeyDown={(event) => event.stopPropagation()}>
        <ContextMenuItem onSelect={() => { void onMarkRead(threadId, unread) }}>
          {unread ? <CheckCheck /> : <Mail />}
          {unread ? 'Mark as read' : 'Mark as unread'}
        </ContextMenuItem>
        {section && (
          <ContextMenuItem onSelect={() => { void onSetImportance(threadId, section === 'important' ? 'other' : 'important') }}>
            {section === 'important' ? <StarOff /> : <Star />}
            {section === 'important' ? 'Mark as not important' : 'Mark as important'}
          </ContextMenuItem>
        )}
        {onToggleVip && (
          <>
            <ContextMenuItem onSelect={() => onToggleVip(threadId, 'sender')}>
              <Crown /> {vipSenderOn ? 'Remove sender from VIPs' : 'Make sender a VIP'}
              <ContextMenuShortcut>V</ContextMenuShortcut>
            </ContextMenuItem>
            {vipDomain && (
              <ContextMenuItem onSelect={() => onToggleVip(threadId, 'domain')}>
                <Building2 /> {vipDomainOn ? `Remove @${vipDomain} from VIPs` : `Make all of @${vipDomain} VIP`}
                <ContextMenuShortcut>⇧V</ContextMenuShortcut>
              </ContextMenuItem>
            )}
          </>
        )}
        {onMoveToSplit && (
          <ContextMenuItem onSelect={() => onMoveToSplit(threadId)}>
            <Rows3 /> Move sender to split…
            <ContextMenuShortcut>M</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        {onSetCategory && labels.length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>Category</ContextMenuSubTrigger>
            <ContextMenuSubContent className="font-sans" onKeyDown={(event) => event.stopPropagation()}>
              <ContextMenuRadioGroup value={category ?? ''} onValueChange={(value) => { void onSetCategory(threadId, value) }}>
                {labels.map((label) => (
                  <ContextMenuRadioItem key={label.id} value={label.id}>{label.name}</ContextMenuRadioItem>
                ))}
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => { void onArchive(threadId) }}>
          <Archive /> Archive
        </ContextMenuItem>
        {onSnooze && (
          <ContextMenuItem onSelect={() => onSnooze(threadId)}>
            <AlarmClock /> Snooze…
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => { void onTrash(threadId) }}>
          <Trash2 /> Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
