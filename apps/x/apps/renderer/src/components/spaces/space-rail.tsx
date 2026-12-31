import { ServerSwitcher } from './server-switcher'
import { useRef, type ReactNode, type RefObject } from 'react'
import { OffscreenUnreads } from '@/components/spaces/offscreen-unreads'
import { SpaceRailSections } from '@/components/spaces/space-rail-sections'
import { SecondaryRailToggle } from '@/components/secondary-rail-toggle'
import { SHORTCUTS } from '@/lib/shortcuts'
import { SecondaryRail, type SecondaryRailPeek } from '@/components/secondary-rail'
import { ServerSpaceNavigation } from '@/components/spaces-sidebar-section'
import { useSpacesUnreadCounts } from '@/hooks/use-space-chat'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

/** Stable space/people navigation. Space contents live in the top strip. */
export function SpaceRail({ org, spaceId, onOpenSpace, onOpenBrowse, onOpenSettings, onOpenThread, onOpenSpaceThreads, selectedThreadId, onOpenActivity, activityActive = false, onOpenAgents, agentsActive = false, onOpenApps, appsActive = false, open, onTogglePin, peekRef, edgeless = false, toggle = true, account }: {
    org: OrgWithSpaces
    spaceId: string
    onOpenSpace: (orgId: string, spaceId: string) => void
    onOpenSettings?: (orgId: string, spaceId: string) => void
    /** Your threads across the org (2026-11-05); absent = no row. */
    onOpenBrowse?: (orgId: string) => void
    browseActive?: boolean
    /** The open space's threads, listed under it (2026-12-07): open one, or the space's Threads page. */
    onOpenThread?: (spaceId: string, rootMessageId: string) => void
    onOpenSpaceThreads?: (spaceId: string) => void
    selectedThreadId?: string
    onOpenAgents?: (orgId: string) => void
    agentsActive?: boolean
    /** The server's own apps (2026-12-26); absent = no Apps section. */
    onOpenApps?: (orgId: string) => void
    appsActive?: boolean
    onOpenActivity?: (orgId: string) => void
    activityActive?: boolean
    open: boolean
    onTogglePin: () => void
    peekRef?: RefObject<SecondaryRailPeek | null>
    /** The header's "Show sidebar" button is the way in; no edge sliver. */
    edgeless?: boolean
    /** Draw the rail's own collapse/lock toggle. False where a top bar holds the one toggle (the web, 2026-12-10). */
    toggle?: boolean
    /** Your account row, from the host (its menu rows differ on the web and the desktop); sits at the foot (2026-11-09). */
    account?: ReactNode
}) {
    const unread = useSpacesUnreadCounts()
    const scrollerRef = useRef<HTMLDivElement>(null)
    const hasUnread = [...unread].some(([key, badge]) => key.startsWith(`${org.id}/`) && badge.unread > 0)
    return <SecondaryRail floating edgeDot={hasUnread} edgeless={edgeless} open={open} onTogglePin={onTogglePin} peekRef={peekRef} widthStorageKey="spaces:railWidth">
        {({ togglePin }) => <SpaceRailSections>
            <div className="flex shrink-0 items-center gap-1.5 px-2 pb-3 pt-2">
                <ServerSwitcher org={org} onOpenSpace={onOpenSpace} onOpenAgents={onOpenAgents} />
                {/* The toggle keeps to the rail's right edge, however short the server's name (2026-12-07). */}
                <span className="flex-1" />
                {/* Docked: the close. Peeked: the lock. The lock lives here, in the drawer, because
                    the drawer slides out over the header's own button (2026-11-09, the sidebar beside
                    the content), so that button can preview the rail but not dock it. */}
                {toggle && <SecondaryRailToggle open={open} onToggle={togglePin} shortcut={SHORTCUTS.toggleSidebar} />}
            </div>
            {/* A column, so the navigation can pin its Invite row to the foot. */}
            {/* Unread rows out of view show as a pill on the edge they are past (2026-12-21). */}
            <div className="relative flex min-h-0 flex-1 flex-col">
            <OffscreenUnreads scrollerRef={scrollerRef} />
            <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2">
                {/* Browse is the Spaces heading's action (2026-12-07); its own row here repeated the heading. */}
                <ServerSpaceNavigation onOpenActivity={onOpenActivity} activityActive={activityActive}
                    onOpenAgents={onOpenAgents} agentsActive={agentsActive} onOpenApps={onOpenApps} appsActive={appsActive} org={org} spaceId={spaceId} onOpenSpace={onOpenSpace} onOpenSettings={onOpenSettings} onOpenBrowse={onOpenBrowse} onOpenThread={onOpenThread} onOpenSpaceThreads={onOpenSpaceThreads} selectedThreadId={selectedThreadId} showDiscussions={false} />
            </div>
            </div>
            {account && <div className="shrink-0 border-t border-border px-2 pb-2 pt-1.5">{account}</div>}
        </SpaceRailSections>}
    </SecondaryRail>
}
