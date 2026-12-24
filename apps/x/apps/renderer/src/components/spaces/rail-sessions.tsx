import { Bell, BellOff, ChevronDown, Hash } from 'lucide-react'
import type { spaces } from '@x/shared'
import { RowButton } from '@/components/kit/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/kit/context-menu'
import { toast } from '@/components/kit/toast'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { ThreadStatusDot } from '@/components/spaces/session-status'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { spaceDisplayName } from '@/lib/spaces-direct'
import { resolveMentions } from '@/lib/spaces-presentation'
import { hasUnread } from '@/lib/spaces-my-threads'
import { threadBadge, useReadStateVersion } from '@/lib/spaces-read-state'
import { muteSession, unmuteSession, useRailSessions } from '@/lib/spaces-session-mute'
import { useState } from 'react'
import { cn } from '@/lib/utils'

/**
 * The Sessions tab (2026-12-23): every active session you started, were
 * mentioned in or replied in, across the org's channels and DMs, newest
 * activity first (Harbor's myThreads, narrowed to sessions). Each row says
 * where it is, small, under its title; opening one opens its thread. Mute
 * takes it out of the list until someone mentions you in it again. Mute and
 * Go to channel are the row's right-click menu (2026-12-24, Arjun in the same
 * thread: "move the mute button and instead open that on right click").
 */
export function RailSessions({ org, selectedThreadId, onOpenThread, onOpenSpace }: {
    org: OrgWithSpaces
    selectedThreadId?: string
    onOpenThread: (spaceId: string, rootMessageId: string) => void
    onOpenSpace: (spaceId: string) => void
}) {
    const { shown, muted } = useRailSessions(org.id)
    const [mutedOpen, setMutedOpen] = useState(false)
    useReadStateVersion() // each row reads its own badge
    if (shown.length === 0 && muted.length === 0) {
        return <p className="px-2 py-2 text-sm text-muted-foreground">No active sessions. Start one with /session in any channel.</p>
    }
    const mute = (t: spaces.ThreadListing) => {
        muteSession(org.id, t)
        toast(`Muted “${threadTitleOf(t.topic, t.root)}”. It comes back if you're mentioned.`, {
            action: { label: 'Undo', onClick: () => unmuteSession(org.id, t) },
        })
    }
    return <div className="flex flex-col gap-0.5 pt-0.5">
        {shown.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">Nothing here: every session is muted.</p>}
        {shown.map((t) => <SessionRow key={`${t.spaceId}/${t.root.id}`} org={org} t={t} on={t.root.id === selectedThreadId}
            onOpen={() => onOpenThread(t.spaceId, t.root.id)} onOpenChannel={() => onOpenSpace(t.spaceId)} mute={{ muted: false, onClick: () => mute(t) }} />)}
        {muted.length > 0 && <>
            <RowButton onClick={() => setMutedOpen((open) => !open)} aria-expanded={mutedOpen}
                className="mt-1 flex h-7 items-center gap-2 px-2 text-sm text-muted-foreground">
                <BellOff className="size-3.5 shrink-0" />
                <span className="flex-1 truncate">Muted ({muted.length})</span>
                <ChevronDown data-closed={!mutedOpen || undefined} className="spaces-chev size-3.5 shrink-0" />
            </RowButton>
            {mutedOpen && muted.map((t) => <SessionRow key={`${t.spaceId}/${t.root.id}`} org={org} t={t} on={t.root.id === selectedThreadId} dim
                onOpen={() => onOpenThread(t.spaceId, t.root.id)} onOpenChannel={() => onOpenSpace(t.spaceId)} mute={{ muted: true, onClick: () => unmuteSession(org.id, t) }} />)}
        </>}
    </div>
}

function SessionRow({ org, t, on, dim = false, onOpen, onOpenChannel, mute }: {
    org: OrgWithSpaces
    t: spaces.ThreadListing
    on: boolean
    dim?: boolean
    onOpen: () => void
    onOpenChannel: () => void
    mute: { muted: boolean; onClick: () => void }
}) {
    const spaceNames = useSpaceNames(org.id)
    const title = resolveMentions(threadTitleOf(t.topic, t.root), new Map(), spaceNames)
    const space = org.spaces.find((s) => s.id === t.spaceId) ?? org.directs.find((s) => s.id === t.spaceId)
    const where = space ? (space.kind === 'direct' ? spaceDisplayName(org, space) : `#${space.name}`) : t.spaceKind === 'direct' ? t.spaceName : `#${t.spaceName}`
    const unread = !on && hasUnread(org.id, t)
    const badge = threadBadge(org.id, t.spaceId, t.root.id, t.spaceKind === 'direct')
    return <ContextMenu>
        <ContextMenuTrigger asChild>
            <RowButton title={`${title} — ${where}`} selected={on} aria-current={on ? 'page' : undefined} onClick={onOpen}
                className={cn('flex items-center gap-2 py-1.5 px-2', dim && 'opacity-60')}>
                <ThreadStatusDot status={t.status} />
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className={cn('truncate text-base text-foreground', unread && 'font-semibold')}>{title}</span>
                    <span className="truncate text-xs text-muted-foreground">{where}</span>
                </span>
                {!on && <UnreadBadge badge={badge} />}
            </RowButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
            <ContextMenuItem onClick={mute.onClick}>
                {mute.muted ? <Bell className="mr-2 size-3.5" /> : <BellOff className="mr-2 size-3.5" />} {mute.muted ? 'Unmute session' : 'Mute session'}
            </ContextMenuItem>
            <ContextMenuItem onClick={onOpenChannel}>
                <Hash className="mr-2 size-3.5" /> Go to {where}
            </ContextMenuItem>
        </ContextMenuContent>
    </ContextMenu>
}
