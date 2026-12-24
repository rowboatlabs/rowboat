import { BellOff, ChevronDown } from 'lucide-react'
import type { spaces } from '@x/shared'
import { IconButton, RowButton } from '@/components/kit/button'
import { toast } from '@/components/kit/toast'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { ThreadStatusDot } from '@/components/spaces/session-status'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { spaceDisplayName } from '@/lib/spaces-direct'
import { resolveMentions } from '@/lib/spaces-presentation'
import { hasUnread, sessionsOf, useMyThreads } from '@/lib/spaces-my-threads'
import { threadBadge, useReadStateVersion } from '@/lib/spaces-read-state'
import { muteSession, splitMuted, unmuteSession, useSessionMutes } from '@/lib/spaces-session-mute'
import { useState } from 'react'
import { cn } from '@/lib/utils'

/** Your active sessions, the rail's Sessions tab (2026-12-23, "my sessions" in rowboat). */
export function useRailSessions(org: OrgWithSpaces) {
    const sessions = sessionsOf(useMyThreads(org.id).threads)
    const mutes = useSessionMutes(org.id)
    return splitMuted(org.id, sessions, mutes)
}

/**
 * The Sessions tab (2026-12-23): every active session you started, were
 * mentioned in or replied in, across the org's channels and DMs, newest
 * activity first (Harbor's myThreads, narrowed to sessions). Each row says
 * where it is, small, under its title; opening one opens its thread. Mute
 * takes it out of the list until someone mentions you in it again.
 */
export function RailSessions({ org, selectedThreadId, onOpenThread }: {
    org: OrgWithSpaces
    selectedThreadId?: string
    onOpenThread: (spaceId: string, rootMessageId: string) => void
}) {
    const { shown, muted } = useRailSessions(org)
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
            onOpen={() => onOpenThread(t.spaceId, t.root.id)} action={{ label: 'Mute session', onClick: () => mute(t) }} />)}
        {muted.length > 0 && <>
            <RowButton onClick={() => setMutedOpen((open) => !open)} aria-expanded={mutedOpen}
                className="mt-1 flex h-7 items-center gap-2 px-2 text-sm text-muted-foreground">
                <BellOff className="size-3.5 shrink-0" />
                <span className="flex-1 truncate">Muted ({muted.length})</span>
                <ChevronDown data-closed={!mutedOpen || undefined} className="spaces-chev size-3.5 shrink-0" />
            </RowButton>
            {mutedOpen && muted.map((t) => <SessionRow key={`${t.spaceId}/${t.root.id}`} org={org} t={t} on={t.root.id === selectedThreadId} dim
                onOpen={() => onOpenThread(t.spaceId, t.root.id)} action={{ label: 'Unmute session', onClick: () => unmuteSession(org.id, t) }} />)}
        </>}
    </div>
}

function SessionRow({ org, t, on, dim = false, onOpen, action }: {
    org: OrgWithSpaces
    t: spaces.ThreadListing
    on: boolean
    dim?: boolean
    onOpen: () => void
    action: { label: string; onClick: () => void }
}) {
    const spaceNames = useSpaceNames(org.id)
    const title = resolveMentions(threadTitleOf(t.topic, t.root), new Map(), spaceNames)
    const space = org.spaces.find((s) => s.id === t.spaceId) ?? org.directs.find((s) => s.id === t.spaceId)
    const where = space ? (space.kind === 'direct' ? spaceDisplayName(org, space) : `#${space.name}`) : t.spaceKind === 'direct' ? t.spaceName : `#${t.spaceName}`
    const unread = !on && hasUnread(org.id, t)
    const badge = threadBadge(org.id, t.spaceId, t.root.id, t.spaceKind === 'direct')
    return <div className="group/session relative">
        <RowButton title={`${title} — ${where}`} selected={on} aria-current={on ? 'page' : undefined} onClick={onOpen}
            className={cn('flex items-center gap-2 py-1.5 pl-2 pr-8', dim && 'opacity-60')}>
            <ThreadStatusDot status={t.status} />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className={cn('truncate text-base text-foreground', unread && 'font-semibold')}>{title}</span>
                <span className="truncate text-xs text-muted-foreground">{where}</span>
            </span>
            {!on && <span className="group-hover/session:invisible group-focus-within/session:invisible"><UnreadBadge badge={badge} /></span>}
        </RowButton>
        <IconButton size="sm" label={action.label} tooltip={action.label} onClick={action.onClick}
            className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 focus-visible:opacity-100 group-hover/session:opacity-100">
            <BellOff />
        </IconButton>
    </div>
}
