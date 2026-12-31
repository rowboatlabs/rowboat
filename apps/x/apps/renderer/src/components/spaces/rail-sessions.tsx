import { Bell, BellOff, ChevronDown, CircleCheck, Hash } from 'lucide-react'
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
import { hasUnread, refreshMyThreads } from '@/lib/spaces-my-threads'
import { invokeSpace } from '@/lib/spaces-invoke'
import { threadBadge, useReadStateVersion } from '@/lib/spaces-read-state'
import { muteSession, unmuteSession, useRailSessions } from '@/lib/spaces-session-mute'
import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { MemberAvatar } from '@/components/spaces/atoms'
import { SpaceProfilesProvider, useSpaceProfiles } from '@/components/spaces/member-text'
import { useOrgRoster } from '@/hooks/use-space-members'
import { participantsOf } from '@/components/spaces/thread-list'
import { sessionAgo, useMinuteClock } from '@/lib/spaces-session-time'
import { isHuddleSession } from '@/lib/huddle-session'
import { THREAD_KIND_ICON } from '@/lib/spaces-thread-kind'
import { useI18n } from '@/i18n'

/**
 * The Sessions tab (2026-12-23): every active session you started, were
 * mentioned in or replied in, across the org's channels and DMs, newest
 * activity first (Harbor's myThreads, narrowed to sessions). Each row says
 * where it is, small, under its title; opening one opens its thread. Mute
 * takes it out of the list until someone mentions you in it again. Mute and
 * Go to channel are the row's right-click menu (2026-12-24, Arjun in the same
 * thread: "move the mute button and instead open that on right click").
 * End session leads the menu (2026-12-24, Arjun: "add an end session option
 * on right click - it should be the first option"). It is the thread menu's
 * End session, a session's archive, so it ends it for everyone and it leaves
 * the list until a new reply reopens it; Mute is only yours. It replaced the
 * menu's Archive session from earlier the same day, which was the same act.
 */
export function RailSessions({ org, selectedThreadId, onOpenThread, onOpenSpace }: {
    org: OrgWithSpaces
    selectedThreadId?: string
    onOpenThread: (spaceId: string, rootMessageId: string) => void
    onOpenSpace: (spaceId: string) => void
}) {
    const { t: tr } = useI18n()
    const { shown, muted } = useRailSessions(org.id)
    const [mutedOpen, setMutedOpen] = useState(false)
    // The rail is outside any space: the org's roster names the faces (2026-12-24).
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    useReadStateVersion() // each row reads its own badge
    if (shown.length === 0 && muted.length === 0) {
        return <p className="px-2 py-2 text-sm text-muted-foreground">{tr('sessions.empty')}</p>
    }
    const mute = (t: spaces.ThreadListing) => {
        muteSession(org.id, t)
        toast(tr('sessions.mutedToast', { title: threadTitleOf(t.topic, t.root) }), {
            action: { label: tr('common.undo'), onClick: () => unmuteSession(org.id, t) },
        })
    }
    // Ending is the thread's own archive (harbor archiveThread, or the
    // discussion's when the session has one), so it leaves everyone's lists
    // until a new reply reopens it; Undo reopens it at once.
    const setArchived = (t: spaces.ThreadListing, archived: boolean) => (t.topic
        ? invokeSpace('spaces:manageTopic', { orgId: org.id, spaceId: t.spaceId, topicId: t.topic.id, action: { action: archived ? 'archive' : 'unarchive' } })
        : invokeSpace('spaces:archiveThread', { orgId: org.id, spaceId: t.spaceId, rootMessageId: t.root.id, archived }))
        .then(() => refreshMyThreads(org.id))
    const end = (t: spaces.ThreadListing) => {
        setArchived(t, true).then(() => toast(tr('sessions.endedToast', { title: threadTitleOf(t.topic, t.root) }), {
            action: { label: tr('common.undo'), onClick: () => void setArchived(t, false).catch((err) => toast.error(err instanceof Error ? err.message : tr('sessions.reopenFailed'))) },
        }), (err) => toast.error(err instanceof Error ? err.message : tr('sessions.endFailed')))
    }
    return <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}><div className="flex flex-col gap-0.5 pt-0.5">
        {shown.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">{tr('sessions.allMuted')}</p>}
        {shown.map((t) => <SessionRow key={`${t.spaceId}/${t.root.id}`} org={org} t={t} on={t.root.id === selectedThreadId}
            onOpen={() => onOpenThread(t.spaceId, t.root.id)} onOpenChannel={() => onOpenSpace(t.spaceId)} mute={{ muted: false, onClick: () => mute(t) }} onEnd={() => end(t)} />)}
        {muted.length > 0 && <>
            <RowButton onClick={() => setMutedOpen((open) => !open)} aria-expanded={mutedOpen}
                className="mt-1 flex h-7 items-center gap-2 px-2 text-sm text-muted-foreground">
                <BellOff className="size-3.5 shrink-0" />
                <span className="flex-1 truncate">{tr('sessions.mutedCount', { count: muted.length })}</span>
                <ChevronDown data-closed={!mutedOpen || undefined} className="spaces-chev size-3.5 shrink-0" />
            </RowButton>
            {mutedOpen && muted.map((t) => <SessionRow key={`${t.spaceId}/${t.root.id}`} org={org} t={t} on={t.root.id === selectedThreadId} dim
                onOpen={() => onOpenThread(t.spaceId, t.root.id)} onOpenChannel={() => onOpenSpace(t.spaceId)} mute={{ muted: true, onClick: () => unmuteSession(org.id, t) }} onEnd={() => end(t)} />)}
        </>}
    </div></SpaceProfilesProvider>
}

const NO_ONE_HERE: ReadonlySet<string> = new Set()

function SessionRow({ org, t, on, dim = false, onOpen, onOpenChannel, onEnd, mute }: {
    org: OrgWithSpaces
    t: spaces.ThreadListing
    on: boolean
    dim?: boolean
    onOpen: () => void
    onOpenChannel: () => void
    onEnd: () => void
    mute: { muted: boolean; onClick: () => void }
}) {
    const { t: tr, intlLocale } = useI18n()
    const spaceNames = useSpaceNames(org.id)
    const title = resolveMentions(threadTitleOf(t.topic, t.root), new Map(), spaceNames)
    const space = org.spaces.find((s) => s.id === t.spaceId) ?? org.directs.find((s) => s.id === t.spaceId)
    const where = space ? (space.kind === 'direct' ? spaceDisplayName(org, space) : `#${space.name}`) : t.spaceKind === 'direct' ? t.spaceName : `#${t.spaceName}`
    const unread = !on && hasUnread(org.id, t)
    const badge = threadBadge(org.id, t.spaceId, t.root.id, t.spaceKind === 'direct')
    // Who is in it, as the thread rows show them (2026-12-24, Arjun): its starter and repliers, you left out.
    const { byId } = useSpaceProfiles()
    const people = participantsOf(t.root).filter((id) => id !== org.memberId)
    const nameOf = (id: string) => byId.get(id)?.displayName ?? id
    const now = useMinuteClock()
    const ago = sessionAgo(t.lastActivityAt, now)
    const huddle = isHuddleSession(t.root.session)
    return <ContextMenu>
        <ContextMenuTrigger asChild>
            <RowButton title={`${title} — ${where}`} selected={on} aria-current={on ? 'page' : undefined} onClick={onOpen}
                className={cn('flex items-center gap-2 py-1.5 px-2', dim && 'opacity-60')}>
                <ThreadStatusDot status={t.status} />
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-baseline gap-2">
                        <span className={cn('min-w-0 flex-1 truncate text-base text-foreground', unread && 'font-semibold')}>{title}</span>
                        {/* Superhuman's list (2026-12-24): when it last moved, on the title's line. */}
                        {ago && <time dateTime={t.lastActivityAt} title={new Date(t.lastActivityAt).toLocaleString(intlLocale)}
                            className={cn('shrink-0 text-xs tabular-nums', unread ? 'font-semibold text-foreground' : 'text-muted-foreground')}>{ago}</time>}
                    </span>
                    <span className="flex items-center gap-1.5">
                        {/* A huddle is a session too (2026-12-24, Arjun): its headphones say which. */}
                        {huddle && <THREAD_KIND_ICON.huddle aria-label={tr('sessions.huddle')} className="size-3 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0 truncate text-xs text-muted-foreground">{where}</span>
                        {people.length > 0 && <span aria-label={tr('sessions.withPeople', { names: people.map(nameOf).join(', ') })} title={people.map(nameOf).join(', ')}
                            className="flex shrink-0 items-center -space-x-1">
                            {people.slice(0, 3).map((id) => <MemberAvatar key={id} id={id} name={nameOf(id)} size="sm" className="size-4 text-2xs ring-1 ring-sidebar" />)}
                            {people.length > 3 && <span className="pl-1.5 text-2xs text-muted-foreground">+{people.length - 3}</span>}
                        </span>}
                        <span className="flex-1" />
                        {!on && <UnreadBadge badge={badge} />}
                    </span>
                </span>
            </RowButton>
        </ContextMenuTrigger>
        <ContextMenuContent>
            <ContextMenuItem onClick={onEnd}>
                <CircleCheck className="mr-2 size-3.5" /> {tr('sessions.endSession')}
            </ContextMenuItem>
            <ContextMenuItem onClick={mute.onClick}>
                {mute.muted ? <Bell className="mr-2 size-3.5" /> : <BellOff className="mr-2 size-3.5" />} {mute.muted ? tr('sessions.unmuteSession') : tr('sessions.muteSession')}
            </ContextMenuItem>
            <ContextMenuItem onClick={onOpenChannel}>
                <Hash className="mr-2 size-3.5" /> {tr('sessions.goTo', { where })}
            </ContextMenuItem>
        </ContextMenuContent>
    </ContextMenu>
}
