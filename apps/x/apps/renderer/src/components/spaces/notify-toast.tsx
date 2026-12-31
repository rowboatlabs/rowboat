import { X } from 'lucide-react'
import type { spaces } from '@x/shared'
import { IconButton, Pressable } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { MemberAvatar } from '@/components/spaces/atoms'
import { senderName, type NotifyFrame } from '@/lib/spaces-notify-toast'
import { useI18n } from '@/i18n'

// The in-app card for a mention, DM or followed reply while the app is
// focused (2026-12-10, lib/spaces-notify-toast.ts says when): the sender's
// face as the stream draws it, the org's title and excerpt, and the whole
// card opens the message.

export function NotifyCard({ orgId, frame, member, onOpen, onClose }: {
    orgId: string
    frame: NotifyFrame
    member?: spaces.Member
    onOpen: () => void
    onClose: () => void
}) {
    const { t } = useI18n()
    const name = member?.displayName ?? senderName(frame)
    return (
        // The kit's floating card, what sits over the page.
        <Card variant="floating" size="sm" interactive className="relative flex w-[356px] max-w-[calc(100vw-2rem)] items-start gap-3">
            {/* Exception (kit/button): the whole card is the click target, under its avatar, text and Dismiss. */}
            <Pressable onClick={onOpen} aria-label={t('notify.openItemAria', { title: frame.title })} className="absolute inset-0 rounded-2xl" />
            <MemberAvatar id={frame.author.memberId} name={name} size="xl" orgId={orgId}
                avatarUrl={member?.avatarUrl} agent={member ? member.kind === 'agent' : undefined}
                className="pointer-events-none" />
            <div className="pointer-events-none min-w-0 flex-1 pr-6">
                <p className="truncate text-sm font-semibold">{frame.title}</p>
                {frame.body && <p className="mt-0.5 line-clamp-2 text-sm leading-snug text-muted-foreground">{frame.body}</p>}
            </div>
            <IconButton label={t('tasks.dismiss')} size="sm" onClick={onClose} className="absolute right-2 top-2">
                <X />
            </IconButton>
        </Card>
    )
}
