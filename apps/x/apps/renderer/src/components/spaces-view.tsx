import { SpaceSettings } from '@/components/spaces/space-settings'
import { SpacesSkeleton } from '@/components/spaces/spaces-skeleton'
import { MemberDirectory } from '@/components/spaces/member-directory'
import { invokeSpace } from '@/lib/spaces-invoke'
import { HUDDLES, LOCAL_RUNTIME } from '@/lib/feature-flags'
import { canActInSpace, SpaceAccessProvider, useSpaceAccess } from '@/lib/spaces-access'
import { SpaceBrowser } from '@/components/spaces/space-browser'
import '@/styles/spaces.css'
import '@/styles/spaces-header.css'
import { ThreadResizeHandle, THREAD_DEFAULT_WIDTH, THREAD_MIN_WIDTH, THREAD_DIVIDER_WIDTH, STREAM_MIN_WIDTH } from '@/components/spaces/thread-resize-handle'
import { getViewerType } from '@/lib/file-types'
import { isTodoListPath, NEW_TODO_LIST_CONTENT } from '@/lib/todo-list'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { SecondaryRailPeek } from '@/components/secondary-rail'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { Archive, Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Columns2, Copy, FileText, FolderOpen, Hash, Headphones, Link as LinkIcon, Lock, MessagesSquare, PanelLeftClose, PanelLeftOpen, PenTool, Rows3, Settings, UserPlus, Users } from 'lucide-react'
import { spaces } from '@x/shared'
import { SpacesNavGroup } from '@/components/spaces/nav-history'
import { Button, IconButton, RowButton, TextButton } from '@/components/kit/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { MemberAvatar } from '@/components/spaces/atoms'
import { openServerDialog } from '@/lib/server-dialog'
import { type OrgView } from '@/lib/spaces-navigation'
import { AgentsView } from '@/components/spaces/agents-view'
import { BookmarksPanel } from '@/components/spaces/bookmarks'
import { FileColumn, TrashDialog, UploadFilesDialog } from '@/components/spaces/files-tab'
import { GeneralStream } from '@/components/spaces/general-stream'
import { ScheduledDialog } from '@/components/spaces/scheduled-dialog'
import { MANAGER_NAME, buildManagerBriefing, huddleKeyterms, huddleSpaceApps, huddleTeam, huddleWindowAgents } from '@/lib/huddle-briefing'
import { loadSpaceConnections } from '@/hooks/use-space-connections'
import { cleanKeyterms } from '@/lib/huddle-stt'
import { AddMembersDialog } from '@/components/spaces/add-members-dialog'
import { MemberAdminProvider } from '@/components/spaces/member-admin'
import { canInvite, useOrgSettings } from '@/hooks/use-org-settings'
import { useSpaceDirectory, loadSpaceDirectory, updateDirectoryMembership } from '@/hooks/use-space-directory'
import { InviteLinkPanel } from '@/components/spaces/invite-link'
import { SpaceInvocationsProvider } from '@/components/spaces/invocation-lines'
import { useSpaceInvocations } from '@/hooks/use-space-invocations'
import { SelectionCopy } from '@/components/spaces/selection-copy'
import { ActivityView, type ActivityTarget } from '@/components/spaces/activity-view'
import { MyThreadsView } from '@/components/spaces/my-threads-view'
import { MyTasksView } from '@/components/spaces/my-tasks-view'
import { ChartView } from '@/components/spaces/chart-view'
import { SpaceTasksView } from '@/components/spaces/space-tasks-view'
import { SpaceRail } from '@/components/spaces/space-rail'
import { SpaceContentTabs } from '@/components/spaces/space-content-tabs'
import { getStreamView, setStreamView, useStreamView } from '@/lib/spaces-stream-view'
import { SpaceThreadsView } from '@/components/spaces/space-threads-view'
import { SpaceFilesView } from '@/components/spaces/space-files-view'
import { SpaceGraphView } from '@/components/spaces/space-graph-view'
import { SpacesSearchBar } from '@/components/spaces/spaces-search-bar'
import { railKey, type RailSelection } from '@/lib/spaces-selection'
import { ThreadPane } from '@/components/spaces/thread-pane'
import { loadOlderStreamMessages, STREAM_READ_KEY, useSpacePresence, useSpacesUnreadCounts, useStream } from '@/hooks/use-space-chat'
import { refreshMembers, useOrgRoster, useOrgRosters, useSpaceMembers, usePeopleOnline } from '@/hooks/use-space-members'
import { useNotifyToasts } from '@/hooks/use-notify-toasts'
import { useConnectionAppsOf } from '@/hooks/use-space-connections'
import { findSpace, refreshSpacesAccountState, refreshSpacesOrgs, useSpaceFeed, useSpaceLive, useSpaceNames, useSpacesAccountState, useSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { onServer } from '@x/shared/dist/spaces.js'
import { noteListingFromEntries } from '@/hooks/use-space-boards'
import { directAvatarId, directLabel, isDeparted, isSelfDirect, memberLabel } from '@/lib/spaces-direct'
import { requestJump } from '@/lib/spaces-jump'
import { chord } from '@/lib/shortcut'
import { SpaceMembersProvider, SpaceProfilesProvider } from '@/components/spaces/member-text'
import { AttachmentColumn, SpaceAssetsProvider, SpaceNavProvider, SpaceRefsProvider } from '@/components/spaces/space-markdown'
import { artifactsForThread, threadTitleOf } from '@/lib/spaces-conventions'
import { isBlobAppUrl, isUnreadChange, resolveMentions } from '@/lib/spaces-presentation'
import { getSpaceReadState, markStreamRead, markThreadRead, useStreamReadOffset } from '@/lib/spaces-read-state'
import { toast } from '@/components/kit/toast'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { cn } from '@/lib/utils'
import * as analytics from '@/lib/analytics'
import { useSidebarShortcut } from '@/hooks/use-sidebar-shortcut'
import { Keys } from '@/components/keys'
import { SHORTCUTS } from '@/lib/shortcuts'
import { useTitlebarTabsClearance } from '@/hooks/use-titlebar-tabs-clearance'
import { LoadingState, PaneHeader, SectionTitle, Spinner } from '@/components/kit/page'
import { Reveal } from '@/components/kit/reveal'

export { OrgMonogram } from '@/components/spaces/atoms'

// Spaces — two columns, derived from what is open. A space lands on the
// chat (the stream, or a thread) full width. Opening a file or board from
// the rail puts it in a second column on the RIGHT; the chat stays on the
// left. Each column closes from its own header, and the other takes the
// width — a lone column has nothing to close into, so the chat shows no
// close then. Below SPLIT_FLOOR there is only ever one column: an open doc
// has the pane to itself, and picking anything in Chat closes it. No modes
// to choose. One edge rail carries the same sidebar on every surface. Data
// stays the v0 contract; general/topic/artifact semantics come from the
// contract with legacy fallbacks in lib/spaces-conventions.ts.

/** Which space is open (org + space) — the app-level selection the sidebar drives. */
export type SpaceSelection = {
    orgId: string
    spaceId: string
    /** An org-level surface instead of a space (spaceId is '' then): Activity, Browse, Agents. */
    view?: OrgView
} | null

/** Chat never squeezes below this beside a doc; the doc takes the rest. */
const CHAT_FLOOR = 460

/** A row in the title and people popovers: RowButton's states, the old menu row's layout and 15px muted icons (2026-12-08, kit buttons). */
const MENU_ROW = 'flex min-h-8 items-center gap-2.5 px-2.5 py-1.5 text-sm [&>svg]:size-[15px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground'

/**
 * Two columns need at least this much content width (CHAT_FLOOR of chat +
 * ~466px of document + the 10px rail edge and divider). Below it the pane
 * is single-column, full stop. Kept low on purpose — a non-maximized laptop
 * window must still get two columns; the doc-width clamp handles the
 * squeeze from here up.
 */
const SPLIT_FLOOR = 960

/** Column slide in/out duration (matches the rail's own slides). */
const COLUMN_ANIM_MS = 220
/** The divider between two columns (w-1.5). */
const DIVIDER_W = 6

/**
 * What the right column holds: a file or board by ASSET ID, or a message
 * attachment by its blob URL (app://space-blob/…). Null = closed.
 */
type DocKey = string | null

/**
 * A column in motion: `width` is what it grows to (enter) or shrinks from
 * (exit). An exiting doc keeps rendering its key until the slide is done.
 */
type ColumnAnim = { column: 'chat' | 'doc'; phase: 'enter' | 'exit'; width: number; docKey: DocKey }

/**
 * Per-space column memory for this app session: switch to another space and
 * back, and the doc column (and whether the chat sat beside it) is as you
 * left it. Not persisted — a relaunch lands on the chat, clean.
 */
const columnMemory = new Map<string, { docKey: DocKey; docIsBoard: boolean; chatOpen: boolean }>()

const isAttachmentKey = (key: string) => isBlobAppUrl(key)

// The whiteboard is heavy (the Excalidraw editor); it loads as its own chunk
// the first time a board opens, never inflating the main renderer bundle.
const WhiteboardPane = lazy(() => import('@/components/spaces/whiteboard-pane'))
// The calendar's grid library is as heavy as the board's canvas, and most visits never open the tab (2026-11-28).
const SpaceCalendarView = lazy(() => import('@/components/spaces/space-calendar-view').then((m) => ({ default: m.SpaceCalendarView })))


// ---------------------------------------------------------------------------
// Root view: the selected space (the org/space list lives in the app sidebar)
// ---------------------------------------------------------------------------

export function SpacesView({ selection, onSelect, onSwitchSpace, railSelection, onRailSelect, onOpenSession, onOpenMessage, onOpenActivity, onOpenBrowse, onOpenAgents, onOpenThreads, onOpenChart, active = true, accountMenu, searchAtTop = false, navigation }: {
    selection: SpaceSelection
    onSelect: (selection: SpaceSelection) => void
    /** Navigate to the destination and its rail together, without using the current space's selection. */
    onSwitchSpace: (orgId: string, spaceId: string, selection?: RailSelection) => void
    /** What's selected inside the space (general / a topic / a file) — part of the app's history. */
    railSelection: RailSelection
    onRailSelect: (selection: RailSelection) => void
    onOpenSession?: (sessionId: string) => void
    /** Activity → a message: the host navigates (space or thread, landing on the row). */
    onOpenMessage?: (target: ActivityTarget) => void
    /** The org's Activity surface. */
    onOpenBrowse?: (orgId: string) => void
    /** Every agent in the org (2026-10-21). */
    onOpenAgents?: (orgId: string) => void
    /** Your threads across the org, sessions among them (2026-11-05); absent = no row. */
    onOpenThreads?: (orgId: string) => void
    /** The org chart (2026-12-01), opened from a chart proposal's card; no longer a sidebar row (2026-12-07). */
    onOpenChart?: (orgId: string) => void
    onOpenActivity?: (orgId: string) => void
    /**
     * False while the view is kept mounted but hidden (the app shows another
     * section). Gates presence and read marks — a hidden pane must not report
     * "viewing" or mark arriving messages read.
     */
    active?: boolean
    /** Your account row at the sidebar's foot, from the host (2026-11-09). */
    accountMenu?: ReactNode
    /**
     * The search bar in a strip above the rail and the space, Slack's place
     * (2026-12-10, the web app). The desktop's titlebar band holds its own
     * controls there, so it keeps the bar in the space's header.
     */
    searchAtTop?: boolean
    /**
     * ← → and the history menu, at the top bar's left beside the sidebar
     * toggle (2026-12-11, Slack's place). The web's history is the browser's;
     * the desktop draws its own ‹ › in its title bar and puts the menu there.
     */
    navigation?: { canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void }
}) {
    const { orgs, loading } = useSpacesOrgs()
    // No Rowboat session → the empty state offers the sign-in first (one
    // session, two uses): one browser trip lists every managed org.
    const account = useSpacesAccountState()
    // The sidebar is mounted once here, beside whichever content is open, so
    // its scroll and its drawer state survive a switch (2026-11-09; it used to
    // live inside the per-space pane and remount with it). Docked by default
    // (persisted), or a sliver at the edge that peeks the rail on hover.
    const railPinKey = 'spaces:railOpen'
    const [railPinned, setRailPinned] = useState(() => localStorage.getItem(railPinKey) !== '0')
    const toggleRailPin = () => {
        const pin = !railPinned
        localStorage.setItem(railPinKey, pin ? '1' : '0')
        setRailPinned(pin)
    }
    const railPeekRef = useRef<SecondaryRailPeek | null>(null)
    // The top bar's right end (2026-12-10, the web app): the open space puts its Huddle button there.
    const [topBarEnd, setTopBarEnd] = useState<HTMLDivElement | null>(null)
    const railUnread = useSpacesUnreadCounts()
    useSidebarShortcut(active, toggleRailPin)
    const [signingIn, setSigningIn] = useState(false)
    const signInRowboat = async () => {
        setSigningIn(true)
        try {
            const { orgs: signedIn } = await invokeSpace('spaces:signInRowboat', null)
            refreshSpacesAccountState()
            await refreshSpacesOrgs()
            if (signedIn.length === 0) toast.success('Signed in — no servers yet. Create one or join with an invite link.')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Sign-in failed')
        } finally {
            setSigningIn(false)
        }
    }

    // One server (2026-11-09): no selection means the server itself, so the sidebar
    // is there and an empty account lands on Start here — the web app's "/" starts
    // with no selection, and a new account has nothing to land on (found the same
    // evening: a wall that said "start a chat from the sidebar" with no sidebar).
    const selectedOrg = selection ? (orgs.find((o) => o.id === selection.orgId) ?? null) : (orgs[0] ?? null)
    const joinedSpace = selection && selectedOrg ? findSpace(selectedOrg, selection.spaceId) : undefined
    const directory = useSpaceDirectory(selectedOrg?.id ?? null, active && !!selection?.spaceId && !joinedSpace)
    const discovered = directory.entries.find(e => e.space.id === selection?.spaceId)
    const selectedSpace = joinedSpace ?? discovered?.space ?? null
    const member = !!joinedSpace || !!discovered?.joined
    const [joining, setJoining] = useState(false)
    const joinPending = useRef(false)
    const join = async () => {
        if (!selectedOrg || !selectedSpace || joinPending.current) return
        joinPending.current = true
        setJoining(true)
        try {
            const result = await invokeSpace('spaces:joinSpace', { orgId: selectedOrg.id, spaceId: selectedSpace.id })
            updateDirectoryMembership(selectedOrg.id, result.space, true)
            refreshMembers(selectedOrg.id, result.space.id, { force: true })
            await refreshSpacesOrgs()
            void loadSpaceDirectory(selectedOrg.id)
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not join this space')
        } finally {
            joinPending.current = false
            setJoining(false)
        }
    }

    // No (valid) selection: land on the first space there is. An org-level
    // surface (Activity) is a valid selection with no space.
    useEffect(() => {
        if (loading) return
        if (selectedOrg && selectedSpace) return
        if (selectedOrg && (selection?.view || selection?.spaceId)) return
        const first = selectedOrg ?? orgs.find((o) => o.spaces.length > 0 || o.directs.length > 0)
        const space = first?.spaces[0] ?? first?.directs[0]
        if (first && space) {
            if (!selection || selection.orgId !== first.id || selection.spaceId !== space.id) onSelect({ orgId: first.id, spaceId: space.id })
        } else if (selection && !selectedOrg) {
            onSelect(null)
        }
    }, [loading, orgs, selection, selectedOrg, selectedSpace, onSelect])

    // A mention, DM or followed reply while the app is in front of you is a card
    // in the corner (notify-toast.tsx, 2026-12-10); quiet for the place already open.
    const rosterOrgs = useMemo(() => orgs.map((o) => ({ id: o.id, spaceIds: [...o.spaces, ...o.directs].map((sp) => sp.id) })), [orgs])
    const rosterLists = useOrgRosters(rosterOrgs)
    const rosters = useMemo(() => new Map([...rosterLists].map(([id, list]) => [id, new Map(list.map((m) => [m.id, m]))])), [rosterLists])
    useNotifyToasts({
        place: active && selectedOrg && selectedSpace ? { orgId: selectedOrg.id, spaceId: selectedSpace.id, rail: railSelection } : null,
        rosters,
        onOpen: onOpenMessage,
    })

    // The screen's own shape, pulsing, until the server answers (2026-11-09).
    if (loading) return <SpacesSkeleton topBar={searchAtTop} />

    if (selectedOrg) {

        // The warm canvas (2026-12-07, "warm grey" in rowboat): the rail sits on it and
        // the conversation is one white sheet inset on it (spaces.css).
        const openFromSearch = (spaceId: string, rail?: RailSelection) => {
            if (selectedSpace && spaceId === selectedSpace.id) onRailSelect(rail ?? { kind: 'general' })
            else onSwitchSpace(selectedOrg.id, spaceId, rail)
        }
        return <div className="spaces-surface spaces-canvas flex min-h-0 flex-1 flex-col">
            {searchAtTop && (
                <div className="spaces-topbar grid shrink-0 items-center">
                    {/* The sidebar's one toggle, always here (2026-12-10, "search" in rowboat), so neither
                        the rail nor the space's header draws its own: click docks or tucks the rail, hover
                        previews it while tucked, and a dot says something in it is unread. */}
                    <div className="flex items-center gap-1">
                        <Tooltip delayDuration={500}>
                            <TooltipTrigger asChild>
                                <IconButton
                                    type="button"
                                    label={railPinned ? 'Hide sidebar' : 'Show sidebar'}
                                    onClick={() => { railPeekRef.current?.leave(); toggleRailPin() }}
                                    onMouseEnter={() => { if (!railPinned) railPeekRef.current?.enter() }}
                                    onMouseLeave={() => railPeekRef.current?.leave()}
                                    className="relative"
                                >
                                    {railPinned ? <PanelLeftClose /> : <PanelLeftOpen />}
                                    {!railPinned && [...railUnread].some(([key, badge]) => key.startsWith(`${selectedOrg.id}/`) && badge.unread > 0)
                                        && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-foreground" />}
                                </IconButton>
                            </TooltipTrigger>
                            {/* To the right: below, it would cover the rail it previews. */}
                            <TooltipContent side="right" sideOffset={6} className="flex items-center gap-2">
                                {railPinned ? 'Hide sidebar' : 'Show sidebar'} <Keys keys={SHORTCUTS.toggleSidebar} tone="dark" />
                            </TooltipContent>
                        </Tooltip>
                        {navigation && (
                            <SpacesNavGroup
                                {...navigation}
                                org={selectedOrg}
                                current={selectedSpace ? { spaceId: selectedSpace.id, rail: railSelection } : undefined}
                                onOpen={openFromSearch}
                            />
                        )}
                    </div>
                    <SpacesSearchBar org={selectedOrg} spaceId={selectedSpace?.id} active={active} onOpen={openFromSearch} className="spaces-topbar-search" />
                    <div ref={setTopBarEnd} className="spaces-topbar-end flex items-center gap-1" />
                </div>
            )}
            <div className="flex min-h-0 flex-1">
            <SpaceRail
                org={selectedOrg}
                onOpenBrowse={onOpenBrowse}
                spaceId={selectedSpace?.id ?? ''}
                onOpenSpace={(orgId, spaceId) => {
                    // The open space's own row: back to its stream.
                    if (selectedSpace && orgId === selectedOrg.id && spaceId === selectedSpace.id) onRailSelect({ kind: 'general' })
                    else onSwitchSpace(orgId, spaceId)
                }}
                onOpenSettings={(orgId, spaceId) => onSwitchSpace(orgId, spaceId, { kind: 'settings' })}
                // The open space's threads in the rail (2026-12-07): one opens alone in the
                // main pane; "All threads" is the space's Threads page.
                onOpenThread={(spaceId, rootMessageId) => {
                    if (selectedSpace && spaceId === selectedSpace.id) onRailSelect({ kind: 'thread', rootMessageId, focus: true })
                    else onSwitchSpace(selectedOrg.id, spaceId, { kind: 'thread', rootMessageId, focus: true })
                }}
                onOpenSpaceThreads={(spaceId) => {
                    if (selectedSpace && spaceId === selectedSpace.id) onRailSelect({ kind: 'discussions' })
                    else onSwitchSpace(selectedOrg.id, spaceId, { kind: 'discussions' })
                }}
                selectedThreadId={selectedSpace && railSelection.kind === 'thread' && railSelection.focus ? railSelection.rootMessageId : undefined}
                onOpenThreads={onOpenThreads} threadsActive={selection?.view === 'threads'}
                onOpenAgents={onOpenAgents} agentsActive={selection?.view === 'agents'}
                onOpenActivity={onOpenActivity} activityActive={selection?.view === 'activity'}
                open={railPinned}
                onTogglePin={toggleRailPin}
                peekRef={railPeekRef}
                account={accountMenu}
                // In a space the header's "Show sidebar" button is the way back; the server pages keep the edge sliver.
                // With a top bar its toggle is the way back everywhere, and the rail draws none of its own.
                edgeless={searchAtTop || !!selectedSpace}
                toggle={!searchAtTop}
            />
            <div className="spaces-sheet flex min-w-0 min-h-0 flex-1 flex-col">
            {/* A failed refresh keeps the last listing and says so here; the store retries on its own (2026-11-19). */}
            {selectedOrg.reconnecting && (
                <div role="status" title={selectedOrg.reconnecting} className="flex shrink-0 items-center justify-center gap-2 border-b bg-muted/60 px-4 py-1.5 text-sm text-muted-foreground">
                    <Spinner size="xs" /> Reconnecting…
                </div>
            )}
            {selectedSpace ? (
                <SpaceAccessProvider orgId={selectedOrg.id} space={selectedSpace} member={member} joining={joining} join={() => void join()}>
                <SpacePane
                    key={`${selectedOrg.id}/${selectedSpace.id}`}
                    headerSearch={!searchAtTop}
                    topBarEnd={searchAtTop ? topBarEnd : null}
                    org={selectedOrg}
                    space={selectedSpace}
                    selection={railSelection}
                    onSelect={onRailSelect}
                    onSwitchSpace={onSwitchSpace}
                    onOpenSession={onOpenSession}
                    onOpenChart={onOpenChart ? () => onOpenChart(selectedOrg.id) : undefined}
                    railOpen={railPinned}
                    onToggleRail={toggleRailPin}
                    railPeekRef={railPeekRef}
                    active={active && railSelection.kind !== 'settings'}
                />
                </SpaceAccessProvider>
            ) : selection?.spaceId ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-base text-muted-foreground">
                    <p>{!directory.loaded ? 'Loading space…' : directory.error ?? 'This space is unavailable or you do not have access.'}</p>
                    {directory.error && <Button variant="outline" onClick={() => void loadSpaceDirectory(selectedOrg.id)}>Retry</Button>}
                    <Button variant="outline" onClick={() => onOpenBrowse?.(selectedOrg.id)}>Browse spaces</Button>
                </div>
            ) : selection?.view === 'browse' ? (
                <SpaceBrowser orgId={selectedOrg.id} active={active} onOpenSpace={onSwitchSpace} />
            ) : selection?.view === 'agents' ? (
                <AgentsView key={selectedOrg.id} org={selectedOrg} />
            ) : selection?.view === 'threads' ? (
                <MyThreadsView key={selectedOrg.id} org={selectedOrg} active={active}
                    onOpenThread={(spaceId, rootMessageId) => onSwitchSpace(selectedOrg.id, spaceId, { kind: 'thread', rootMessageId })} />
            ) : selection?.view === 'tasks' ? (
                <MyTasksView key={selectedOrg.id} org={selectedOrg} active={active}
                    onOpenTask={(spaceId, taskId) => onSwitchSpace(selectedOrg.id, spaceId, { kind: 'tasks', taskId })}
                    onOpenSpaceTasks={(spaceId) => onSwitchSpace(selectedOrg.id, spaceId, { kind: 'tasks' })} />
            ) : selection?.view === 'chart' ? (
                <ChartView key={selectedOrg.id} org={selectedOrg} active={active}
                    onOpenSpace={(spaceId, rail) => onSwitchSpace(selectedOrg.id, spaceId, rail)}
                    onOpenAgents={onOpenAgents ? () => onOpenAgents(selectedOrg.id) : undefined} />
            ) : selection?.view === 'activity' && onOpenMessage ? (
                <ActivityView org={selectedOrg} active={active} onOpenMessage={onOpenMessage} />
            ) : (
                <div className="flex flex-1 items-center justify-center p-8 text-base text-muted-foreground">
                    {selectedOrg.error ? 'This server is unreachable. Retry or sign in from the server options.' : <Button variant="outline" onClick={() => onOpenBrowse?.(selectedOrg.id)}>Browse spaces</Button>}
                </div>
            )}
            </div>
            </div>
        </div>
    }

    return (
        <div className="flex-1 flex items-center justify-center p-8">
            <div className="max-w-sm text-center">
                <div className="mx-auto mb-3 flex size-10 items-center justify-center rounded-xl bg-muted">
                    <FolderOpen className="size-5 text-muted-foreground" />
                </div>
                {/* No server record at all: signed out, or the server never answered. */}
                <SectionTitle size="sm">Spaces</SectionTitle>
                <p className="mt-1 text-base text-muted-foreground">
                    Where you and your agents work with other people: direct messages, and spaces for whatever you are working on.
                </p>
                <div className="mt-4 flex flex-col items-center gap-2">
                    {account && !account.hasSession ? (
                        <Button size="sm" onClick={() => void signInRowboat()} disabled={signingIn}>
                            {signingIn ? <Spinner size="md" className="mr-1" /> : null} Sign in with Rowboat
                        </Button>
                    ) : (
                        <Button size="sm" onClick={() => void refreshSpacesOrgs()}>Retry</Button>
                    )}
                    <Button type="button" variant="ghost" size="sm" onClick={() => openServerDialog({ kind: 'join' })}>
                        Have an invite link, or your own server?
                    </Button>
                </div>
            </div>
        </div>
    )
}

// ---------------------------------------------------------------------------
// One space: header across the top, then the space rail | the selected thing
// ---------------------------------------------------------------------------

function SpacePane({ org, space, selection, onSelect, onSwitchSpace, onOpenSession, onOpenChart, active = true, railOpen, onToggleRail, railPeekRef, headerSearch = true, topBarEnd = null }: {
    org: OrgWithSpaces
    /**
     * The search bar sits in this header (the desktop) rather than above the
     * view (the web). Without it the tabs centre on the header (2026-12-10);
     * the desktop's centre is its titlebar's Spaces | Local tabs.
     */
    headerSearch?: boolean
    /** The top bar's right end, where Huddle goes when there is a top bar (the web, 2026-12-10). */
    topBarEnd?: HTMLElement | null
    space: spaces.Space
    /** The sidebar, hoisted to SpacesView (2026-11-09): docked or tucked away, its lock, and its hover peek — for the header's "Show sidebar" button. */
    railOpen: boolean
    onToggleRail: () => void
    railPeekRef: RefObject<SecondaryRailPeek | null>
    selection: RailSelection
    onSelect: (selection: RailSelection) => void
    /** The quick switcher can land on another space entirely. */
    onSwitchSpace: (orgId: string, spaceId: string, selection?: RailSelection) => void
    onOpenSession?: (sessionId: string) => void
    /** The org chart, where a chart proposal's card is reviewed (2026-12-01). */
    onOpenChart?: () => void
    /** False while the Spaces view is kept mounted but hidden. */
    active?: boolean
}) {
    const { member, writable, archived, join, joining } = useSpaceAccess()
    const [entries, setEntries] = useState<spaces.SpacesAssetEntry[]>([])
    const [filesLoaded, setFilesLoaded] = useState(false)
    const [filesError, setFilesError] = useState<string | null>(null)
    // 2026-11-03: Threads uses the stream's side-pane layout and keeps its list in place.
    const threadsListOpen = selection.kind === 'discussions'
    // Files and the graph each take the whole pane; the stream stays mounted behind them.
    const collectionOpen = selection.kind === 'files' || selection.kind === 'graph' || selection.kind === 'calendar' || selection.kind === 'tasks'
    const entryById = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries])
    // The org listing (module store): resolves a canonical link's org address
    // + space to an org this install is in.
    const { orgs } = useSpacesOrgs()
    // Local-only empty folders: folders are key prefixes, so an empty one has
    // nothing to store — it lives here until its first file lands (then the
    // real entries carry it and it's pruned), or until removed.
    const [draftFolders, setDraftFolders] = useState<string[]>([])
    const [refreshTick, setRefreshTick] = useState(0)
    /** Bumped by file changes only: the file list, an open file and its history refetch on it. */
    const [filesTick, setFilesTick] = useState(0)
    const [, setFolding] = useState(false)

    const feed = useSpaceFeed(org.id, space.id)
    const stream = useStream(org.id, space.id)
    const presence = useSpacePresence(org.id, space.id, org.memberId, member || active)
    const readOffset = useStreamReadOffset(org.id, space.id)
    // The roster comes from the module store (cached, hydrated in render) so
    // names resolve in the same first frame as the stream's cached tail.
    // `members` is THIS space's roster — membership: header avatars, invites,
    // presence. Names and profiles reach past it to the whole org (this
    // roster winning on identity), so a chip for someone mentioned from
    // another space still reads as a person here.
    const members = useSpaceMembers(org.id, space.id)
    // A connected app's posts carry its logo (harbor spec §8 Space connections, 2026-11-28): the space's
    // connections are read once it has a connection member, for every member and not only an admin in settings.
    useConnectionAppsOf(org.id, space.id, members)
    // Agent invocations (Harbor spec §8): the lines under messages that invoked an agent.
    const invocationsByMessage = useSpaceInvocations(org.id, space.id)
    const orgSpaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const orgRoster = useOrgRoster(org.id, orgSpaceIds)
    const profiles = useMemo(() => {
        const byId = new Map(orgRoster.map((m) => [m.id, m]))
        for (const m of members) byId.set(m.id, m)
        return [...byId.values()]
    }, [orgRoster, members])
    // A deleted account keeps its name on what it wrote, marked (2026-10-13).
    const memberNames = useMemo(() => new Map(profiles.map((m) => [m.id, memberLabel(m)])), [profiles])
    const selfIsAdmin = profiles.find((m) => m.id === org.memberId)?.role === 'admin'
    const spaceNames = useSpaceNames(org.id)
    // A direct message is this same pane with a two-person roster: named by
    // the other person, no invites.
    const isDirect = space.kind === 'direct'
    const isSelf = isSelfDirect(space, org.memberId)
    const directOtherId = directAvatarId(space, org.memberId)
    const spaceTitle = isDirect ? directLabel(space, members, org.memberId) : space.name

    // The artifacts rail: open by default when a thread has artifacts, collapsed
    // when it has none; a per-thread pin remembers a manual toggle.
    const [railPins, setRailPins] = useState<ReadonlyMap<string, boolean>>(new Map())

    useEffect(() => {
        let cancelled = false
        // The roster store fetches on its own mount; live activity keeps it
        // fresh (below, throttled inside — one refetch per burst).
        void invokeSpace('spaces:listAssets', { orgId: org.id, spaceId: space.id })
            .then((assetsRes) => {
                if (cancelled) return
                setEntries(assetsRes.entries)
                setFilesLoaded(true)
                setFilesError(null)
                // The listing store (the @ menus, open-board context) reads this listing too.
                noteListingFromEntries(org.id, space.id, assetsRes.entries)
            })
            .catch((error) => {
                if (cancelled) return
                setFilesLoaded(true)
                setFilesError(error instanceof Error ? error.message : 'Could not load files')
            })
        return () => {
            cancelled = true
        }
    }, [org.id, space.id, filesTick])

    // A draft folder is done the moment a real file lives under it.
    useEffect(() => {
        setDraftFolders((prev) => {
            const next = prev.filter((f) => !entries.some((e) => e.path.startsWith(`${f}/`)))
            return next.length === prev.length ? prev : next
        })
    }, [entries])
    const addFolder = (path: string) => {
        const cleaned = path.split('/').filter((s) => s && s !== '.' && s !== '..').join('/')
        if (!cleaned) return
        setDraftFolders((prev) =>
            prev.includes(cleaned) || entries.some((e) => e.path.startsWith(`${cleaned}/`)) ? prev : [...prev, cleaned])
    }
    const removeFolder = (path: string) =>
        setDraftFolders((prev) => prev.filter((f) => f !== path && !f.startsWith(`${path}/`)))

    useSpaceLive(member || active ? org.id : null, member || active ? space.id : null, (frame) => {
        // Any durable event refreshes the graph, and a (re)subscribe refreshes
        // everything, since events published while a socket was dead may have
        // no replay to arrive by. Files refetch only on a file change
        // (2026-12-08); the thread pane listens for its own thread.
        if (frame.kind === 'event' && frame.event.type === 'membership') refreshMembers(org.id, space.id, { force: true })
        if (frame.kind !== 'event' && frame.kind !== 'subscribed') return
        refreshMembers(org.id, space.id)
        setRefreshTick((t) => t + 1)
        if (frame.kind === 'subscribed' || frame.event.type === 'change') setFilesTick((t) => t + 1)
    })

    const invite = async () => {
        if (!canActInSpace(org.id, space.id)) return
        try {
            const result = await invokeSpace('spaces:createInvite', { orgId: org.id, spaceIds: [space.id] })
            await navigator.clipboard.writeText(result.link)
            analytics.spacesInviteLinkCopied()
            toast.success('Invite link copied to clipboard')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not create an invite')
        }
    }

    // The scheduled sends/reminders list (⋯ menu).
    const [scheduledOpen, setScheduledOpen] = useState(false)
    // Huddles (2026-11-24, docs/huddles.md): the desktop, and the browsers that can hold one (2026-12-01).
    // Since 2026-11-25 the huddle runs in its own window: this hands it the space, your agents
    // here, and each one's briefing from what this window has loaded.
    const openHuddle = async () => {
        // The Space's apps its agents may use go in each briefing (2026-12-03); a slow or failed read leaves them out.
        const listed = await Promise.race([
            loadSpaceConnections(org.id, space.id).catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ])
        const agents = huddleWindowAgents({ members, selfMemberId: org.memberId, roots: stream.messages, label: memberLabel, departed: isDeparted, spaceApps: huddleSpaceApps(listed?.connections) })
        if (agents.length === 0) {
            toast('Add an agent to this space to huddle with it')
            return
        }
        // The manager (exp/huddle-manager): offered when there is a team of cloud agents to manage.
        const team = huddleTeam({ members, selfMemberId: org.memberId, label: memberLabel, departed: isDeparted })
        const manager = team.length > 0 ? { name: MANAGER_NAME, team, briefing: buildManagerBriefing({ team, roots: stream.messages, spaceApps: huddleSpaceApps(listed?.connections) }) } : undefined
        void window.ipc.invoke('huddle:open', { orgId: org.id, selfMemberId: org.memberId, spaceId: space.id, spaceName: spaceTitle, agents, ...(manager ? { manager } : {}), keyterms: cleanKeyterms(huddleKeyterms({ agents: [...agents, ...team, { name: MANAGER_NAME }], members, roots: stream.messages, spaceName: spaceTitle, departed: isDeparted })) })
            .catch(() => toast.error('Couldn’t open the huddle'))
    }

    const markAllRead = () => {
        // Everything: the stream up to head (or the newest loaded root, if
        // that is further), and every followed thread up to its newest reply.
        const state = getSpaceReadState(org.id, space.id)
        const newest = stream.messages.reduce((max, m) => (!m.pending && !m.failed && m.offset > max ? m.offset : max), 0)
        markStreamRead(org.id, space.id, Math.max(state?.head ?? 0, newest))
        for (const [root, t] of state?.threads ?? []) if (t.following) markThreadRead(org.id, space.id, root, t.lastReplyOffset)
    }

    // Files (by id) changed by someone else since the read mark. Boards are
    // excluded: their saves are throttled snapshots, not reading material —
    // the boards rail is their surface, not the files tree.
    const unreadAssetIds = useMemo(
        () => new Set(feed.changeSets.filter((c) => member && isUnreadChange(c, readOffset, org.memberId) && !spaces.isWhiteboardPath(c.assetPath)).map((c) => c.assetId)),
        [feed.changeSets, readOffset, org.memberId, member],
    )

    // ------------------------------------------------------------------
    // Columns. The chat (stream or thread) sits on the left; an open file or
    // board on the right. `docKey` = what the right column holds (null =
    // closed); `chatOpen` = whether the left one is showing beside it. What
    // renders is derived below — two columns only when both are open AND
    // the pane is wide enough.
    // ------------------------------------------------------------------
    const memoryKey = `${org.id}/${space.id}`
    const [docKey, setDocKey] = useState<DocKey>(() => {
        if (selection.kind === 'file' || selection.kind === 'whiteboard') return selection.assetId
        if (selection.kind === 'attachment') return selection.src
        return columnMemory.get(memoryKey)?.docKey ?? null
    })
    // Whether the remembered key is a board — known synchronously, so a
    // remembered board never mounts as a file column while the listing loads.
    const [docIsBoard, setDocIsBoard] = useState<boolean>(() => selection.kind === 'whiteboard' || (columnMemory.get(memoryKey)?.docIsBoard ?? false))
    const [chatOpen, setChatOpen] = useState(() => selection.kind === 'attachment' || (columnMemory.get(memoryKey)?.chatOpen ?? true))
    useEffect(() => {
        columnMemory.set(memoryKey, { docKey, docIsBoard, chatOpen })
    }, [memoryKey, docKey, chatOpen])
    // Width of the pane (the content beside the sidebar) drives the Split floor.
    const paneRef = useRef<HTMLDivElement | null>(null)
    const [paneWidth, setPaneWidth] = useState(() => window.innerWidth)
    useEffect(() => {
        const el = paneRef.current
        if (!el) return
        const ro = new ResizeObserver(() => setPaneWidth(el.clientWidth))
        ro.observe(el)
        setPaneWidth(el.clientWidth)
        return () => ro.disconnect()
    }, [])

    // ⌘⇧B toggles the board (B for board); stable listener, the handler re-derives per render.
    // It was ⌘4 until 2026-12-10, which the Go menu gives Todo (lib/shortcuts.ts), so the
    // desktop on Windows and Linux opened Todo instead, and a browser switches to its fourth tab.
    const toggleWhiteboardRef = useRef<() => void>(() => {})
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((!e.metaKey && !e.ctrlKey) || e.altKey || !e.shiftKey) return
            if (e.key.toLowerCase() === 'b') { e.preventDefault(); toggleWhiteboardRef.current() }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [])

    // What renders. Wide: the chat shows when open, or when nothing else is;
    // the doc shows when open; both = two columns. Narrow: one column — the
    // doc if open, else the chat.
    const twoFits = paneWidth >= SPLIT_FLOOR
    const docOpen = !threadsListOpen && docKey !== null
    const showChat = threadsListOpen || (twoFits ? chatOpen || !docOpen : !docOpen)
    const showDoc = docOpen
    const split = showChat && showDoc

    // Resizable divider: drag it; the document width persists.
    const [docWidth, setDocWidth] = useState<number>(() => {
        const stored = Number(localStorage.getItem('spaces:docWidth'))
        return Number.isFinite(stored) && stored >= 480 ? stored : 600
    })
    const [resizingDoc, setResizingDoc] = useState(false)
    const dragStart = useRef<{ x: number; width: number } | null>(null)
    const startDocResize = (e: React.MouseEvent) => {
        e.preventDefault()
        dragStart.current = { x: e.clientX, width: docWidth }
        setResizingDoc(true)
        const onMove = (ev: MouseEvent) => {
            if (!dragStart.current) return
            // Doc sits on the right: dragging the divider left grows it.
            const next = dragStart.current.width + (dragStart.current.x - ev.clientX)
            const pane = paneRef.current?.clientWidth ?? window.innerWidth
            // Chat keeps its floor; rail edge + divider ≈ 34px.
            setDocWidth(Math.min(Math.max(next, 420), Math.max(420, pane - CHAT_FLOOR - 34)))
        }
        const onUp = () => {
            window.removeEventListener('mousemove', onMove)
            window.removeEventListener('mouseup', onUp)
            dragStart.current = null
            setResizingDoc(false)
            setDocWidth((w) => {
                localStorage.setItem('spaces:docWidth', String(w))
                return w
            })
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
    }
    // A persisted width from a wider window must not crush the chat side.
    const docWidthEff = Math.max(420, Math.min(docWidth, paneWidth - CHAT_FLOOR - 34))

    // ------------------------------------------------------------------
    // Column slides. When a column appears or goes, it animates its width
    // (0 ⇄ its size) while the other column stays fluid and takes up the
    // remaining width; content inside is fixed at the final width and anchored to the
    // far edge, so the doc slides in from the right and the chat from the
    // left. Detected during render (the state pattern React documents for
    // deriving from props) so the very first frame is already animating —
    // an effect would flash the settled layout once. A doc change wins over
    // a chat change in the same step: narrow, opening a doc pushes the chat
    // out with it.
    // ------------------------------------------------------------------
    const reducedMotion = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, [])
    const columnsRef = useRef<HTMLDivElement | null>(null)
    const [conversationWidth, setConversationWidth] = useState(0)
    const [threadExpanded, setThreadExpanded] = useState(() => localStorage.getItem('spaces:threadExpanded') === 'true')
    const toggleThreadExpanded = () => {
        const next = !threadExpanded
        setThreadExpanded(next)
        localStorage.setItem('spaces:threadExpanded', String(next))
    }
    const [threadWidth, setThreadWidth] = useState(() => {
        const stored = Number(localStorage.getItem('spaces:threadWidth'))
        return Number.isFinite(stored) && stored >= THREAD_MIN_WIDTH ? stored : THREAD_DEFAULT_WIDTH
    })
    const maxThreadWidth = Math.max(THREAD_MIN_WIDTH, conversationWidth - STREAM_MIN_WIDTH - THREAD_DIVIDER_WIDTH)
    const threadWidthEff = Math.min(threadWidth, maxThreadWidth)
    useEffect(() => {
        const el = columnsRef.current
        if (!el) return
        const observer = new ResizeObserver(() => setConversationWidth(el.clientWidth))
        observer.observe(el)
        setConversationWidth(el.clientWidth)
        return () => observer.disconnect()
    }, [])
    const chatRef = useRef<HTMLDivElement | null>(null)
    const docRef = useRef<HTMLElement | null>(null)
    const [layout, setLayout] = useState<{ docOpen: boolean; showChat: boolean; docKey: DocKey; anim: ColumnAnim | null }>({ docOpen, showChat, docKey, anim: null })
    if (layout.docOpen !== docOpen || layout.showChat !== showChat) {
        let anim: ColumnAnim | null = null
        if (!reducedMotion) {
            const columnsWidth = columnsRef.current?.clientWidth ?? paneWidth
            if (layout.docOpen !== docOpen) {
                anim = docOpen
                    ? { column: 'doc', phase: 'enter', width: showChat ? docWidthEff : columnsWidth, docKey }
                    // The DOM still shows the old layout mid-render: the live width is the start.
                    : { column: 'doc', phase: 'exit', width: docRef.current?.clientWidth ?? docWidthEff, docKey: layout.docKey }
            } else {
                anim = showChat
                    ? { column: 'chat', phase: 'enter', width: Math.max(0, columnsWidth - docWidthEff - DIVIDER_W), docKey }
                    : { column: 'chat', phase: 'exit', width: chatRef.current?.clientWidth ?? 0, docKey }
            }
        }
        setLayout({ docOpen, showChat, docKey, anim })
    } else if (layout.docKey !== docKey) {
        setLayout((l) => ({ ...l, docKey }))
    }
    const anim = layout.anim
    useEffect(() => {
        if (!anim) return
        const t = setTimeout(() => setLayout((l) => (l.anim === anim ? { ...l, anim: null } : l)), COLUMN_ANIM_MS)
        return () => clearTimeout(t)
    }, [anim])
    const chatAnim = anim?.column === 'chat' ? anim : null
    const docAnim = anim?.column === 'doc' ? anim : null
    // What is in the tree: the logical state, plus whatever is still sliding out
    // (or, narrow, the chat being pushed out by an entering doc).
    const docRender = threadsListOpen ? null : docKey ?? (docAnim?.phase === 'exit' ? docAnim.docKey : null)
    const chatRender = showChat || chatAnim?.phase === 'exit' || docAnim?.phase === 'enter'
    const columnStyle = (a: ColumnAnim): React.CSSProperties => ({
        ['--rb-col-w' as string]: `${a.width}px`,
        animation: `${a.phase === 'enter' ? 'rb-column-in' : 'rb-column-out'} ${COLUMN_ANIM_MS}ms cubic-bezier(0.2,0,0,1) both`,
    } as React.CSSProperties)

    // Placing a selection into the columns. Files and boards land on the
    // right; anything from Chat reopens the left — and, narrow, closes the
    // doc so the chat actually shows.
    const placeSelection = (next: RailSelection) => {
        if (next.kind === 'discussions' || next.kind === 'files' || next.kind === 'graph' || next.kind === 'calendar' || next.kind === 'tasks') return
        if (next.kind === 'file' || next.kind === 'whiteboard') {
            setDocKey(next.assetId)
            setDocIsBoard(next.kind === 'whiteboard' || spaces.isWhiteboardPath(entryById.get(next.assetId)?.path ?? ''))
        } else if (next.kind === 'attachment') {
            setChatOpen(true)
            setDocKey(next.src)
        } else {
            setChatOpen(true)
            if (!twoFits) setDocKey(null)
        }
    }

    /**
     * A brand-new file (born here, or the tree's "+ New file"): the org hands
     * back the record, the listing learns it before the refetch, the listing
     * store follows, and the caller opens it by id.
     */
    const createFile = async (input: spaces.SpacesCreateInput): Promise<spaces.SpacesAssetEntry> => {
        if (!canActInSpace(org.id, space.id)) throw new Error('Join this space to create files')
        const { asset } = await invokeSpace('spaces:createAsset', { orgId: org.id, spaceId: space.id, input })
        setEntries((prev) => {
            const next = [...prev.filter((e) => e.id !== asset.id), asset]
            noteListingFromEntries(org.id, space.id, next)
            return next
        })
        return asset
    }

    // ------------------------------------------------------------------
    // Whiteboard: a board is what the right column holds when the open asset's
    // path is whiteboards/<name>.excalidraw — reached from the rail, the
    // header button (⌘4, the most recent board; the default board is created
    // when none exists yet), an artifact link, a deep link, or history. It
    // must never render as raw JSON in the document pane.
    // ------------------------------------------------------------------
    const directWith = space.kind === 'direct' ? space.participants?.find((p) => p !== org.memberId) : undefined
    const spaceRefs = useMemo(
        () => ({ orgId: org.id, orgAddress: org.address, spaceId: space.id, ...(directWith ? { directWith } : {}) }),
        [org.id, org.address, space.id, directWith],
    )
    const isBoardKey = (key: string | null): key is string => {
        if (!key || isAttachmentKey(key)) return false
        const entry = entryById.get(key)
        // A just-created or remembered board can beat the listing: the
        // selection, or the column memory, says what it is.
        return entry ? spaces.isWhiteboardPath(entry.path) : (selection.kind === 'whiteboard' && selection.assetId === key) || (key === docKey && docIsBoard)
    }
    const boardId = isBoardKey(docRender) ? docRender : null
    const isWhiteboard = isBoardKey(docKey)
    const boards = entries.filter((e) => spaces.isWhiteboardPath(e.path) && !e.state)
    const toggleWhiteboard = () => {
        if (isWhiteboard) {
            closeDoc()
            return
        }
        analytics.spacesTabViewed('whiteboard')
        const recent = [...boards].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
        if (recent) {
            onSelect({ kind: 'whiteboard', assetId: recent.id })
            return
        }
        // No board yet: the default one is born now, then opens.
        createFile({ path: spaces.DEFAULT_WHITEBOARD_PATH, newContent: spaces.EMPTY_WHITEBOARD_CONTENT, reason: 'new whiteboard' })
            .then((asset) => select({ kind: 'whiteboard', assetId: asset.id }))
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not create the board'))
    }
    toggleWhiteboardRef.current = toggleWhiteboard
    /**
     * The rail's "+": an explicitly named board exists from the moment it is
     * created — an empty snapshot files the asset right away, so the rail
     * lists it (highlighted) before the first stroke and an untouched board
     * still survives navigating away. A taken name just opens that board.
     */
    const createBoard = (path: string) => {
        const existing = entries.find((e) => e.path === path && !e.state)
        if (existing) {
            select({ kind: 'whiteboard', assetId: existing.id })
            return
        }
        createFile({ path, newContent: spaces.EMPTY_WHITEBOARD_CONTENT, reason: 'new whiteboard' })
            .then((asset) => select({ kind: 'whiteboard', assetId: asset.id }))
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not create the board'))
    }

    const railUnread = useSpacesUnreadCounts()
    const railHasUnread = [...railUnread].some(([key, badge]) => key.startsWith(`${org.id}/`) && badge.unread > 0)

    // Selecting places the thing in its column (see placeSelection). The
    // rail stays where it is — it is a sidebar, not a flyout.
    const select = (next: RailSelection) => {
        onSelect(next)
        analytics.spacesTabViewed(next.kind === 'general' ? 'general' : (next.kind === 'file' || next.kind === 'files' || next.kind === 'attachment') ? 'files' : next.kind === 'whiteboard' ? 'whiteboard' : 'topics')
        placeSelection(next)
    }
    const openFile = (assetId: string) => select({ kind: 'file', assetId })
    // A thread anywhere in the org (sessions, 2026-11-05): here it is a
    // selection, elsewhere a switch of space that lands on the thread.
    const openThreadIn = (spaceId: string, rootMessageId: string) => {
        if (spaceId === space.id) select({ kind: 'thread', rootMessageId })
        else onSwitchSpace(org.id, spaceId, { kind: 'thread', rootMessageId })
    }
    // Replies inline (2026-10-25): a space shown inline has no threads, so an
    // open thread pane closes with the switch, and a reply link lands in the stream.
    const streamView = useStreamView(org.id, space.id)
    const setRepliesInline = (inline: boolean) => {
        setStreamView(org.id, space.id, inline ? 'inline' : 'threads')
        if (inline && selection.kind === 'thread') select({ kind: 'general' })
    }
    /**
     * The tree's "+ New file": the file is born empty at the typed path (the
     * org refuses an occupied one, so a name already in use just opens that
     * file) and opens by id, ready to edit.
     */
    const createNamedFile = (path: string) => {
        const existing = entries.find((e) => e.path === path && !e.state)
        if (existing) {
            openFile(existing.id)
            return
        }
        createFile({ path, newContent: '', reason: 'new file' })
            .then((asset) => openFile(asset.id))
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not create the file'))
    }
    /** "New todo list": born with one section, opens in the todo editor (a taken name opens that list). */
    const createTodoList = (path: string) => {
        const existing = entries.find((e) => e.path === path && !e.state)
        if (existing) {
            openFile(existing.id)
            return
        }
        createFile({ path, newContent: NEW_TODO_LIST_CONTENT, reason: 'new todo list' })
            .then((asset) => openFile(asset.id))
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not create the todo list'))
    }
    /**
     * A canonical link into another space the reader is in: the org address names the org, App does the navigation.
     * A link on the deployment's apex (2026-11-09 to 2026-11-24, protocol `onServer`) names its org by the space alone.
     */
    const resolveSpace = (orgAddress: string, spaceId: string): string | null => {
        const target = orgs.find((o) => onServer(orgAddress, o.address) && findSpace(o, spaceId))
        return target?.id ?? null
    }
    const openSpaceFile = (orgId: string, spaceId: string, assetId: string) => {
        if (orgId === org.id && spaceId === space.id) openFile(assetId)
        else onSwitchSpace(orgId, spaceId, { kind: 'file', assetId })
    }
    const resolveOrg = (orgAddress: string): string | null => orgs.find((o) => o.address === orgAddress)?.id ?? null
    /** A person link or the popover's Message action: the org creates the DM on first use, the listing learns it, then it opens. */
    const openDirect = (orgId: string, memberId: string) => {
        void invokeSpace('spaces:openDirect', { orgId, memberId })
            .then(async ({ space: dm }) => {
                await refreshSpacesOrgs()
                if (dm.id !== space.id) onSwitchSpace(orgId, dm.id)
            })
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not open the conversation'))
    }
    /** A message link: read the message to learn its thread, then land on it — here, or in the space it lives in. */
    const openMessage = (orgId: string, spaceId: string, messageId: string) => {
        void invokeSpace('spaces:getMessage', { orgId, spaceId, messageId })
            .then(({ message }) => {
                const rootId = message.threadRoot === undefined || getStreamView(orgId, spaceId) === 'inline' ? STREAM_READ_KEY : message.threadRoot
                if (orgId === org.id && spaceId === space.id) {
                    navigateToMessage(rootId, messageId, message.offset)
                    return
                }
                requestJump({ topicId: rootId, messageId, offset: message.offset })
                onSwitchSpace(orgId, spaceId, rootId === STREAM_READ_KEY ? { kind: 'general' } : { kind: 'thread', rootMessageId: rootId })
            })
            .catch((err) => toast.error(err instanceof Error ? err.message : 'Could not open the message'))
    }
    /** A space chip: this space's lands on its stream; another's opens there. */
    const openSpace = (orgId: string, spaceId: string) => {
        if (orgId === org.id && spaceId === space.id) select({ kind: 'general' })
        else onSwitchSpace(orgId, spaceId)
    }

    /** Search / pinned / saved landings: open the surface, then scroll + flash (the offset, when held, spares the pane a lookup). */
    const navigateToMessage = (rootMessageId: string, messageId: string, offset?: number) => {
        // STREAM_READ_KEY stands for the stream itself; anything else is a thread,
        // unless this space shows replies inline, where the stream holds them all.
        const toStream = rootMessageId === STREAM_READ_KEY || streamView === 'inline'
        requestJump({ topicId: toStream ? STREAM_READ_KEY : rootMessageId, messageId, ...(offset !== undefined ? { offset } : {}) })
        if (toStream) select({ kind: 'general' })
        else select({ kind: 'thread', rootMessageId })
    }

    // Selection can also change under us (history ‹ ›, deep links): place
    // whatever arrived the same way a click would.
    const selKey = railKey(selection)
    const prevSelKey = useRef(selKey)
    useEffect(() => {
        if (prevSelKey.current === selKey) return
        prevSelKey.current = selKey
        placeSelection(selection)
        // Deliberately keyed on the selection only — placeSelection reads the
        // current width when it runs; a resize must not re-place anything.
    }, [selKey])

    // A discussion's linked file opens beside it (2026-09-11). The org
    // projects the link as an asset id (even while the file is in Trash —
    // then the listing does not have it, and nothing opens). Once per visit:
    // closing the column marks the thread as dismissed until the reader
    // leaves it (closeDoc); a different file they open themselves is never
    // fought — this only fires when the selection or the link itself
    // changes, and only where two columns fit (narrow, the chat wins, as
    // everywhere). The stream copy is read first: it is the one a local
    // attach updates before the feed refetches.
    const selectedThreadRoot = selection.kind === 'thread' ? selection.rootMessageId : null
    const linkedAssetId = selectedThreadRoot
        ? (stream.topicsByRoot.get(selectedThreadRoot) ?? feed.topics.find((t) => t.rootMessageId === selectedThreadRoot))?.documentAssetId ?? null
        : null
    const linkedDocId = linkedAssetId && entryById.get(linkedAssetId)?.state !== 'deleted' && entryById.has(linkedAssetId) ? linkedAssetId : null
    const linkedDocDismissedRef = useRef<string | null>(null)
    useEffect(() => {
        // Leaving the dismissed thread — for the stream or another thread —
        // forgets the dismissal; a file opened from it keeps it.
        if (selection.kind === 'general' || (selectedThreadRoot && linkedDocDismissedRef.current !== selectedThreadRoot)) {
            linkedDocDismissedRef.current = null
        }
    }, [selection.kind, selectedThreadRoot])
    useEffect(() => {
        if (!selectedThreadRoot || !linkedDocId || !twoFits) return
        if (linkedDocDismissedRef.current === selectedThreadRoot) return
        setDocKey((open) => (open === linkedDocId ? open : linkedDocId))
        setChatOpen(true)
        // Keyed on the thread and the link — not on docKey, which the
        // reader moves freely once the column is open.
    }, [selectedThreadRoot, linkedDocId, twoFits])

    // The last closed file — the header chip reopens it beside the chat.
    const [lastDoc, setLastDoc] = useState<{ assetId: string; fromThreadRootId?: string } | null>(null)
    const lastDocEntry = lastDoc ? entryById.get(lastDoc.assetId) : undefined

    // The document in the right column (a board renders through boardId, an attachment through its URL).
    const centerAssetId = docRender && !isAttachmentKey(docRender) && !boardId ? docRender : null

    /** Open a file from inside a thread — the file view gets a crumb back to it. */
    const openFileFromThread = (rootMessageId: string) => (assetId: string) => select({ kind: 'file', assetId, fromThreadRootId: rootMessageId })


    const selfName = memberNames.get(org.memberId) ?? org.memberId

    const peopleOnline = usePeopleOnline(org.id)
    const here = members.filter(m => m.kind === 'human' && peopleOnline.has(m.id)).map(m => m.id)
    const hereSet = new Set(here)
    // The header's face pile: people before integrations, whoever is here first.
    const facepile = [...members].sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent')
        || Number(hereSet.has(b.id)) - Number(hereSet.has(a.id))).slice(0, 3)

    // The chat surface keeps its context while a file has focus: a thread
    // stays open beside the document it changed (fromThreadRootId), otherwise
    // the last chat selection sticks until the user picks another.
    const chatContextRef = useRef<string | null>(null)
    if (selection.kind === 'thread') chatContextRef.current = selection.rootMessageId
    else if (selection.kind === 'discussions') chatContextRef.current = selection.rootMessageId ?? null
    else if (selection.kind === 'general') chatContextRef.current = null
    else if ((selection.kind === 'file' || selection.kind === 'attachment') && selection.fromThreadRootId) chatContextRef.current = selection.fromThreadRootId
    const chatRootId = chatContextRef.current

    // A thread opened from the rail's tree (2026-12-07) is the main pane on its own.
    const threadFocused = selection.kind === 'thread' && !!selection.focus
    const threadBesideStream = !!chatRootId && !docOpen && !threadExpanded && !threadFocused && conversationWidth >= 840
    const selectedTopic = chatRootId ? feed.topics.find((t) => t.rootMessageId === chatRootId) : undefined
    const selectedGroups = chatRootId ? artifactsForThread(feed.changeSets, chatRootId) : []
    const artifactsRailOpen = chatRootId ? (railPins.get(chatRootId) ?? selectedGroups.length > 0) : false
    const toggleArtifactsRail = () => {
        if (!chatRootId) return
        setRailPins((prev) => new Map(prev).set(chatRootId, !artifactsRailOpen))
    }

    // Closing the right column lands on the conversation that was beside
    // it (or behind it, narrow). A closed file is remembered (lastDoc) so
    // the header chip can bring it back. Closing the left column just hides
    // it; the doc takes the width.
    function closeDoc() {
        // A board reached as a file (an artifact link) is still a board: no "Reopen" chip.
        if (selection.kind === 'file' && !isBoardKey(selection.assetId)) {
            setLastDoc({ assetId: selection.assetId, fromThreadRootId: selection.fromThreadRootId })
        }
        // Closing beside a discussion is a choice: its linked file stays
        // closed until the reader leaves and comes back.
        if (chatRootId) linkedDocDismissedRef.current = chatRootId
        setDocKey(null)
        setChatOpen(true)
        if (selection.kind === 'file' || selection.kind === 'whiteboard' || selection.kind === 'attachment') {
            onSelect(chatRootId ? { kind: 'thread', rootMessageId: chatRootId } : { kind: 'general' })
        }
    }
    const closeChat = () => setChatOpen(false)
    const reopenDoc = () => {
        if (lastDoc) select({ kind: 'file', assetId: lastDoc.assetId, fromThreadRootId: lastDoc.fromThreadRootId })
    }

    // Crumb for a file opened from a thread: the discussion's goal, else the
    // root's first line, else a generic label.
    const crumbRootId = selection.kind === 'file' ? selection.fromThreadRootId ?? null : null
    const crumbTopic = crumbRootId ? feed.topics.find((t) => t.rootMessageId === crumbRootId) : undefined
    const crumbRoot = crumbRootId ? stream.messages.find((m) => m.id === crumbRootId) ?? stream.threadRoots.get(crumbRootId) : undefined
    const crumbLabelRaw = crumbTopic || crumbRoot ? threadTitleOf(crumbTopic, crumbRoot) : crumbRootId ? 'Back to thread' : null
    const crumbLabel = crumbLabelRaw === null ? null : resolveMentions(crumbLabelRaw, memberNames, spaceNames)

    // Files picked (rail Upload button) or dropped on the tree, awaiting the
    // upload confirmation. Default to Space files; choosing a folder is optional.
    const [uploadFiles, setUploadFiles] = useState<File[] | null>(null)
    const [trashOpen, setTrashOpen] = useState(false)
    const [addMembersOpen, setAddMembersOpen] = useState(false)
    // The header's two menus each swap to a sub-view (pins, invite link) in place.
    const [titleMenuOpen, setTitleMenuOpen] = useState(false)
    // The title stops short of the desktop's centred Spaces | Local tabs (2026-11-13).
    const titleRef = useRef<HTMLButtonElement | null>(null)
    // The header's search box: the tabs measure the room it leaves them, and rest it and Huddle as icons when short (2026-12-07).
    const searchBoxRef = useRef<HTMLDivElement | null>(null)
    const [headerCompact, setHeaderCompact] = useState(false)
    useTitlebarTabsClearance(titleRef)
    const [titleMenuView, setTitleMenuView] = useState<'menu' | 'bookmarks'>('menu')
    const [peopleOpen, setPeopleOpen] = useState(false)
    const [peopleView, setPeopleView] = useState<'list' | 'invite'>('list')
    // Archive and delete are a space admin's, on a shared space (harbor #1186, #1189; spec §4 Roles, 2026-11-09).
    const canAdminSpace = selfIsAdmin && !isDirect
    // Anyone in a space invites to it (2026-11-09): no policy knob.
    const inviteSettings = useOrgSettings(org.id)
    const mayInvite = member && !isDirect && canInvite(inviteSettings, selfIsAdmin)
    const [unarchiving, setUnarchiving] = useState(false)
    const unarchive = async () => {
        setUnarchiving(true)
        try {
            await window.ipc.invoke('spaces:unarchiveSpace', { orgId: org.id, spaceId: space.id })
            await refreshSpacesOrgs()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not unarchive the space')
        } finally {
            setUnarchiving(false)
        }
    }

    const openCalendar = (entryId?: string) => select({ kind: 'calendar', ...(entryId ? { entryId } : {}) })
    // A task opens in its space's Tasks tab (2026-12-01): here it is a selection, elsewhere a switch of space that lands on the task.
    const openTask = (taskId?: string) => select({ kind: 'tasks', ...(taskId ? { taskId } : {}) })
    const openTaskIn = (ref: spaces.TaskRef) => {
        if (ref.spaceId === space.id) openTask(ref.taskId)
        else onSwitchSpace(org.id, ref.spaceId, { kind: 'tasks', taskId: ref.taskId })
    }

    if (selection.kind === 'settings' && !isDirect) return <SpaceSettings org={org} space={space} members={members} onBack={() => select({ kind: 'general' })} onShowSidebar={onToggleRail} />

    return (
        <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
        <SpaceProfilesProvider members={profiles} here={hereSet} selfId={org.memberId}>
        <MemberAdminProvider orgId={org.id} orgName={org.name} selfId={org.memberId} isAdmin={selfIsAdmin}
            space={canAdminSpace ? space : undefined} spaceMemberIds={members.map(m => m.id)}>
        <SpaceRefsProvider refs={spaceRefs}>
        <SpaceInvocationsProvider byMessage={invocationsByMessage} orgId={org.id} selfId={org.memberId} isAdmin={selfIsAdmin}>
        <SpaceAssetsProvider entries={entries}>
        <SpaceNavProvider onOpenFile={openFile} onOpenSpaceFile={openSpaceFile} onOpenSpace={openSpace} onOpenMessage={openMessage} onOpenDirect={openDirect} onOpenCalendar={openCalendar} onOpenTask={openTask} onOpenChart={onOpenChart} resolveOrg={resolveOrg} resolveSpace={resolveSpace} onOpenAttachment={(src, name) => {
            const url = new URL(src)
            url.searchParams.set('name', name)
            select({ kind: 'attachment', src: url.href, ...(chatRootId ? { fromThreadRootId: chatRootId } : {}) })
        }}>
        <div className="spaces-surface relative flex-1 min-h-0 flex flex-col">
            {!member && <div className="flex items-center justify-between gap-3 border-b border-border bg-muted px-4 py-2 text-base"><span>You’re previewing this open space</span><Button size="sm" onClick={join} disabled={joining}>{joining ? 'Joining…' : 'Join space'}</Button></div>}
            {member && archived && <div className="flex items-center justify-between gap-3 border-b border-border bg-muted px-4 py-2 text-base">
                <span className="flex items-center gap-2"><Archive className="size-3.5 shrink-0 text-muted-foreground" />This space is archived. You can read it, but nobody can post.</span>
                {canAdminSpace && <Button size="sm" variant="outline" onClick={() => void unarchive()} disabled={unarchiving}>{unarchiving ? 'Unarchiving…' : 'Unarchive'}</Button>}
            </div>}
            {/* One per pane — covers the stream and thread panes alike. */}
            {active && <SelectionCopy />}
            {/* Spaces redesign (2026-10-21): the header is the space's name (one
                menu for details, pins, admin), its three views, then search,
                people and the board. The old Invite button, bookmark icon and ⋯
                menu folded into those — every action is still one or two clicks. */}
            {/* Its sides follow the messages' gutter. */}
            <PaneHeader as="header" className="spaces-header gap-3 px-(--spaces-gutter)">
                {/* With the rail tucked away, this is the way back (2026-10-22),
                    replacing the hidden 10px edge sliver: hover previews the
                    rail, click docks it. It carries the sliver's unread dot. */}
                {!railOpen && headerSearch && <Tooltip delayDuration={500}>
                    <TooltipTrigger asChild>
                        <IconButton
                            type="button"
                            size="lg"
                            label="Show sidebar"
                            onClick={() => { railPeekRef.current?.leave(); onToggleRail() }}
                            onMouseEnter={() => railPeekRef.current?.enter()}
                            onMouseLeave={() => railPeekRef.current?.leave()}
                            className="spaces-rail-reveal relative -mr-1"
                        >
                            <PanelLeftOpen />
                            {railHasUnread && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-foreground" />}
                        </IconButton>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={6} className="flex items-center gap-2">Show sidebar <Keys keys={SHORTCUTS.toggleSidebar} tone="dark" /></TooltipContent>
                </Tooltip>}
                {/* The org shows here only while the sidebar, which names it, is hidden (2026-12-07, "do we need the org name again" in rowboat). */}
                {!railOpen && <>
                    <span className="truncate text-muted-foreground">{org.name}</span>
                    <span aria-hidden="true" className="-mx-1 shrink-0 text-ink-faint">/</span>
                </>}
                <Popover open={titleMenuOpen} onOpenChange={(open) => { setTitleMenuOpen(open); if (!open) setTitleMenuView('menu') }}>
                    <PopoverTrigger asChild>
                        <Button
                            ref={titleRef}
                            type="button"
                            variant="ghost"
                            aria-label={isDirect ? 'Conversation menu' : 'Space menu'}
                            className="group min-w-0 max-w-[320px] shrink"
                        >
                            <span className={cn('flex min-w-0 items-center', isDirect ? 'gap-1.5' : 'gap-0.5')}>
                                {isDirect
                                    ? <MemberAvatar id={directOtherId} name={spaceTitle} size="sm" />
                                    : space.visibility === 'open' ? <Hash className="size-4 shrink-0 text-muted-foreground" /> : <Lock aria-label="Private space" className="size-4 shrink-0 text-muted-foreground" />}
                                {/* Exception (kit/page): the space's name, drawn inside the Spaces header bar at chrome size. */}
                                <h1 className="truncate text-base font-semibold text-foreground">{spaceTitle}</h1>
                            </span>
                            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" sideOffset={6} className="w-[300px] p-1.5">
                        {titleMenuView === 'bookmarks' ? (
                            <div className="spaces-subview">
                                <RowButton type="button" className={cn(MENU_ROW, 'font-medium')} onClick={() => setTitleMenuView('menu')}>
                                    <ChevronLeft /> Pinned & saved
                                </RowButton>
                                <div className="spaces-menu-sep" />
                                <BookmarksPanel orgId={org.id} spaceId={space.id} streamKey={STREAM_READ_KEY} topics={feed.topics}
                                    onNavigate={navigateToMessage} onClose={() => setTitleMenuOpen(false)} />
                            </div>
                        ) : <>
                            <div className="px-2.5 pb-3 pt-2">
                                <div className={cn('flex items-center text-base font-semibold', isDirect ? 'gap-1.5' : 'gap-0.5')}>
                                    {isDirect
                                        ? <MemberAvatar id={directOtherId} name={spaceTitle} size="sm" />
                                            : space.visibility === 'open' ? <Hash className="size-3.5 text-muted-foreground" /> : <Lock aria-label="Private space" className="size-3.5 text-muted-foreground" />}
                                    <span className="truncate">{spaceTitle}</span>
                                </div>
                                <div className="mt-1 text-sm leading-relaxed text-muted-foreground">
                                    {isSelf
                                        ? `Your notes in ${org.name} — just you and your agent`
                                        : isDirect ? `A direct message in ${org.name} — just the two of you` : `${space.visibility === 'open' ? 'An open' : 'A private'} ${space.autonomous ? 'autonomous ' : ''}space in ${org.name}`}
                                    {/* Who runs an autonomous space (2026-12-02): its DRI, named for everyone, since settings are an admin's. */}
                                    {!isDirect && space.autonomous && <span data-space-dri className="block">{space.dri ? `Run by ${members.find((m) => m.id === space.dri)?.displayName ?? 'its DRI'}, its DRI` : 'Its DRI left: no agent runs it'}</span>}
                                </div>
                                <div className="mt-2 text-sm text-muted-foreground">
                                    {members.length} {members.length === 1 ? 'member' : 'members'}
                                    {here.length > 0 && ` · ${here.length} online`}
                                </div>
                            </div>
                            {canAdminSpace && <RowButton type="button" className={MENU_ROW} onClick={() => { setTitleMenuOpen(false); select({ kind: 'settings' }) }}><Settings aria-hidden="true" /> Space settings</RowButton>}
                            <div className="spaces-menu-sep" />
                            <RowButton type="button" className={MENU_ROW} onClick={() => setTitleMenuView('bookmarks')}>
                                <Bookmark /> Pinned & saved <ChevronRight className="ml-auto" />
                            </RowButton>
                            {LOCAL_RUNTIME && (
                                <RowButton type="button" className={MENU_ROW} disabled={!writable} onClick={() => { setTitleMenuOpen(false); setScheduledOpen(true) }}>
                                    <Clock /> Scheduled messages
                                </RowButton>
                            )}
                            <RowButton type="button" className={MENU_ROW} disabled={!member} onClick={() => { setTitleMenuOpen(false); markAllRead() }}>
                                <Check /> Mark all as read
                            </RowButton>
                            {/* Replies inline or in threads (2026-10-25): this space's choice, kept on this device. */}
                            <RowButton type="button" className={MENU_ROW} onClick={() => { setTitleMenuOpen(false); setRepliesInline(streamView !== 'inline') }}>
                                {streamView === 'inline' ? <><MessagesSquare /> Show replies in threads</> : <><Rows3 /> Show replies inline</>}
                            </RowButton>
                            <RowButton type="button" className={MENU_ROW} onClick={() => { setTitleMenuOpen(false); void copySpacesLink(spaces.spaceUrl(org.address, space.id)) }}>
                                <LinkIcon /> {isDirect ? 'Copy conversation link' : 'Copy space link'}
                            </RowButton>
                            {isDirect && (
                                <RowButton type="button" className={MENU_ROW} onClick={() => { setTitleMenuOpen(false); void copySpacesLink(spaces.memberUrl(org.address, directOtherId)) }}>
                                    <LinkIcon /> Copy member link
                                </RowButton>
                            )}

                            <div className="spaces-menu-sep" />
                            <div className="flex items-center gap-2 px-2.5 pb-1.5 pt-0.5 text-sm text-muted-foreground">
                                <span className="shrink-0">You are</span>
                                <span className="min-w-0 truncate rounded-xs bg-[var(--stream-you-wash)] px-[3px] py-px font-medium text-[var(--stream-you-ink)]">@{selfName}</span>
                                <CopyLine text={org.memberId} title="Copy your member id" className="font-mono text-xs" />
                            </div>
                        </>}
                    </PopoverContent>
                </Popover>

                {/* The tabs take the free room and fold into More when it runs out (2026-12-07); search shrinks to its icon partway. */}
                <SpaceContentTabs orgId={org.id} spaceId={space.id} selfMemberId={org.memberId} direct={isDirect}
                    entries={entries} unreadAssetIds={unreadAssetIds} selection={selection} onSelect={select}
                    searchRef={headerSearch ? searchBoxRef : undefined} titleRef={titleRef} onCompact={setHeaderCompact} centered={!headerSearch} />

                {headerSearch && (
                    <div ref={searchBoxRef} className="shrink-0">
                        <SpacesSearchBar org={org} spaceId={space.id} active={active}
                            onOpen={(spaceId, rail) => (spaceId === space.id ? select(rail ?? { kind: 'general' }) : onSwitchSpace(org.id, spaceId, rail))}
                            placement="header" className={cn('spaces-header-search', headerCompact && 'is-compact')} />
                    </div>
                )}

                {/* Members and invites are one control: the face pile opens the
                    roster with Invite on top (a DM's membership is fixed). */}
                <Popover open={peopleOpen} onOpenChange={(open) => { setPeopleOpen(open); if (!open) setPeopleView('list') }}>
                    <PopoverTrigger asChild>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`Members — ${members.length}${here.length > 0 ? `, ${here.length} online` : ''}`}
                            tooltip={here.length > 0 ? `${members.length} members · ${here.length} online` : `${members.length} members`}
                        >
                            <span className="spaces-facepile flex" aria-hidden="true">
                                {facepile.map((m) => <MemberAvatar key={m.id} id={m.id} name={m.displayName} size="sm" agent={m.kind === 'agent'} agentKind={m.agentKind} />)}
                            </span>
                            <span className="tabular-nums">{members.length}</span>
                            {here.length > 0 && <span aria-hidden="true" className="-ml-0.5 size-1.5 rounded-full bg-success" />}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" sideOffset={6} className={cn('max-w-[calc(100vw-24px)] p-1.5', peopleView === 'invite' ? 'w-96' : 'w-[400px]')}>
                        {peopleView === 'invite' ? (
                            <div className="spaces-subview">
                                <RowButton type="button" className={cn(MENU_ROW, 'font-medium')} onClick={() => setPeopleView('list')}>
                                    <ChevronLeft /> {`Invite to ${org.name}`}
                                </RowButton>
                                <div className="spaces-menu-sep" />
                                <div className="p-1.5"><InviteLinkPanel orgId={org.id} spaceIds={[space.id]} /></div>
                            </div>
                        ) : <>
                            <div className="flex items-baseline justify-between px-2.5 pb-2 pt-1.5">
                                <span className="text-base font-semibold">Members</span>
                                <span className="text-sm text-muted-foreground">{members.length}{here.length > 0 && ` · ${here.length} online`}</span>
                            </div>
                            {writable && !isDirect && (
                                <div className="flex flex-col gap-0.5 px-1 pb-1">
                                    {mayInvite && (
                                        <Button size="sm" className="mb-1 w-full" onClick={() => setPeopleView('invite')}>
                                            <UserPlus className="size-3.5" /> {`Invite to ${org.name}`}
                                        </Button>
                                    )}
                                    <RowButton type="button" className={MENU_ROW} onClick={() => { setPeopleOpen(false); setAddMembersOpen(true) }}>
                                        <Users /> Add people from {org.name}
                                    </RowButton>
                                    {mayInvite && (
                                        <RowButton type="button" className={MENU_ROW} onClick={() => void invite()}>
                                            <LinkIcon /> Copy invite link
                                        </RowButton>
                                    )}
                                </div>
                            )}
                            {writable && !isDirect && <div className="spaces-menu-sep" />}
                            <MemberDirectory members={members} here={hereSet} selfId={org.memberId} />
                        </>}
                    </PopoverContent>
                </Popover>
                {!docOpen && lastDocEntry && !lastDocEntry.state && (
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={reopenDoc}
                        tooltip={`Reopen ${lastDocEntry.path} beside the conversation`}
                        className="max-w-[14rem]"
                    >
                        <FileText className="size-3.5 shrink-0" />
                        <span className="truncate font-mono text-xs">{lastDocEntry.path.split('/').pop()}</span>
                        <Columns2 className="size-3.5 shrink-0" />
                    </Button>
                )}
                {/* Named on the web (2026-12-01, the user); the desktop's header stays as it is. The name
                    goes with search's when the header is short of room (2026-12-07), not below a window width.
                    With a top bar it sits at the bar's right end beside search (2026-12-10, "search" in
                    rowboat), named, since the bar has room for it. */}
                {HUDDLES && writable && !isDirect && topBarEnd && createPortal(
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="Huddle"
                        tooltip="Huddle with one of your agents"
                        onClick={() => void openHuddle()}
                    >
                        <Headphones />
                        <span>Huddle</span>
                    </Button>,
                    topBarEnd,
                )}
                {HUDDLES && writable && !isDirect && !topBarEnd && (!LOCAL_RUNTIME && !headerCompact ? (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label="Huddle"
                        data-header-huddle
                        tooltip="Huddle with one of your agents"
                        onClick={() => void openHuddle()}
                    >
                        <Headphones />
                        <span>Huddle</span>
                    </Button>
                ) : (
                    <IconButton
                        type="button"
                        size="lg"
                        label="Huddle"
                        data-header-huddle
                        tooltip="Huddle with one of your agents"
                        onClick={() => void openHuddle()}
                    >
                        <Headphones />
                    </IconButton>
                ))}
                <IconButton
                    type="button"
                    size="lg"
                    label="Whiteboard"
                    aria-pressed={isWhiteboard}
                    tooltip={isWhiteboard ? `Close the board ${chord('B', { shift: true })}` : `Whiteboard — draw together, live ${chord('B', { shift: true })}`}
                    onClick={toggleWhiteboard}
                >
                    <PenTool />
                </IconButton>
            </PaneHeader>

            <div ref={paneRef} className="flex-1 min-h-0 flex">
                <div className="flex min-w-0 min-h-0 flex-1 flex-col">
                    {/* The calendar (2026-11-28): its grid library loads when the tab first opens. */}
                    {selection.kind === 'calendar' && <Suspense fallback={<div className="flex flex-1 items-center justify-center"><Spinner size="md" className="text-muted-foreground" /></div>}>
                        <SpaceCalendarView orgId={org.id} space={space} spaceLabel={isDirect ? spaceTitle : `#${spaceTitle}`} members={members} selfMemberId={org.memberId} writable={writable}
                            {...(selection.entryId ? { entryId: selection.entryId } : {})}
                            onShown={() => select({ kind: 'calendar' })}
                            onOpenThread={(rootMessageId) => select({ kind: 'thread', rootMessageId })} />
                    </Suspense>}
                    {/* The space's tasks (2026-12-01, "pods, org charts and tasks"). An open task's thread is the pane's own
                        thread view, drawn under the task and addressed to it. */}
                    {selection.kind === 'tasks' && <SpaceTasksView orgId={org.id} space={space} spaceLabel={isDirect ? spaceTitle : `#${spaceTitle}`} members={members}
                        selfMemberId={org.memberId} selfIsAdmin={selfIsAdmin} writable={writable}
                        {...(selection.taskId ? { taskId: selection.taskId } : {})}
                        onOpenTask={openTask} onOpenTaskIn={openTaskIn}
                        renderThread={(rootMessageId, taskId) => (
                            <ThreadPane
                                key={rootMessageId}
                                org={org}
                                space={space}
                                rootMessageId={rootMessageId}
                                rootFromStream={stream.messages.find((m) => m.id === rootMessageId)}
                                topicFromStream={stream.topicsByRoot.get(rootMessageId)}
                                changeSets={feed.changeSets}
                                entries={entries}
                                presence={presence}
                                memberNames={memberNames}
                                showBack={false}
                                onBack={() => openTask()}
                                onOpenFile={openFileFromThread(rootMessageId)}
                                onOpenSession={onOpenSession}
                                artifactsRailOpen={false}
                                onToggleArtifactsRail={() => {}}
                                onOpenThread={(id) => select({ kind: 'thread', rootMessageId: id })}
                                onOpenThreadIn={openThreadIn}
                                visible={active}
                                taskId={taskId}
                            />
                        )} />}
                    {selection.kind === 'graph' && <SpaceGraphView orgId={org.id} space={space} members={members} selfId={org.memberId} admin={canAdminSpace} refreshTick={refreshTick}
                        onOpenThread={(rootMessageId) => select({ kind: 'thread', rootMessageId })} onOpenSettings={() => select({ kind: 'settings' })} />}
                    {selection.kind === 'files' && <>
                        {filesError && <div role="alert" className="flex items-center gap-3 px-5 py-2 text-sm text-destructive">
                            Could not refresh files. <TextButton type="button" variant="inherit" onClick={() => setFilesTick((tick) => tick + 1)}>Retry</TextButton>
                        </div>}
                        {!filesLoaded && <p className="px-5 py-2 text-sm text-muted-foreground">Loading files…</p>}
                        <SpaceFilesView orgId={org.id} orgAddress={org.address} spaceId={space.id} entries={entries} draftFolders={draftFolders}
                            unreadAssetIds={unreadAssetIds} selection={selection} onSelect={select} onCreateFile={createNamedFile}
                            onCreateBoard={createBoard} onCreateTodoList={createTodoList} onUploadFiles={setUploadFiles} onOpenTrash={() => setTrashOpen(true)}
                            onAddFolder={addFolder} onRemoveFolder={removeFolder} />
                    </>}
                {/* The columns. Chat on the left — the stream, or an open
                    thread beside it when there is room. The stream never
                    unmounts while the space is open — a thread, or a doc
                    taking a narrow pane, hides it (keep-alive). The doc column on
                    the right holds a file or a board. Both keep fixed tree
                    positions (the divider slot stays in the array) so going
                    one ⇄ two columns never remounts either surface. */}
                <div ref={columnsRef} className={cn('flex-1 min-w-0 min-h-0', collectionOpen ? 'hidden' : 'flex')}>
                <div
                    ref={chatRef}
                    style={chatAnim ? columnStyle(chatAnim) : undefined}
                    // Sliding: fixed at the animating width, content anchored to the
                    // right edge so it slides in from the left. Otherwise fluid.
                    className={cn('min-w-0 min-h-0', chatRender ? 'flex' : 'hidden', chatAnim ? 'shrink-0 overflow-hidden justify-end' : 'flex-1')}
                >
                <div style={chatAnim ? { width: chatAnim.width } : undefined} className={cn('flex min-w-0 min-h-0', chatAnim ? 'shrink-0' : 'flex-1')}>
                    <div className={cn('flex-1 min-w-0 min-h-0', chatRootId && !threadBesideStream ? 'hidden' : 'flex')}>
                        <div className={cn('min-w-0 min-h-0 flex-1', threadsListOpen ? 'flex' : 'hidden')}>
                            {selection.kind === 'discussions' && <SpaceThreadsView orgId={org.id} orgAddress={org.address} spaceId={space.id}
                                selfMemberId={org.memberId} topics={feed.topics} roots={stream.messages} hasMore={stream.hasMore} loadingOlder={stream.loadingOlder}
                                onLoadOlder={() => void loadOlderStreamMessages(org.id, space.id)} direct={isDirect} loaded={feed.loaded && stream.ready} memberNames={memberNames} spaceNames={spaceNames}
                                presence={presence} inline={streamView === 'inline'} selectedRootMessageId={chatRootId}
                                onOpen={(rootMessageId) => select({ kind: 'discussions', rootMessageId })} />}
                        </div>
                        <div className={cn('min-w-0 min-h-0 flex-1', threadsListOpen ? 'hidden' : 'flex')}>
                            <GeneralStream
                                org={org}
                                space={space}
                                stream={stream}
                                presence={presence}
                                memberNames={memberNames}
                                onOpenThread={(id) => select({ kind: 'thread', rootMessageId: id })}
                                onOpenThreadIn={openThreadIn}
                                openThreadId={chatRootId}
                                onOpenSession={onOpenSession}
                                onClose={split ? closeChat : undefined}
                                visible={active && !collectionOpen && !threadsListOpen && showChat && (!chatRootId || threadBesideStream)}
                                composeActive={!chatRootId}
                                showHeader={threadBesideStream || split || !!stream.error}
                                onAddPeople={() => setAddMembersOpen(true)}
                                onOpenFiles={() => select({ kind: 'files' })}
                            />
                        </div>
                    </div>
                    {threadBesideStream && (
                        <ThreadResizeHandle
                            width={threadWidthEff}
                            maxWidth={maxThreadWidth}
                            onResize={setThreadWidth}
                            onCommit={(width) => localStorage.setItem('spaces:threadWidth', String(width))}
                        />
                    )}
                    {chatRootId ? (
                        <section aria-label="Thread" style={threadBesideStream ? { width: threadWidthEff } : undefined} className={cn('spaces-thread-column min-w-0 min-h-0 flex flex-col', threadBesideStream ? 'shrink-0' : 'flex-1')}>
                            <ThreadPane
                                key={chatRootId}
                                org={org}
                                space={space}
                                rootMessageId={chatRootId}
                                rootFromStream={stream.messages.find((m) => m.id === chatRootId)}
                                topicFromStream={selectedTopic ?? stream.topicsByRoot.get(chatRootId)}
                                changeSets={feed.changeSets}
                                entries={entries}
                                presence={presence}
                                memberNames={memberNames}
                                showBack={!threadBesideStream}
                                expanded={threadExpanded || threadFocused}
                                // A focused thread's "Show alongside Messages" drops the focus (and the expanded preference, so it really shows alongside).
                                onToggleExpanded={docOpen ? undefined
                                    : threadFocused ? (conversationWidth >= 840 ? () => { if (threadExpanded) toggleThreadExpanded(); select({ kind: 'thread', rootMessageId: chatRootId }) } : undefined)
                                    : conversationWidth >= 840 || threadExpanded ? toggleThreadExpanded : undefined}
                                onBack={() => select(threadsListOpen ? { kind: 'discussions' } : { kind: 'general' })}
                                onCloseColumn={split ? closeChat : undefined}
                                onOpenFile={openFileFromThread(chatRootId)}
                                onOpenSession={onOpenSession}
                                artifactsRailOpen={artifactsRailOpen}
                                onToggleArtifactsRail={toggleArtifactsRail}
                                onFolding={setFolding}
                                onOpenThread={(id) => select({ kind: threadsListOpen ? 'discussions' : 'thread', rootMessageId: id })}
                                onOpenThreadIn={openThreadIn}
                                visible={active && !collectionOpen && showChat}
                            />
                        </section>
                    ) : null}
                </div>
                </div>
                {chatRender && docRender && twoFits ? (
                    <div
                        onMouseDown={startDocResize}
                        className={cn(
                            'relative z-10 w-1.5 shrink-0 cursor-col-resize border-l border-border transition-colors hover:bg-primary/20',
                            resizingDoc && 'bg-primary/30',
                        )}
                    />
                ) : null}
                {docRender ? (
                    <aside
                        ref={docRef}
                        // Sliding: fixed at the animating width, content anchored left
                        // so it slides in from the right. Settled beside the chat: the
                        // dragged width. Alone, or while the CHAT slides: fluid.
                        style={docAnim ? columnStyle(docAnim) : split && !anim ? { width: docWidthEff } : undefined}
                        className={cn('min-w-0 min-h-0 flex', docAnim || (split && !anim) ? 'shrink-0 overflow-hidden' : 'flex-1')}
                    >
                    <div style={docAnim ? { width: docAnim.width } : undefined} className={cn('flex min-w-0 min-h-0', docAnim ? 'shrink-0' : 'flex-1', !split && !boardId && 'justify-center')}>
                        {isAttachmentKey(docRender) ? (
                            <AttachmentColumn key={docRender} src={docRender} onDismiss={closeDoc} onSaved={(saved) => {
                                setFilesTick((tick) => tick + 1)
                                select({ kind: 'file', assetId: saved.assetId, ...(chatRootId ? { fromThreadRootId: chatRootId } : {}) })
                            }} />
                        ) : boardId ? (
                            // Keyed by id so switching boards remounts a fresh collab session (a rename does not).
                            <Suspense
                                fallback={
                                    <LoadingState align="center" label="Opening board…" className="flex-1 justify-center" />
                                }
                            >
                                <WhiteboardPane
                                    key={boardId}
                                    org={org}
                                    space={space}
                                    boardId={boardId}
                                    memberNames={memberNames}
                                    active={active && !collectionOpen}
                                    boards={boards.map((b) => ({ id: b.id, path: b.path }))}
                                    onSelectBoard={(assetId) => select({ kind: 'whiteboard', assetId })}
                                    onCreateBoard={createBoard}
                                    onClose={closeDoc}
                                />
                            </Suspense>
                        ) : centerAssetId ? (
                            <div
                                className={cn('flex min-w-0 min-h-0 flex-1', !split && !getViewerType(entryById.get(centerAssetId)?.path ?? '') && !isTodoListPath(entryById.get(centerAssetId)?.path ?? '') && 'mx-auto max-w-[880px]')}
                                // Beside the stream the markdown editor steps its headings
                                // down to the compact scale (see editor.css).
                                data-split-pane={split ? '' : undefined}
                            >
                                <FileColumn
                                    key={centerAssetId}
                                    org={org}
                                    space={space}
                                    assetId={centerAssetId}
                                    entries={entries}
                                    memberNames={memberNames}
                                    refreshTick={filesTick}
                                    onChanged={() => setFilesTick((t) => t + 1)}
                                    onOpenFile={openFile}
                                    onOpenSpaceFile={(orgAddress, spaceId, assetId) => {
                                        const orgId = resolveSpace(orgAddress, spaceId)
                                        if (orgId) openSpaceFile(orgId, spaceId, assetId)
                                        else toast.error('That file is in a space you are not in')
                                    }}
                                    onDeleted={() => { setDocKey(null); select({ kind: 'general' }) }}
                                    crumb={selection.kind === 'file' && crumbRootId && crumbLabel ? {
                                        label: crumbLabel,
                                        // Back to the thread means back to the conversation alone.
                                        onBack: () => { closeDoc(); select({ kind: 'thread', rootMessageId: crumbRootId }) },
                                    } : null}
                                    onDismiss={closeDoc}
                                />
                            </div>
                        ) : null}
                    </div>
                    </aside>
                ) : null}
                </div>
                </div>
            </div>
            {writable && scheduledOpen && <ScheduledDialog orgId={org.id} spaceId={space.id} onClose={() => setScheduledOpen(false)} />}
            {writable && !isDirect && (
                <AddMembersDialog org={org} space={space} members={members} open={addMembersOpen} onOpenChange={setAddMembersOpen} />
            )}
            {writable && trashOpen && (
                <TrashDialog org={org} space={space} onClose={() => { setTrashOpen(false); setFilesTick((t) => t + 1) }} />
            )}
            {writable && uploadFiles && (
                <UploadFilesDialog
                    org={org}
                    space={space}
                    files={uploadFiles}
                    entries={entries}
                    onClose={() => setUploadFiles(null)}
                    onDone={() => setFilesTick((t) => t + 1)}
                />
            )}
        </div>
        </SpaceNavProvider>
        </SpaceAssetsProvider>
        </SpaceInvocationsProvider>
        </SpaceRefsProvider>
        </MemberAdminProvider>
        </SpaceProfilesProvider>
        </SpaceMembersProvider>
    )
}

/**
 * A line of text you click to copy. The copy glyph shows on hover; a check
 * takes its place for a beat once the clipboard has it, right where you
 * clicked. A failed write (no focus, no permission) says so.
 */
function CopyLine({ text, title, className }: { text: string; title: string; className?: string }) {
    const [copied, setCopied] = useState(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])
    const copy = () =>
        navigator.clipboard.writeText(text).then(
            () => {
                setCopied(true)
                if (timer.current) clearTimeout(timer.current)
                timer.current = setTimeout(() => setCopied(false), 1500)
            },
            () => toast.error('Could not copy'),
        )
    return (
        <TextButton
            type="button"
            variant="muted"
            tooltip={title}
            onClick={() => void copy()}
            className="flex max-w-full items-center gap-1"
            data-reveal-host=""
        >
            <span className={cn('truncate', className)}>{text}</span>
            {copied
                ? <Check className="size-3 shrink-0 text-success" />
                : <Reveal asChild><Copy className="size-3 shrink-0" /></Reveal>}
        </TextButton>
    )
}
