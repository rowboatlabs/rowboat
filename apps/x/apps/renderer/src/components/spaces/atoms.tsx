import { currentStatus, notificationsPaused } from '@x/shared/dist/spaces.js'
import { usePeopleOnline } from '@/hooks/use-space-members'
import { useAvailabilityClock } from '@/hooks/use-availability-clock'
import { useProfileImage } from '@/hooks/use-profile-image'
import { useOrgLogo } from '@/hooks/use-org-logo'
import { EditProfile } from './edit-profile'
import { Sheet, SheetContent, SheetTrigger, SheetTitle, SheetDescription } from '@/components/kit/sheet'
import { useRef, useState, type ReactNode } from 'react'
import { AtSign, Bot, Copy, Link as LinkIcon, MessageSquare } from 'lucide-react'
import type { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { Button, RowButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { useMemberNames, useSpaceProfiles } from '@/components/spaces/member-text'
import { OrbFace } from '@/components/spaces/huddle-orb'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { requestComposeInsert } from '@/lib/spaces-compose'
import { agentLabel, kindInfo } from '@/lib/agent-kinds'
import { CONNECTION_KIND, isConnectionMember, memberUrl, mentionToken } from '@x/shared/dist/spaces.js'
import { useConnectionApp } from '@/hooks/use-space-connections'
import { ConnectionLogo, SlackLogo } from '@/components/spaces/connection-logo'
import { isSlackMember } from '@/hooks/use-slack'
import { avatarColorClass, initials, orgMonogram } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { MemberAdminActions } from '@/components/spaces/member-admin'
import { isOthersPersonalAgent } from '@/lib/spaces-direct'

// Shared atoms for the Spaces surfaces: identity visuals, the segmented
// control, and the @rowboat trigger. The server dialogs live in server-dialogs.tsx.

// ---------------------------------------------------------------------------
// Identity atoms
// ---------------------------------------------------------------------------

/**
 * Agent members (Harbor spec §4, 2026-09-29) are marked wherever a member
 * shows: a round avatar with its kind's mark in the corner, and a label
 * naming what it is and how it's reached ("Claude Code · via Replicas",
 * 2026-09-30). Kind comes from the roster in context; a surface outside one
 * passes `agent` and `agentKind` itself.
 */
function useAgent(id: string): spaces.Member | undefined {
    const member = useSpaceProfiles().byId.get(id)
    return member?.kind === 'agent' ? member : undefined
}

export function AgentBadge({ agentKind, agentConnection, className }: { agentKind?: string; agentConnection?: string; className?: string }) {
    return (
        <Badge className={cn('self-center truncate', className)}>
            {agentLabel(agentKind, agentConnection)}
        </Badge>
    )
}

/**
 * A space connection's member (harbor spec §8 Space connections, 2026-11-28)
 * says what it is in one word, where an agent names its kind and how it is
 * reached: it is the author of an app's updates, and nobody asks it anything.
 */
export function ConnectionBadge({ className }: { className?: string }) {
    return (
        <Badge className={cn('self-center truncate', className)}>
            Connection
        </Badge>
    )
}

/** The label a member row carries after the name: an agent's kind, a connection's one word, nothing for a person. */
export function MemberKindBadge({ member }: { member: Pick<spaces.Member, 'kind' | 'agentKind' | 'agentConnection'> }) {
    if (member.kind !== 'agent') return null
    return isConnectionMember(member) ? <ConnectionBadge /> : <AgentBadge agentKind={member.agentKind} agentConnection={member.agentConnection} />
}

/** Someone from outside the org who posted in a public space (harbor spec §5 Public spaces, 2026-12-25). */
export function VisitorBadge() {
    return <Badge className="self-center">Visitor</Badge>
}

/** The label for an author known only by id, looked up in the roster: an agent's kind, or that they are a visitor. */
export function AgentMark({ id }: { id: string }) {
    const member = useSpaceProfiles().byId.get(id)
    if (member?.visitor) return <VisitorBadge />
    return member?.kind === 'agent' ? <MemberKindBadge member={member} /> : null
}

/**
 * An agent's kind in the corner of its avatar: the official mark, or a
 * generic one. On every avatar of every size, so an agent looks the same
 * wherever it appears (Ramnique, 2026-10-01); it shrinks with the avatar.
 */
function KindCorner({ kind, size }: { kind: string | undefined; size: 'sm' | 'md' | 'lg' | 'xl' }) {
    const logo = kindInfo(kind).logo
    const dims =
        size === 'sm' ? 'size-2.5 -right-0.5 -bottom-0.5 rounded-2xs ring-1'
        : size === 'md' ? 'size-3 -right-1 -bottom-1 rounded-xs ring-2'
        : size === 'lg' ? 'size-3.5 -right-1 -bottom-1 rounded-xs ring-2'
        : 'size-4 -right-1 -bottom-1 rounded-xs ring-2'
    return (
        <span aria-hidden className={cn('absolute flex items-center justify-center overflow-hidden bg-background ring-background', dims)}>
            {logo ? (
                <>
                    <img src={logo.light} alt="" className="size-full dark:hidden" />
                    <img src={logo.dark} alt="" className="hidden size-full dark:block" />
                </>
            ) : (
                <Bot className="size-[85%] text-muted-foreground" />
            )}
        </span>
    )
}

export function MemberAvatar({ id, name, size = 'md', agent, agentKind, className, orgId, avatarUrl, online, availability }: {
    id: string
    name: string
    size?: 'sm' | 'md' | 'lg' | 'xl'
    /** Overrides the roster lookup, for surfaces that hold the Member row. */
    agent?: boolean
    agentKind?: string
    className?: string
    orgId?: string
    avatarUrl?: string
    online?: boolean
    availability?: spaces.Member['availability']
}) {
    const { byId } = useSpaceProfiles()
    const now = useAvailabilityClock()
    const prefs = availability ?? byId.get(id)?.availability
    const paused = notificationsPaused(prefs, now)
    // Manual away is already resolved by the server (2026-11-11, shared status).
    const active = online
    const refs = useSpaceRefs()
    const photo = useProfileImage(orgId ?? refs?.orgId, avatarUrl ?? byId.get(id)?.avatarUrl)
    const [failedPhoto, setFailedPhoto] = useState<string>()
    const inRoster = useAgent(id)
    const connectionApp = useConnectionApp(orgId ?? refs?.orgId, id)
    const round = agent ?? inRoster !== undefined
    // Stream dialect: people are near-square tiles; circles stay reserved for AI.
    const dims = size === 'sm' ? 'size-5 rounded-xs text-2xs'
        : size === 'lg' ? 'size-8 rounded-sm text-sm'
        : size === 'xl' ? 'size-9 rounded-md text-sm'
        : 'size-7 rounded-sm text-xs'
    const hasPhoto = !!photo && failedPhoto !== photo
    // An agent without a photo is its huddle orb, everywhere a member shows (2026-12-10, Gagan in rowboat:
    // "the orb profile for agents should appear everywhere"); its kind corner stays, so which agent it is
    // still reads at a glance.
    const face = round && !hasPhoto ? <OrbFace id={id} name={name} title={name} className={cn(dims, className, 'rounded-full')} /> : (
        <span
            title={name}
            className={cn('inline-flex shrink-0 items-center justify-center font-semibold leading-none select-none', dims, avatarColorClass(id), className, round && 'rounded-full')}
        >
            {hasPhoto ? <img src={photo} alt="" className="size-full rounded-[inherit] object-cover" onError={() => setFailedPhoto(photo)} /> : initials(name)}
        </span>
    )
    // A connection's member is its app (harbor spec §8 Space connections, 2026-11-28): the app's logo where this
    // session has read the space's connections, a plug otherwise. No kind corner and no presence dot, since it is
    // neither an agent nor ever away.
    if (agentKind === CONNECTION_KIND || isConnectionMember(inRoster)) {
        // A Slack mirror's member (harbor spec §8 Slack channels, 2026-12-10) has no space connection to take a logo from: it is Slack's.
        if (isSlackMember(inRoster)) return <SlackLogo title={name} className={cn(dims, className)} />
        return <ConnectionLogo app={connectionApp} title={name} className={cn(dims, className)} />
    }
    if (!round && online === undefined && !paused) return face
    return (
        <span className="relative inline-flex shrink-0">
            {face}
            {round && <KindCorner kind={agentKind ?? inRoster?.agentKind} size={size} />}
            {online !== undefined && <span role="img" aria-label={active ? "Online" : "Away"} title={active ? "Online" : "Away"} className={cn(
                'absolute -right-0.5 rounded-full ring-2 ring-background', active ? 'bg-success' : 'border border-muted-foreground bg-background',
                size === 'sm' ? 'size-1.5' : 'size-2',
                round ? '-top-0.5' : '-bottom-0.5',
            )} />}
            {/* Exception (kit/badge): the avatar's corner mark for paused notifications, sized to the avatar like its presence dot. */}
            {paused && <span role="img" aria-label="Notifications paused" title="Notifications paused" className="absolute -right-1 -top-1 rounded-xs bg-background px-0.5 text-2xs text-muted-foreground">z</span>}
        </span>
    )
}

export function MemberStatus({ member, full = false }: { member?: spaces.Member; full?: boolean }) {
    const now = useAvailabilityClock()
    const status = currentStatus(member?.availability, now)
    return status ? <span className="ml-1.5 shrink-0" title={status.text} aria-label={status.text}>{status.emoji || '💬'}{full ? ` ${status.text}` : ''}</span> : null
}

// Shared profile panel for names, mentions, and directory entries (2026-10-22).
export function MemberProfilePopover({ id, children }: { id: string; children: ReactNode }) {
    const names = useMemberNames()
    const { byId, here, selfId } = useSpaceProfiles()
    const refs = useSpaceRefs()
    const nav = useSpaceNav()
    const [open, setOpen] = useState(false)
    const member = byId.get(id)
    const name = member?.displayName ?? names.get(id) ?? id
    const [editing, setEditing] = useState(false)
    const peopleOnline = usePeopleOnline(refs?.orgId ?? '')
    // A connection's member only posts what its app sends (harbor spec §8 Space connections, 2026-11-28):
    // it is never here or away, and Harbor refuses a DM with it or a mention of it.
    const connection = isConnectionMember(member)
    const connectionApp = useConnectionApp(refs?.orgId, id)
    const isHere = connection ? false : member?.kind === 'agent' ? here.has(id) : peopleOnline.has(id)
    // Someone else's personal agent answers its owner only (2026-10-30): no Mention or Message for it.
    const reachable = !connection && !member?.visitor && (!member || !isOthersPersonalAgent(member, selfId ?? undefined))
    const copyId = () => {
        void navigator.clipboard.writeText(id).then(
            () => toast.success('Member id copied'),
            () => toast.error('Could not copy'),
        )
    }
    // The token, never the name: the composer's seed path parses it into a pill.
    const mention = () => {
        setOpen(false)
        requestComposeInsert(`${mentionToken({ kind: 'member', id, label: name })} `)
    }
    // The DM with them — the org creates it on first use (the pane navigates).
    const message = refs && nav?.onOpenDirect ? () => {
        setOpen(false)
        nav.onOpenDirect?.(refs.orgId, id)
    } : null
    return (
        <><Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>{children}</SheetTrigger>
            <SheetContent className="w-full overflow-y-auto p-6 sm:max-w-sm">
                <SheetTitle>Profile</SheetTitle><SheetDescription className="sr-only">Member details and actions</SheetDescription>
                <div className="flex flex-col items-start gap-5 border-b border-border pb-5">
                    <span className="relative shrink-0">
                        <MemberAvatar id={id} name={name} size="xl" className="size-32 rounded-xl text-5xl" />
                        {/* An agent's corner holds its kind: its online dot sits at the top instead. */}
                        {isHere && (
                            <span className={cn('absolute -right-0.5 size-2.5 rounded-full bg-success ring-2 ring-popover', member?.kind === 'agent' ? '-top-0.5' : '-bottom-0.5')} />
                        )}
                    </span>
                    <div className="min-w-0 w-full space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="break-words text-3xl font-semibold">{name}</span>
                            {id === selfId && <span className="shrink-0 text-sm text-muted-foreground">(you)</span>}
                            {member && <MemberKindBadge member={member} />}
                            {member?.role === 'admin' && (
                                <Badge className="uppercase tracking-wide">admin</Badge>
                            )}
                            {/* Someone from outside the team (harbor spec §4 Guests, 2026-12-10): said wherever a profile opens. */}
                            {member?.visitor ? <VisitorBadge /> : member?.guest && (
                                <Badge className="uppercase tracking-wide">guest</Badge>
                            )}
                        </div>
                        <MemberStatus member={member} full />
                        {member?.title && <p className="break-words text-base text-muted-foreground">{member.title}</p>}
                        {/* An agent's personality, readable by everyone (2026-10-29). */}
                        {member?.kind === 'agent' && member.instructions && (
                            <details className="group text-sm">
                                <summary className="cursor-pointer select-none text-muted-foreground hover:text-foreground">Personality</summary>
                                <p className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap break-words leading-relaxed text-foreground">{member.instructions}</p>
                            </details>
                        )}
                        {connection ? (
                            // A Slack mirror's member posts for the channel's people who have not connected Slack (harbor spec §8 Slack channels, 2026-12-10).
                            <p className="text-sm text-muted-foreground">{isSlackMember(member) ? 'Posts messages from the Slack channel. It takes no requests.' : `Posts updates from ${connectionApp?.name ?? 'a connected app'}. It takes no requests.`}</p>
                        ) : member?.visitor ? (
                            <p className="text-sm text-muted-foreground">Not in the organization. They can only use its public spaces.</p>
                        ) : (
                            <>
                                {member?.role === 'member' && !member.guest && <p className="text-sm text-muted-foreground">Member</p>}
                                <div className={cn('text-sm', isHere ? 'text-success' : 'text-muted-foreground')}>
                                    {isHere ? (member?.kind === 'agent' ? 'Here now' : 'Online') : 'Away'}
                                </div>
                            </>
                        )}
                    </div>
                </div>
                <div className="flex flex-col gap-2 text-base">
                    {id === selfId && refs && member?.kind !== 'agent' && <Button type="button" variant="outline" size="lg" className="justify-start" onClick={() => { setOpen(false); setEditing(true) }}>Edit profile</Button>}
                    {id !== selfId && reachable && message && (
                        <RowButton
                            type="button"
                            onClick={message}
                            title="Open your direct message with them"
                            className="flex items-center gap-2 px-3 py-2"
                        >
                            <MessageSquare className="size-4 shrink-0" />
                            <span className="truncate">Message</span>
                        </RowButton>
                    )}
                    {id !== selfId && reachable && (
                        <RowButton
                            type="button"
                            onClick={mention}
                            title="Insert an @-mention into the composer"
                            className="flex items-center gap-2 px-3 py-2"
                        >
                            <AtSign className="size-4 shrink-0" />
                            <span className="truncate">Mention</span>
                        </RowButton>
                    )}
                    {refs && (
                        <RowButton
                            type="button"
                            onClick={() => void copySpacesLink(memberUrl(refs.orgAddress, id))}
                            className="flex items-center gap-2 px-3 py-2"
                        >
                            <LinkIcon className="size-4 shrink-0" /> Copy member link
                        </RowButton>
                    )}
                    <RowButton
                        type="button"
                        onClick={copyId}
                        title="Copy member id"
                        className="flex items-center gap-2 px-3 py-2"
                    >
                        <Copy className="size-4 shrink-0" />
                        <span className="truncate font-mono">{id}</span>
                    </RowButton>
                </div>
                <MemberAdminActions member={member} onAct={() => setOpen(false)} />
            </SheetContent>
        </Sheet>
        {editing && refs && <EditProfile orgId={refs.orgId} onClose={() => setEditing(false)} />}
        </>
    )
}

export function OrgMonogram({ org, size = 'md', className }: {
    /** With an id, the org's logo replaces the monogram once it loads (2026-12-07). */
    org: { id?: string; name: string; address: string }
    size?: 'sm' | 'md' | 'xl'
    className?: string
}) {
    const logo = useOrgLogo(org.id)
    const dims = size === 'sm' ? 'size-4 text-2xs rounded-xs'
        : size === 'xl' ? 'size-14 text-2xl rounded-2xl'
        : 'size-6 text-2xs rounded-md'
    if (logo) return <img src={logo} alt="" title={org.address} className={cn('inline-block shrink-0 object-cover', dims, className)} />
    return (
        <span
            title={org.address}
            className={cn('inline-flex shrink-0 items-center justify-center bg-foreground text-background font-bold leading-none select-none', dims, className)}
        >
            {orgMonogram(org)}
        </span>
    )
}

export function AvatarStack({ members, max = 5 }: { members: spaces.Member[]; max?: number }) {
    const shown = members.slice(0, max)
    return (
        <div className="flex items-center -space-x-1.5">
            {shown.map((m) => (
                <MemberAvatar key={m.id} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} className="ring-2 ring-background" />
            ))}
            {members.length > max && (
                /* Exception (kit/badge): a face pile's overflow, drawn as one of its avatars. */
                <span className="inline-flex size-7 items-center justify-center rounded-sm bg-muted text-2xs font-medium text-muted-foreground ring-2 ring-background">
                    +{members.length - max}
                </span>
            )}
        </div>
    )
}

/**
 * A single-line label that truncates, with a quick tooltip carrying the full
 * text — but only when the text is actually clipped, so rows that fit stay
 * silent on hover. `detail` adds a muted second line (e.g. a blob's size).
 */
export function ClippedText({ text, detail, className, side = 'right' }: {
    text: string
    detail?: string | null
    className?: string
    side?: 'top' | 'right' | 'bottom' | 'left'
}) {
    const ref = useRef<HTMLSpanElement | null>(null)
    const [open, setOpen] = useState(false)
    const clipped = () => !!ref.current && ref.current.scrollWidth > ref.current.clientWidth
    return (
        <Tooltip open={open} onOpenChange={(next) => setOpen(next && (clipped() || !!detail))} delayDuration={300}>
            <TooltipTrigger asChild>
                <span ref={ref} className={cn('min-w-0 truncate', className)}>{text}</span>
            </TooltipTrigger>
            <TooltipContent side={side} align="start" sideOffset={6} className="max-w-[320px] text-left text-wrap break-words">
                <div className="font-medium">{text}</div>
                {detail && <div className="opacity-70">{detail}</div>}
            </TooltipContent>
        </Tooltip>
    )
}
