import { SlackImportDialog } from './spaces/slack-import-preview'
import { canInvite, useOrgSettings } from '@/hooks/use-org-settings'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Archive, Bell, Bot, ChevronDown, ChevronRight, CornerDownRight, Hash, House, LogIn, MoreHorizontal, Settings, Pencil, Plus, RotateCw, UserPlus, Lock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button, IconButton, RowButton, TextButton } from '@/components/kit/button'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/kit/sidebar'
import {
    ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger,
} from '@/components/kit/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Input } from '@/components/kit/input'
import { Tabs, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { type SpaceSelection } from '@/components/spaces-view'
import { openHome, openSelfDirect, useSpaceFeed, useSpaceNames, useSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { threadRows } from '@/components/spaces/space-threads-view'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { resolveMentions } from '@/lib/spaces-presentation'
import { prefetchStream, spaceLastActivityAt, useSpacesUnreadCounts, useStream } from '@/hooks/use-space-chat'
import { NO_BADGE, streamBadge, threadBadge, useReadStateVersion, useUnfollowedThreads, type SpaceBadge } from '@/lib/spaces-read-state'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { MemberStatus, MemberAvatar } from '@/components/spaces/atoms'
import { NewDirectDialog } from '@/components/spaces/new-direct-dialog'
import { InviteDialog } from '@/components/spaces/invite-dialog'
import { directAvatarId, isSelfDirect, isSelfDirectUnsupported, markSelfDirectUnsupported, selfDirectFailureMessage, selfDirectRefused, spaceDisplayName } from '@/lib/spaces-direct'
import { prefetchMembers, useOrgRoster, useSelfDisplayName, usePeopleOnline } from '@/hooks/use-space-members'
import { isSpaceExpanded, setSpaceExpanded, useSpaceExpansionVersion } from '@/lib/spaces-expansion'
import type { RailSelection } from '@/lib/spaces-selection'
import { toast } from '@/components/kit/toast'
import { hasUnread, unreadThreadCount, useMyThreads } from '@/lib/spaces-my-threads'
import { NewSpaceDialog } from '@/components/spaces/new-space-dialog'
import { RailSessions } from '@/components/spaces/rail-sessions'
import { NewSessionDialog } from '@/components/spaces/new-session-dialog'
import { useRailSessions, useSessionsTabEnabled } from '@/lib/spaces-session-mute'
import { useThreadsPreference } from '@/hooks/use-threads-view-memory'
import { ExperimentsRow } from '@/components/spaces/experiments'
import { useHomeRowEnabled } from '@/lib/spaces-experiments'



/**
 * What a row tells the rail's off-screen pills (OffscreenUnreads): a mention
 * (anything for you, or any unread in a DM), plain unread, or nothing. The open
 * row shows no badge, so it counts for nothing either.
 */
function railUnread(badge: SpaceBadge, active: boolean, direct = false): 'mention' | 'unread' | undefined {
    if (active || badge.unread <= 0) return undefined
    return direct || badge.forYou > 0 ? 'mention' : 'unread'
}

/** Agent chats listed in the rail before "View all" (2026-12-01). */
const AGENTS_SHOWN = 5

/**
 * The chat list (spec §10, 2026-11-09, sections since the evening's design
 * pass): New space leads as the one primary action, Activity sits above
 * (one row for Activity and Threads since 2026-12-18), and the chats come in three sections — Spaces first, then Agents,
 * then People — spaces by name, chats newest activity first — each ending in its own "new" row.
 * Your personal link is pinned to the foot; the host adds your account row
 * under it (SpaceRail's `account`).
 */
function ChatList({ org, activeSpace, unread, onOpenSpace, onOpenSettings, onOpenBrowse, onOpenThread, onOpenSpaceThreads, selectedThreadId, onOpenActivity, onOpenAgents, agentsActive = false, activityActive = false, onChanged, renderDiscussions, showArchived = false, activeDiscussionCount }: {
    org: OrgWithSpaces
    /** Your threads across the org's spaces, sessions among them (2026-11-05); absent = no row. */
    activeSpace: SpaceSelection
    unread: Map<string, SpaceBadge>
    showArchived?: boolean
    activeDiscussionCount?: number
    renderDiscussions?: (spaceId: string) => ReactNode
    onOpenSpace: (orgId: string, spaceId: string) => void
    onOpenSettings?: (orgId: string, spaceId: string) => void
    /** Browse spaces (2026-12-07): the Spaces heading's one action, since the rail's own row went. */
    onOpenBrowse?: (orgId: string) => void
    /** A thread from the open space's tree (2026-12-07); absent = no tree. */
    onOpenThread?: (spaceId: string, rootMessageId: string) => void
    /** The open space's Threads page, the tree's "All threads". */
    onOpenSpaceThreads?: (spaceId: string) => void
    /** The thread open in the main pane, lit in the tree instead of its space. */
    selectedThreadId?: string
    /** Your agents (2026-10-21); absent = no Agents header row or "Add an agent". */
    onOpenAgents?: (orgId: string) => void
    agentsActive?: boolean
    onOpenActivity?: (orgId: string) => void
    activityActive?: boolean
    onChanged: () => void
}) {
    // The Activity row's number: everything for me across the org's spaces —
    // the same "for you" the space rows show, summed.
    let forYou = 0
    for (const [key, badge] of unread) if (key.startsWith(`${org.id}/`)) forYou += badge.forYou
    // The New chat sheet, opened on the screen the click meant: a group, a message, or the menu.
    const [importing, setImporting] = useState(false)
    const [creating, setCreating] = useState(false)
    const [startingSession, setStartingSession] = useState(false)
    // Rename-in-place: the row's label becomes an input.
    const [renamingId, setRenamingId] = useState<string | null>(null)
    const [renameValue, setRenameValue] = useState('')
    const [newDirectOpen, setNewDirectOpen] = useState(false)
    const [inviteOpen, setInviteOpen] = useState(false)
    // Under an admins-only invite policy (2026-10-19) a member's invite is refused, so Invite hides.
    const orgSpaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const profileRoster = useOrgRoster(org.id, orgSpaceIds)
    const peopleOnline = usePeopleOnline(org.id)
    const selfMember = profileRoster.find((m) => m.id === org.memberId)
    const selfIsAdmin = selfMember?.role === 'admin'
    // A guest is in the spaces they were invited to (harbor spec §4 Guests, 2026-12-10): Harbor
    // refuses them browsing, a new space and an invite, so the rail offers none of the three.
    const selfIsGuest = selfMember?.guest === true
    const mayInvite = canInvite(useOrgSettings(org.id), selfIsAdmin) && !selfIsGuest
    // A dead OAuth session shows as a gentle "Sign in again" (org.authError, from core);
    // an unreachable org shows Retry.
    const needsSignIn = !!org.authError
    const [signingIn, setSigningIn] = useState(false)
    const signInAgain = async () => {
        setSigningIn(true)
        try {
            await window.ipc.invoke('spaces:signInOrg', { orgId: org.id })
            toast.success(`Signed back into ${org.name}`)
            onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Sign-in failed')
        } finally {
            setSigningIn(false)
        }
    }

    const renameSpace = async (spaceId: string) => {
        const name = renameValue.trim()
        setRenamingId(null)
        if (!name || name === org.spaces.find((s) => s.id === spaceId)?.name) return
        try {
            await window.ipc.invoke('spaces:renameSpace', { orgId: org.id, spaceId, name })
            onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not rename the space')
        }
    }

    // DMs: people, most recent conversation first. Warm their streams so
    // unread and recency can read the loaded tail.
    useEffect(() => {
        for (const dm of org.directs) prefetchStream(org.id, dm.id)
    }, [org.id, org.directs])
    // Your notes-to-self DM sits in the list like anyone else's, sorted by
    // activity, labelled the way conversation lists do: your name, then a quiet "you".
    // It shows before it exists — the org creates it on the first click.
    const selfDm = org.directs.find((dm) => isSelfDirect(dm, org.memberId))
    const selfRosterIds = useMemo(
        () => (selfDm ? [selfDm.id] : org.spaces.slice(0, 1).map((s) => s.id)),
        [selfDm, org.spaces],
    )
    const selfName = useSelfDisplayName(org.id, org.memberId, selfRosterIds)
        ?? (selfDm ? spaceDisplayName(org, selfDm).replace(/ \(you\)$/, '') : org.memberId)
    const [openingSelf, setOpeningSelf] = useState(false)
    const [selfUnsupported, setSelfUnsupported] = useState(() => isSelfDirectUnsupported(org.id))
    const openSelf = async () => {
        if (selfDm) return onOpenSpace(org.id, selfDm.id)
        if (openingSelf) return
        setOpeningSelf(true)
        try {
            onOpenSpace(org.id, await openSelfDirect(org.id, org.memberId))
        } catch (err) {
            if (selfDirectRefused(err)) {
                markSelfDirectUnsupported(org.id)
                setSelfUnsupported(true)
            }
            toast.error(selfDirectFailureMessage(org.name, err))
        } finally {
            setOpeningSelf(false)
        }
    }

    // Home (harbor spec §5 Home, 2026-12-24, "Home" in rowboat, Arjun): your own
    // private space, where the agent of each space you are in tells you what
    // changed and what waits on you. It is the rail's first row and not one of
    // the spaces below, and like "You" it shows before it exists. The row is an
    // experiment, off until its person turns it on (Experiments, at the rail's
    // foot); off, a Home that exists is listed with the spaces, as the private
    // space it is.
    const homeRowOn = useHomeRowEnabled()
    const home = homeRowOn ? org.spaces.find((space) => space.homeOf === org.memberId && !space.archived) : undefined
    const homeActive = !!home && activeSpace?.orgId === org.id && activeSpace.spaceId === home.id
    const homeBadge = (home && unread.get(`${org.id}/${home.id}`)) ?? NO_BADGE
    const [openingHome, setOpeningHome] = useState(false)
    const openHomeRow = async () => {
        if (home) return onOpenSpace(org.id, home.id)
        if (openingHome) return
        setOpeningHome(true)
        try {
            onOpenSpace(org.id, await openHome(org.id))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not open Home')
        } finally {
            setOpeningHome(false)
        }
    }

    // Spaces keep one place, by name (2026-12-21, "shifting sidebar channel
    // positions" in rowboat): sorted by activity, a row jumped to the top under
    // the pointer whenever someone posted. Unread is the bold row and its badge,
    // and the rail's edge says when one is out of view (OffscreenUnreads). DMs
    // stay newest first: who you talked to last is what that list answers.
    // A DM is a person or an agent (its other participant's kind, from your
    // contacts); a space is a shared one.
    type Direct = { space: OrgWithSpaces['directs'][number]; otherId: string; agent: boolean }
    const lastActivity = (space: { id: string; createdAt: string }) => spaceLastActivityAt(org.id, space.id) ?? space.createdAt
    const byActivity = <T extends { space: { id: string; createdAt: string } }>(a: T, b: T) => lastActivity(b.space).localeCompare(lastActivity(a.space))
    const groups = org.spaces.filter((space) => !space.archived && space.id !== home?.id).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const directs: Direct[] = org.directs.map((space) => {
        const otherId = directAvatarId(space, org.memberId)
        return { space, otherId, agent: (org.directKinds?.[space.id] ?? profileRoster.find((m) => m.id === otherId)?.kind) === 'agent' }
    }).sort(byActivity)
    const agentChats = directs.filter((row) => row.agent)
    // Five agents at most (2026-12-01), newest first; the rest are one "View all"
    // away. The open chat stays listed even when it is older than those five.
    const shownAgents = agentChats.filter((row, i) => i < AGENTS_SHOWN || (activeSpace?.orgId === org.id && activeSpace.spaceId === row.space.id))
    const peopleChats = directs.filter((row) => !row.agent)
    const selfShown = !selfDm

    // Archived spaces (harbor #1186, 2026-10-14) leave the list for a
    // collapsed section at its foot — still readable, out of the way.
    const archivedSpaces = org.spaces.filter((space) => space.archived)
    const [archivedOpen, setArchivedOpen] = useState(false)
    // Viewing an archived space keeps its row in sight.
    const archivedShown = archivedOpen || archivedSpaces.some((space) => activeSpace?.orgId === org.id && activeSpace.spaceId === space.id)
    const startRename = (space: OrgWithSpaces['spaces'][number]) => {
        setRenameValue(space.name)
        setRenamingId(space.id)
    }
    const spaceRow = (space: OrgWithSpaces['spaces'][number]) => {
        const active = activeSpace?.orgId === org.id && activeSpace.spaceId === space.id
        // Collapsed, the row carries the stream plus every followed
        // discussion; expanded, the discussions show their own and the
        // row keeps the stream's.
        const summed = unread.get(`${org.id}/${space.id}`) ?? NO_BADGE
        if (renamingId === space.id) {
            return <SidebarMenuItem key={space.id}>
                <div className="flex items-center gap-1 px-1 py-0.5">
                    <Input autoFocus value={renameValue} variant="inline" size="sm"
                        onChange={(event) => setRenameValue(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') void renameSpace(space.id)
                            if (event.key === 'Escape') setRenamingId(null)
                        }} onBlur={() => void renameSpace(space.id)} />
                </div>
            </SidebarMenuItem>
        }
        return (
                <CollapsibleSpace key={space.id} orgId={org.id} spaceId={space.id} name={space.name}
                showArchived={showArchived} countOverride={active ? activeDiscussionCount : undefined} enabled={!!renderDiscussions}
                discussions={() => renderDiscussions?.(space.id)}
                below={active && onOpenThread && !space.archived ? <SpaceThreadTree orgId={org.id} spaceId={space.id} selfMemberId={org.memberId}
                    roster={profileRoster} selectedThreadId={selectedThreadId} onOpen={(id) => onOpenThread(space.id, id)}
                    onOpenAll={onOpenSpaceThreads ? () => onOpenSpaceThreads(space.id) : undefined} /> : undefined}>
                    {(expanded) => { const badge = expanded ? streamBadge(org.id, space.id, false) : summed; return (<>
                    <ContextMenu>
                        <ContextMenuTrigger asChild>
                            <SidebarMenuButton
                                // A thread open from the tree is the lit row; its space steps back (2026-12-07).
                                isActive={active && !selectedThreadId}
                                onClick={() => onOpenSpace(org.id, space.id)}
                                // Hover = intent: warm the cached tail + roster and
                                // start the refresh, so the click paints instantly.
                                onMouseEnter={() => {
                                    prefetchStream(org.id, space.id)
                                    prefetchMembers(org.id, space.id)
                                }}
                                // The row behind it carries the hover and the selection (CollapsibleSpace).
                                className={cn('min-w-0 flex-1 hover:bg-transparent active:bg-transparent data-[active=true]:bg-transparent', renderDiscussions && 'pl-1')}
                                data-rail-unread={railUnread(badge, active)}
                            >
                                {/* A space is a channel — # says so. */}
                                {space.visibility === 'open' ? <Hash className="size-3.5" /> : <Lock className="size-3.5" />}
                                <span className={cn('flex-1 truncate', badge.unread > 0 && !active && 'font-semibold text-foreground')}>{space.name}</span>
                                {!active && <UnreadBadge badge={badge} />}
                            </SidebarMenuButton>
                        </ContextMenuTrigger>
                        <ContextMenuContent>
                            {selfIsAdmin && onOpenSettings && <AdminSettingsItem orgId={org.id} spaceId={space.id} onOpen={onOpenSettings} context />}
                            <ContextMenuItem disabled={space.archived || space.isDefault} onClick={() => startRename(space)}>
                                <Pencil className="mr-2 size-3.5" /> Rename space
                            </ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                    {/* Spaces redesign (2026-10-21): rename was right-click only; a quiet
                        ⋯ on hover opens the same menu so it can be found. */}
                    {!space.archived && <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <IconButton size="sm" label={`Options for ${space.name}`} tooltip="Space options" className="spaces-row-more mr-1">
                                <MoreHorizontal />
                            </IconButton>
                        </DropdownMenuTrigger>
                        {/* Focus returning to the trigger would blur the rename input and commit it. */}
                        <DropdownMenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
                            {selfIsAdmin && onOpenSettings && <AdminSettingsItem orgId={org.id} spaceId={space.id} onOpen={onOpenSettings} />}
                            <DropdownMenuItem disabled={space.isDefault} onSelect={() => startRename(space)}>
                                <Pencil className="size-3.5" /> Rename space
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>}
                    </>) }}
            </CollapsibleSpace>
        )
    }
    const directRow = (row: Direct) => {
        const { space: dm, otherId } = row
        const active = activeSpace?.orgId === org.id && activeSpace.spaceId === dm.id
        const badge = unread.get(`${org.id}/${dm.id}`) ?? NO_BADGE
        const self = isSelfDirect(dm, org.memberId)
        const contact = profileRoster.find((m) => m.id === otherId)
        const label = self ? selfName : contact?.displayName ?? spaceDisplayName(org, dm)
        return (
            <SidebarMenuItem key={dm.id}>
                <SidebarMenuButton
                    isActive={active}
                    onClick={() => onOpenSpace(org.id, dm.id)}
                    onMouseEnter={() => {
                        prefetchStream(org.id, dm.id)
                        prefetchMembers(org.id, dm.id)
                    }}
                    className="spaces-rail-row"
                    data-rail-unread={railUnread(badge, active, true)}
                >
                    <MemberAvatar orgId={org.id} avatarUrl={contact?.avatarUrl} id={otherId} name={label} size="sm" online={peopleOnline.has(otherId)} availability={contact?.availability} agent={row.agent} agentKind={contact?.agentKind} />
                    <span className={cn('flex-1 truncate', badge.unread > 0 && !active && 'font-semibold text-foreground')}>
                        {label}<MemberStatus member={contact} />
                        {self && <span className="ml-1.5 font-normal text-muted-foreground">you</span>}
                    </span>
                    {!active && <UnreadBadge badge={badge} direct />}
                </SidebarMenuButton>
            </SidebarMenuItem>
        )
    }

    // A section: a plain label, and on the right, shown on hover, one quiet action.
    const sectionHead = (label: string, action?: { label: string; text: string; onClick: () => void; always?: boolean }) => (
        <div className="flex items-center gap-0.5">
            <span className="flex h-6.5 min-w-0 flex-1 items-center pl-1.5 pr-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
            {action && <TextButton variant="muted" onClick={action.onClick} aria-label={action.label} tooltip={action.label} data-always={action.always || undefined}
                className="spaces-sec-add mr-1.5 shrink-0 text-xs">
                {action.text}
            </TextButton>}
        </div>
    )
    // The row that ends each section: its own "new", in the accent, one shape for all three.
    const actionRow = (text: string, title: string, onClick: () => void) => (
        <SidebarMenuItem>
            <SidebarMenuButton onClick={onClick} className="spaces-rail-row text-primary hover:text-primary" title={title}>
                <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-md border border-dashed border-primary/60"><Plus className="size-3" /></span>
                <span className="flex-1 truncate font-medium">{text}</span>
            </SidebarMenuButton>
        </SidebarMenuItem>
    )
    const sessionsTab = useSessionsTabEnabled()
    const [savedRailTab, setRailTab] = useThreadsPreference<'channels' | 'sessions'>(`spaces:rail-tab:${org.id}`, (raw) => (raw === 'sessions' ? 'sessions' : 'channels'))
    // Off in settings (2026-12-24): Channels only, under its old heading.
    const railTab = sessionsTab ? savedRailTab : 'channels'
    const railSessions = useRailSessions(org.id).shown
    const sessionsUnread = railSessions.filter((t) => hasUnread(org.id, t)).length
    const homeRow = homeRowOn && !needsSignIn && !org.error
    const navRows = !!(homeRow || onOpenActivity || onOpenAgents || needsSignIn || org.error)
    return (
        <>
            {/* The rail starts with its navigation (2026-12-07, "clean up the sidebar" in
                rowboat): the black New space button and its "…" (New chat) went, as both
                repeat the New space and New message rows that end their sections. */}
            {/* Spaces redesign (2026-10-21): Activity is a nav row, all on one left edge. */}
            {navRows && <SidebarMenu className="gap-0.5">
                {/* A dead session or an unreachable server leads the rail, so it is seen. */}
                {needsSignIn ? (
                    <SidebarMenuItem>
                        <SidebarMenuButton onClick={() => void signInAgain()} disabled={signingIn} title={`Session expired — ${org.authError}`}
                            className="spaces-rail-row text-foreground">
                            <LogIn className="size-4 shrink-0 text-muted-foreground" />
                            <span className="flex-1 truncate">{signingIn ? 'Signing in…' : 'Sign in again'}</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                ) : org.error ? (
                    <SidebarMenuItem>
                        <SidebarMenuButton onClick={onChanged} title={org.error} className="spaces-rail-row text-foreground">
                            <RotateCw className="size-4 shrink-0 text-muted-foreground" />
                            <span className="flex-1 truncate">Retry</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                ) : null}
                {homeRow && (
                    <SidebarMenuItem>
                        <SidebarMenuButton isActive={homeActive} onClick={() => void openHomeRow()} className="spaces-rail-row"
                            title="Home: the agent of each space you are in tells you what changed and what waits on you"
                            data-rail-unread={railUnread(homeBadge, homeActive)}>
                            <House className="size-4 shrink-0 text-muted-foreground" />
                            <span className={cn('flex-1 truncate', homeBadge.unread > 0 && !homeActive && 'font-semibold text-foreground')}>Home</span>
                            {openingHome && <span className="text-sm text-muted-foreground">opening…</span>}
                            {!homeActive && <UnreadBadge badge={homeBadge} />}
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                )}
                {onOpenActivity && <ActivityRow orgId={org.id} forYou={forYou} active={activityActive} onOpen={() => onOpenActivity(org.id)} />}
                {/* The Agents page, one click from the top (2026-12-20, Arjun in rowboat): it is the chart of spaces and who reports to whom
                    now, not only a list, and its only way in was "View all" under five agent chats. That row stays, for the chats it counts. */}
                {onOpenAgents && (
                    <SidebarMenuItem>
                        <SidebarMenuButton isActive={agentsActive} onClick={() => onOpenAgents(org.id)} className="spaces-rail-row">
                            <Bot className="size-4 shrink-0 text-muted-foreground" />
                            <span className="flex-1 truncate">Agents</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                )}
                {/* No My tasks or Org chart rows (2026-12-07, Arjun's ask): both views stay, reached from task and chart-proposal cards. */}
            </SidebarMenu>}

            <section aria-label="Spaces" className="spaces-sec mt-3.5">
                {/* Channels | Sessions (2026-12-23, "my sessions" in rowboat, Arjun): the section's heading is its two tabs;
                    Browse belongs to Channels. Kept per org on this device. */}
                {!sessionsTab && sectionHead('Spaces', onOpenBrowse && !selfIsGuest ? { label: 'Browse spaces', text: 'Browse', onClick: () => onOpenBrowse(org.id), always: true } : undefined)}
                {sessionsTab && <div className="flex items-center gap-0.5">
                    <Tabs value={railTab} onValueChange={(v) => setRailTab(v as typeof railTab)} className="min-w-0 flex-1">
                        <TabsList size="sm" aria-label="Show in the sidebar" className="h-6.5 gap-3 overflow-visible border-b-0 pl-1.5 pr-1">
                            {(['channels', 'sessions'] as const).map((tab) => (
                                <TabsTrigger key={tab} value={tab}
                                    className="gap-1 py-0.5 text-xs font-semibold uppercase tracking-wide data-[state=active]:border-foreground">
                                    {tab === 'channels' ? 'Channels' : 'Sessions'}
                                    {tab === 'sessions' && sessionsUnread > 0 && <span aria-label={`${sessionsUnread} unread`} className="size-1.5 rounded-full bg-foreground" />}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </Tabs>
                    {railTab === 'channels' && onOpenBrowse && !selfIsGuest && <TextButton variant="muted" onClick={() => onOpenBrowse(org.id)} aria-label="Browse spaces" tooltip="Browse spaces" data-always
                        className="spaces-sec-add mr-1.5 shrink-0 text-xs">Browse</TextButton>}
                    {/* New session (2026-12-24, Arjun): pick the channel and the title here, without opening the channel first. */}
                    {railTab === 'sessions' && onOpenThread && <IconButton size="xs" variant="ghost" label="New session" tooltip="New session"
                        onClick={() => setStartingSession(true)} className="mr-1.5 shrink-0"><Plus /></IconButton>}
                </div>}
                {startingSession && onOpenThread && <NewSessionDialog org={org} onClose={() => setStartingSession(false)} onStarted={onOpenThread}
                    defaultSpaceId={activeSpace?.orgId === org.id ? activeSpace.spaceId : undefined} />}
                {railTab === 'sessions' && onOpenThread && <RailSessions org={org} selectedThreadId={selectedThreadId} onOpenThread={onOpenThread} onOpenSpace={(spaceId) => onOpenSpace(org.id, spaceId)} />}
                {railTab === 'channels' && <>
                <SidebarMenu className="mt-0.5 gap-0.5">
                    {groups.map((space) => spaceRow(space))}
                    {!selfIsGuest && actionRow('New space', 'A space for a project or a team: name it, add people and agents, share its link', () => setCreating(true))}
                    {archivedSpaces.length > 0 && (
                        <SidebarMenuItem>
                            <SidebarMenuButton onClick={() => setArchivedOpen((open) => !open)} aria-expanded={archivedShown}
                                className="spaces-rail-row text-muted-foreground">
                                <Archive className="size-3.5 shrink-0" />
                                <span className="flex-1 truncate">Archived ({archivedSpaces.length})</span>
                                <ChevronDown data-closed={!archivedShown || undefined} className="spaces-chev size-3.5 shrink-0" />
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    )}
                </SidebarMenu>
                {archivedSpaces.length > 0 && <RailCollapse open={archivedShown}>
                    <SidebarMenu className="gap-0.5 pt-0.5">{archivedSpaces.map((space) => spaceRow(space))}</SidebarMenu>
                </RailCollapse>}
                </>}
            </section>

            {/* Agents follow Spaces (2026-12-01, sidebar order Spaces → Agents → People): your five newest agent chats, Add an agent, then View all agents last. */}
            <section aria-label="Agents" className="spaces-sec mt-3.5">
                {sectionHead('Agents')}
                <SidebarMenu className="mt-0.5 gap-0.5">
                    {shownAgents.map(directRow)}
                    {onOpenAgents && !selfIsGuest
                        ? actionRow('Add an agent', 'Claude Code, Codex, Hermes and more — yours to bring into spaces', () => onOpenAgents(org.id))
                        : agentChats.length === 0 && <li className="px-2 py-2 text-sm text-muted-foreground">No agents yet.</li>}
                    {onOpenAgents && (
                        <SidebarMenuItem>
                            {/* The page's own row, above, is the one that shows it open: two lit rows for one page read as two places. */}
                            <SidebarMenuButton onClick={() => onOpenAgents(org.id)} aria-label="View all agents" title="View all agents"
                                className="spaces-rail-row text-muted-foreground">
                                <ChevronRight className="size-3.5 shrink-0" />
                                <span className="flex-1 truncate">View all</span>
                                {agentChats.length > shownAgents.length && <span className="text-sm tabular-nums">{agentChats.length}</span>}
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    )}
                </SidebarMenu>
            </section>

            <section aria-label="People" className="spaces-sec mt-3.5">
                {sectionHead('People')}
                <SidebarMenu className="mt-0.5 gap-0.5">
                    {peopleChats.map(directRow)}
                    {/* Not created yet: the same row, waiting for its first click. */}
                    {selfShown && (
                        <SidebarMenuItem>
                            <SidebarMenuButton
                                onClick={() => void openSelf()}
                                className={cn('spaces-rail-row', selfUnsupported && 'opacity-50')}
                                title={selfUnsupported
                                    ? 'Notes to self need a newer server'
                                    : 'Notes to self — only you (and your agents) can see this'}
                            >
                                <MemberAvatar orgId={org.id} avatarUrl={profileRoster.find((m) => m.id === org.memberId)?.avatarUrl} id={org.memberId} name={selfName} size="sm" online={peopleOnline.has(org.memberId)} availability={profileRoster.find((m) => m.id === org.memberId)?.availability} />
                                <span className="flex-1 truncate">
                                    {selfName}<MemberStatus member={profileRoster.find((m) => m.id === org.memberId)} />
                                    <span className="ml-1.5 font-normal text-muted-foreground">{openingSelf ? 'opening…' : 'you'}</span>
                                </span>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    )}
                    {actionRow('New message', 'Someone you share a space with, or one of your agents', () => setNewDirectOpen(true))}
                </SidebarMenu>
            </section>
            {/* The rail's foot, pinned: Experiments (2026-12-24), then your personal link (spec §4 Invites, 2026-11-09), how someone outside your groups reaches you. */}
            {!needsSignIn && !org.error && (
                <div data-rail-foot className="sticky bottom-0 mt-auto bg-[var(--rowboat-floating-bg,var(--ground-soft))] pb-1 pt-3" title={`You are ${org.memberId}`}>
                    <SidebarMenu className="gap-0.5">
                        <ExperimentsRow />
                        {mayInvite && <SidebarMenuItem>
                            <SidebarMenuButton onClick={() => setInviteOpen(true)} title={`Invite people to ${org.name}`} className="spaces-rail-row text-muted-foreground">
                                <UserPlus className="size-4 shrink-0" />
                                <span className="flex-1 truncate">Invite people</span>
                            </SidebarMenuButton>
                        </SidebarMenuItem>}
                    </SidebarMenu>
                </div>
            )}
            <NewSpaceDialog org={org} open={creating} onOpenChange={setCreating} selfIsAdmin={selfIsAdmin} onImport={() => setImporting(true)}
                onCreated={(space) => { onChanged(); onOpenSpace(org.id, space.id) }} />
            {selfIsAdmin && <SlackImportDialog orgId={org.id} open={importing} onOpenChange={setImporting} onOpenSpace={onOpenSpace} />}
            <NewDirectDialog org={org} open={newDirectOpen} onOpenChange={setNewDirectOpen} onOpened={onOpenSpace} />
            <InviteDialog org={org} open={inviteOpen} onOpenChange={setInviteOpen} selfIsAdmin={selfIsAdmin} />
        </>
    )
}

// Spaces redesign (2026-10-21): each rail section remembers whether it is open,
// across launches; every section starts open.
/**
 * Activity (2026-12-18, Arjun in rowboat: "Activity and threads, just be a
 * single section"): one row for what is new for you and every thread you are
 * in. It was two rows, Activity and Threads (2026-11-05), listing mostly the
 * same conversations since Activity became one row per conversation
 * (2026-12-17). Its page is one list of both. The figure is what is
 * for you; with nothing for you, the threads with replies you haven't read.
 */
function ActivityRow({ orgId, forYou, active, onOpen }: { orgId: string; forYou: number; active: boolean; onOpen: () => void }) {
    const { threads } = useMyThreads(orgId)
    useReadStateVersion()
    const unreadThreads = unreadThreadCount(orgId, threads)
    return <SidebarMenuItem>
        <SidebarMenuButton isActive={active} onClick={onOpen} className="spaces-rail-row">
            <Bell className="size-4 shrink-0 text-muted-foreground" />
            <span className={cn('flex-1 truncate', (forYou > 0 || unreadThreads > 0) && !active && 'font-semibold text-foreground')}>Activity</span>
            {!active && <UnreadBadge badge={{ unread: Math.max(forYou, unreadThreads), forYou }} />}
        </SidebarMenuButton>
    </SidebarMenuItem>
}

function RailCollapse({ id, open, children }: { id?: string, open: boolean, children: ReactNode }) {
    return <div id={id} data-open={open} inert={!open} className="spaces-collapse">
        <div>{children}</div>
    </div>
}

/** The Spaces rail's navigation: the server-level rows, then the chat list; nested discussions are optional for legacy consumers. */
export function ServerSpaceNavigation({ org, spaceId, onOpenSpace, onOpenSettings, onOpenBrowse, onOpenThread, onOpenSpaceThreads, selectedThreadId, onOpenActivity, onOpenAgents, agentsActive = false, activityActive = false, onOpenDiscussion, renderActiveDiscussions, activeDiscussionCount = 0, showArchived = false, showDiscussions = true }: {
    org: OrgWithSpaces
    spaceId: string
    onOpenSpace: (orgId: string, spaceId: string) => void
    onOpenSettings?: (orgId: string, spaceId: string) => void
    onOpenBrowse?: (orgId: string) => void
    browseActive?: boolean
    /** The open space's threads, in the rail under it (2026-12-07). */
    onOpenThread?: (spaceId: string, rootMessageId: string) => void
    onOpenSpaceThreads?: (spaceId: string) => void
    selectedThreadId?: string
    /** Every agent in the org (2026-10-21); absent = no row. */
    onOpenAgents?: (orgId: string) => void
    agentsActive?: boolean
    onOpenActivity?: (orgId: string) => void
    activityActive?: boolean
    onOpenDiscussion?: (spaceId: string, selection: RailSelection) => void
    renderActiveDiscussions?: (limit: number) => ReactNode
    activeDiscussionCount?: number
    showDiscussions?: boolean
    showArchived?: boolean
}) {
    const { refresh } = useSpacesOrgs()
    const unread = useSpacesUnreadCounts()
    // A hair between rows (gap-0.5 on each list), so a hovered row's highlight never touches the selected one's.
    // A column that fills its scroller, so the Invite row can sit at the foot.
    return <div className="spaces-rail-nav flex min-h-full flex-1 flex-col">
        <ChatList org={org} activeSpace={{ orgId: org.id, spaceId }} unread={unread} showArchived={showArchived} activeDiscussionCount={activeDiscussionCount}
            onOpenSpace={onOpenSpace} onOpenSettings={onOpenSettings} onOpenBrowse={onOpenBrowse} onOpenThread={onOpenThread} onOpenSpaceThreads={onOpenSpaceThreads} selectedThreadId={selectedThreadId} onOpenActivity={onOpenActivity} onOpenAgents={onOpenAgents} agentsActive={agentsActive} activityActive={activityActive} onChanged={() => void refresh()}
            renderDiscussions={showDiscussions && renderActiveDiscussions ? (id) => <SpaceDiscussions orgId={org.id} spaceId={id}
                active={id === spaceId} activeCount={activeDiscussionCount} showArchived={showArchived} renderActive={renderActiveDiscussions}
                onSelect={(selection) => onOpenDiscussion?.(id, selection)} /> : undefined} />
    </div>
}

function SpaceDiscussions({ orgId, spaceId, active, activeCount, renderActive, onSelect, showArchived }: {
    orgId: string
    spaceId: string
    active: boolean
    activeCount: number
    showArchived: boolean
    renderActive: (limit: number) => ReactNode
    onSelect: (selection: RailSelection) => void
}) {
    const feed = useSpaceFeed(orgId, spaceId)
    useReadStateVersion() // each discussion row reads its own badge
    const foldKey = `spaces:discussionsExpanded:${orgId}/${spaceId}`
    const [showAll, setShowAll] = useState(() => sessionStorage.getItem(foldKey) === 'true')
    const topics = feed.topics.filter((topic) => showArchived || !topic.archived).sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))
    const count = active ? activeCount : topics.length
    return <div className="ml-3 border-l border-border pl-1">
        {active ? renderActive(showAll ? Infinity : 3) : (showAll ? topics : topics.slice(0, 3)).map((topic) => {
            // Followed discussions only: one you are not in never bolds or counts.
            const badge = threadBadge(orgId, spaceId, topic.rootMessageId, false)
            return <RowButton key={topic.id} onClick={() => onSelect({ kind: 'thread', rootMessageId: topic.rootMessageId })}
                title={topic.title} className={cn('flex h-8 items-center gap-2 px-2 text-sm', topic.archived && 'opacity-60')}>
                <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" />
                <span className={cn('min-w-0 flex-1 truncate', badge.unread > 0 && 'font-semibold')}>{topic.title}</span>
                <UnreadBadge badge={badge} />
            </RowButton>
        })}
        {count > 3 && <Button variant="ghost" size="sm" onClick={() => setShowAll((value) => { sessionStorage.setItem(foldKey, String(!value)); return !value })}>
            {showAll ? 'Show less' : 'View all'}
        </Button>}
    </div>
}

/** Threads listed under the open space before "All threads" (2026-12-07). */
const TREE_THREADS = 5

/**
 * The open space's threads in the rail (2026-12-07, "threads in the primary
 * navigation" in rowboat): its five most active, Zulip's topic list under a
 * channel. They are the Threads page's own rows (named discussions and
 * loaded roots with replies), each with the rail's badge, which counts only
 * threads you follow. The one open in the main pane stays listed even when
 * older. "All threads" is that space's Threads page.
 */
function SpaceThreadTree({ orgId, spaceId, selfMemberId, roster, selectedThreadId, onOpen, onOpenAll }: {
    orgId: string
    spaceId: string
    selfMemberId: string
    roster: readonly { id: string; displayName: string }[]
    selectedThreadId?: string
    onOpen: (rootMessageId: string) => void
    onOpenAll?: () => void
}) {
    const feed = useSpaceFeed(orgId, spaceId)
    const stream = useStream(orgId, spaceId)
    const spaceNames = useSpaceNames(orgId)
    useReadStateVersion() // each row reads its own badge
    const names = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])
    // Inline, a reply's root may sit before the loaded window: the page's folded roots count too.
    const roots = useMemo(() => [...stream.messages, ...stream.threadRoots.values()], [stream.messages, stream.threadRoots])
    // Unfollowed threads are out of my world (2026-12-07): not listed, unless it is the one open.
    const unfollowed = useUnfollowedThreads(orgId, spaceId)
    const allRows = useMemo(() => threadRows(feed.topics, roots, [], 'all', false, selfMemberId), [feed.topics, roots, selfMemberId])
    const rows = useMemo(() => allRows.filter((row) => !unfollowed.has(row.rootMessageId)), [allRows, unfollowed])
    if (rows.length === 0) return null
    const shown = rows.slice(0, TREE_THREADS)
    const selected = selectedThreadId && !shown.some((row) => row.rootMessageId === selectedThreadId) ? allRows.find((row) => row.rootMessageId === selectedThreadId) : undefined
    if (selected) shown.push(selected)
    return <div className="spaces-thread-tree">
        {shown.map((row) => {
            // Topic, then session, then first line: the title bar's order (2026-12-08, "topic names in sidebar" in rowboat).
            const label = resolveMentions(threadTitleOf(row.topic, row.root), names, spaceNames)
            const badge = threadBadge(orgId, spaceId, row.rootMessageId, false)
            const on = row.rootMessageId === selectedThreadId
            return <RowButton key={row.rootMessageId} title={label} data-active={on || undefined} aria-current={on ? 'page' : undefined}
                data-unfollowed={unfollowed.has(row.rootMessageId) || undefined}
                selected={on}
                onClick={() => onOpen(row.rootMessageId)}
                // Full ink, not muted (2026-12-07, "the thread titles are also faint" in rowboat): unread bolds.
                // The space's own size (2026-12-07, "same size as space name" in rowboat).
                className={cn('flex h-8 items-center gap-2 px-2 text-base', on ? 'text-foreground' : 'text-foreground')}>
                <span className={cn('min-w-0 flex-1 truncate', badge.unread > 0 && !on && 'font-semibold text-foreground')}>{label}</span>
                {!on && <UnreadBadge badge={badge} />}
            </RowButton>
        })}
        {onOpenAll && <TextButton variant="muted" onClick={onOpenAll} className="mx-2 my-1 self-start text-sm">All threads</TextButton>}
    </div>
}

function CollapsibleSpace({ orgId, spaceId, name, showArchived, countOverride, discussions, children, below, enabled = true }: {
    enabled?: boolean
    /** Drawn under the row, whatever the expansion: the open space's thread tree (2026-12-07). */
    below?: ReactNode
    orgId: string
    spaceId: string
    name: string
    showArchived: boolean
    countOverride?: number
    discussions: () => ReactNode
    /** The row itself; told whether its discussions are showing, so its badge can step back to the stream's share. */
    children: (expanded: boolean) => ReactNode
}) {
    const feed = useSpaceFeed(orgId, spaceId)
    // Shared with the rail's expand-all / collapse-all, so one click can move every row.
    useSpaceExpansionVersion()
    const expanded = enabled && isSpaceExpanded(orgId, spaceId)
    const count = !enabled ? 0 : countOverride ?? feed.topics.filter((topic) => showArchived || !topic.archived).length
    // The highlight spans the whole row, arrow gutter included (2026-10-21), so it
    // lines up with the full-width rows above (Browse spaces, Agents). Without
    // discussions there is no gutter (spaces redesign, 2026-10-21): one left edge.
    return <SidebarMenuItem>
        <div className="spaces-row spaces-rail-row flex items-center rounded-md hover:bg-accent has-[[data-active=true]]:bg-sidebar-accent">
            {count > 0 ? <IconButton size="sm" label={`${expanded ? 'Collapse' : 'Expand'} #${name}`} aria-expanded={expanded}
                onClick={() => setSpaceExpanded(orgId, spaceId, !expanded)}>
                <ChevronRight className={cn('size-3.5', expanded && 'rotate-90')} />
            </IconButton> : enabled ? <span className="w-6 shrink-0" /> : null}
            {children(expanded)}
        </div>
        {count > 0 && expanded && discussions()}
        {below}
    </SidebarMenuItem>
}

function AdminSettingsItem({ orgId, spaceId, onOpen, context = false }: {
    orgId: string; spaceId: string; onOpen: (orgId: string, spaceId: string) => void; context?: boolean
}) {
    const Item = context ? ContextMenuItem : DropdownMenuItem
    return <Item onSelect={() => onOpen(orgId, spaceId)}><Settings className="size-3.5" />Space settings</Item>
}
