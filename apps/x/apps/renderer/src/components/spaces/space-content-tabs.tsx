import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { CalendarDays, ChevronDown, FileText, ListChecks, Network, type LucideIcon } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Pressable } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { needsYouIn, useMyThreads } from '@/lib/spaces-my-threads'
import { useWaitingOnYou } from '@/lib/spaces-my-tasks'
import { streamBadge, useReadStateVersion, type SpaceBadge } from '@/lib/spaces-read-state'
import type { RailSelection } from '@/lib/spaces-selection'
import { ALWAYS_SHOWN, HUDDLE_COMPACT_WIDTH, SEARCH_COMPACT_WIDTH, SEARCH_FULL_WIDTH, fitHeader, minimumWidth, type HeaderFit } from '@/lib/spaces-header-fit'
import { cn } from '@/lib/utils'

// Spaces redesign (2026-10-21): the three views are one segmented control in
// the header, with a highlight that slides to the chosen tab. The hover
// "recent" menus and their decorative ▾ are gone — they opened by surprise and
// duplicated the full Discussions and Files views one click away.
// Calendar (2026-11-28) is the fourth view; Graph, where a space has one, stays last.
// Tasks (2026-12-01, "pods, org charts and tasks") is the segment after Calendar.
//
// Overflow (2026-12-07, "this top bar is too crowded" in rowboat): the tabs
// could not shrink, so the space's name was the only thing that gave and was
// cut to "R…". The tabs now sit in a slot that takes the header's free room and
// fold into a More menu from the right when it runs out: Graph, then Tasks, then
// search and Huddle shrink to their icons, then Calendar and Files. Messages and
// Threads always stay out. The name gives only once everything has folded.

type Tab = 'messages' | 'discussions' | 'files' | 'calendar' | 'tasks' | 'graph'

/** How much narrower the title is than it would be with room: its name's cut-off part, up to the title's max-width. */
function titleShortfall(title: HTMLElement) {
    const name = title.querySelector<HTMLElement>('.truncate')
    if (!name) return 0
    const max = Number.parseFloat(getComputedStyle(title).maxWidth)
    const wanted = title.offsetWidth + name.scrollWidth - name.clientWidth
    return Math.max(0, (Number.isFinite(max) ? Math.min(wanted, max) : wanted) - title.offsetWidth)
}

const ICONS: Partial<Record<Tab, LucideIcon>> = { files: FileText, calendar: CalendarDays, tasks: ListChecks, graph: Network }

export function SpaceContentTabs({ orgId, spaceId, selfMemberId, direct, entries, unreadAssetIds, selection, onSelect, searchRef, titleRef, onCompact, centered = false }: {
    orgId: string
    spaceId: string
    /** Whose tasks the Tasks tab counts. */
    selfMemberId?: string
    direct: boolean
    entries: spaces.SpacesAssetEntry[]
    unreadAssetIds: ReadonlySet<string>
    selection: RailSelection
    onSelect: (selection: RailSelection) => void
    /** The header's search box, whose width the slot shares. */
    searchRef?: RefObject<HTMLElement | null>
    /** The space's name, which gives up width only once the tabs are at their fewest. */
    titleRef?: RefObject<HTMLElement | null>
    /** Search and Huddle should rest as their icons to make room for tabs. */
    onCompact?: (compact: boolean) => void
    /** Sit at the header's centre while the slot has room around it (the web, 2026-12-10). */
    centered?: boolean
}) {
    useReadStateVersion()
    // Threads counts threads that need you, not replies (2026-12-10): the rail's
    // Threads row narrowed to this space, so the two always agree.
    const needsYou = needsYouIn(useMyThreads(orgId).threads, spaceId)
    const discussionBadge = { unread: needsYou, forYou: needsYou }
    // Tasks counts the tasks that wait on you (2026-12-10, spaces-ux plans/tasks-tab-badge.md):
    // yours to do or yours to review. A task is always for you, so the dot is red.
    const waiting = useWaitingOnYou(orgId, spaceId, selfMemberId)
    const tasksBadge = { unread: waiting, forYou: waiting }
    const tasksLabel = `${waiting} ${waiting === 1 ? 'task' : 'tasks'} waiting on you`
    const filesBadge = { unread: entries.filter((entry) => !entry.state && unreadAssetIds.has(entry.id)).length, forYou: 0 }
    // A thread opened from the stream or the rail belongs to Messages (2026-12-07): Threads is the list, lit only while it shows.
    const current: Tab = selection.kind === 'discussions' ? 'discussions'
        : ['files', 'file', 'whiteboard', 'attachment'].includes(selection.kind) ? 'files'
            : selection.kind === 'calendar' ? 'calendar'
            : selection.kind === 'tasks' ? 'tasks'
            : selection.kind === 'graph' ? 'graph'
            : 'messages'

    const tabs: { id: Tab; label: string; badge: SpaceBadge; badgeLabel?: string; go: RailSelection }[] = [
        { id: 'messages', label: 'Messages', badge: streamBadge(orgId, spaceId, direct), go: { kind: 'general' } },
        { id: 'discussions', label: 'Threads', badge: discussionBadge, go: { kind: 'discussions' } },
        { id: 'files', label: 'Files', badge: filesBadge, go: { kind: 'files' } },
        // The space calendar (2026-11-28): every space has one, a DM included.
        { id: 'calendar', label: 'Calendar', badge: { unread: 0, forYou: 0 }, go: { kind: 'calendar' } },
        // The space's tasks (2026-12-01): every space has them, a DM included.
        { id: 'tasks', label: 'Tasks', badge: tasksBadge, badgeLabel: tasksLabel, go: { kind: 'tasks' } },
        // The Graph tab (2026-11-12) is in every shared space since 2026-12-09: its Team map needs nothing turned on. A DM is two members, and has none.
        ...(direct ? [] : [{ id: 'graph' as const, label: 'Graph', badge: { unread: 0, forYou: 0 }, go: { kind: 'graph' as const } }]),
    ]
    const foldable = tabs.slice(ALWAYS_SHOWN)

    // Every tab and every label the More chip can take is laid out once,
    // invisibly, so the fit is worked out from real widths, badges included.
    // Without a layout (tests, a hidden pane) every tab shows.
    const slotRef = useRef<HTMLDivElement>(null)
    const measureRef = useRef<HTMLDivElement>(null)
    const [fit, setFit] = useState<HeaderFit | null>(null)
    const [minWidth, setMinWidth] = useState<number | undefined>(undefined)
    const tabCount = tabs.length
    const huddleFull = useRef(0)
    useLayoutEffect(() => {
        const slot = slotRef.current
        const measure = measureRef.current
        if (!slot || !measure || typeof ResizeObserver === 'undefined') return
        const run = () => {
            // A hidden pane (or a test) has no layout: show every tab.
            if (slot.getClientRects().length === 0) { setFit(null); return }
            const widths = Array.from(measure.querySelectorAll<HTMLElement>('[data-measure="tab"]')).map((el) => el.offsetWidth)
            const chips = new Map(Array.from(measure.querySelectorAll<HTMLElement>('[data-measure="more"]')).map((el) => [el.dataset.tab, el.offsetWidth]))
            const open = tabs.findIndex((tab) => tab.id === current)
            const moreWidth = (shown: number) => (open >= shown ? chips.get(current) : undefined) ?? chips.get('more') ?? 0
            // The slot shares the header's free room with search, the Huddle button and the title, so the room is
            // worked out as if search and Huddle were full and the title had its width: it then holds while they
            // compact (or search widens on focus), and while the title gives once the slot is at its minimum.
            const search = searchRef?.current
            const title = titleRef?.current
            const huddle = slot.parentElement?.querySelector<HTMLElement>('[data-header-huddle]')
            if (huddle) huddleFull.current = Math.max(huddleFull.current, huddle.offsetWidth)
            const room = slot.clientWidth
                + (search ? search.offsetWidth - SEARCH_FULL_WIDTH : 0)
                + (huddle ? huddle.offsetWidth - huddleFull.current : 0)
                - (title ? titleShortfall(title) : 0)
            const next = fitHeader({
                room, widths, moreWidth,
                compactAfter: tabs.findIndex((tab) => tab.id === 'tasks'),
                compactSaving: (search ? SEARCH_FULL_WIDTH - SEARCH_COMPACT_WIDTH : 0)
                    + (huddle ? Math.max(0, huddleFull.current - HUDDLE_COMPACT_WIDTH) : 0),
            })
            setFit((prev) => prev && prev.shown === next.shown && prev.compactSearch === next.compactSearch ? prev : next)
            setMinWidth(minimumWidth(widths, moreWidth))
        }
        run()
        const observer = new ResizeObserver(run)
        observer.observe(slot)
        // Search and the title mount after this effect runs, so watch the header's children rather than the refs.
        for (const child of Array.from(slot.parentElement?.children ?? [])) if (child !== slot) observer.observe(child)
        for (const child of Array.from(measure.children)) observer.observe(child)
        return () => observer.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `tabs` is rebuilt every render; its length is what changes the layout.
    }, [tabCount, current, searchRef, titleRef])

    const compactSearch = fit?.compactSearch ?? false
    useLayoutEffect(() => { onCompact?.(compactSearch) }, [compactSearch, onCompact])

    const shown = fit ? tabs.slice(0, fit.shown) : tabs
    const folded = fit ? tabs.slice(fit.shown) : []
    const foldedCurrent = folded.find((tab) => tab.id === current)
    const foldedBadge = folded.reduce((sum, tab) => ({ unread: sum.unread + tab.badge.unread, forYou: sum.forYou + tab.badge.forYou }), { unread: 0, forYou: 0 })

    // The highlight is measured from the selected button, so badges that come
    // and go resize it too. It only animates after the first paint — the
    // control should not slide in from the left edge when a space opens.
    const listRef = useRef<HTMLDivElement>(null)
    const [indicator, setIndicator] = useState<{ x: number; width: number } | null>(null)
    const [animate, setAnimate] = useState(false)
    useLayoutEffect(() => {
        const list = listRef.current
        if (!list) return
        const measure = () => {
            const selected = list.querySelector<HTMLElement>('[data-selected="true"]')
            if (selected) setIndicator({ x: selected.offsetLeft, width: selected.offsetWidth })
        }
        measure()
        const frame = requestAnimationFrame(() => setAnimate(true))
        if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frame)
        const observer = new ResizeObserver(measure)
        for (const child of Array.from(list.children)) observer.observe(child)
        return () => { cancelAnimationFrame(frame); observer.disconnect() }
    }, [current, direct, fit?.shown])

    // Centred (the web, 2026-12-10, "search" in rowboat): the tabs sit at the
    // header's middle, and move toward it only as far as the slot's free room
    // allows, so they never cover the title or the controls at either end.
    const [shift, setShift] = useState(0)
    useLayoutEffect(() => {
        const slot = slotRef.current
        const list = listRef.current
        const header = slot?.parentElement
        if (!centered || !slot || !list || !header || typeof ResizeObserver === 'undefined') return
        const place = () => {
            const room = slot.getBoundingClientRect()
            const whole = header.getBoundingClientRect()
            const ideal = whole.left + whole.width / 2 - list.offsetWidth / 2 - room.left
            const next = Math.round(Math.max(0, Math.min(ideal, room.width - list.offsetWidth)))
            setShift((prev) => (prev === next ? prev : next))
        }
        place()
        const observer = new ResizeObserver(place)
        observer.observe(slot)
        observer.observe(header)
        observer.observe(list)
        return () => observer.disconnect()
    }, [centered])

    return <div ref={slotRef} className="spaces-tabs-slot" style={{ minWidth }}>
        <nav ref={listRef} aria-label="Space content" className="spaces-segmented" style={centered ? { marginLeft: shift } : undefined}>
            {indicator && <span aria-hidden="true" className={cn('spaces-segmented-indicator', animate && 'is-animated')}
                style={{ transform: `translateX(${indicator.x}px)`, width: indicator.width }} />}
            {/* Exception (kit/button): a tab of the header's sliding segmented control, sized to match its measuring twin below. */}
            {shown.map((tab) => <Pressable key={tab.id} data-selected={current === tab.id}
                aria-current={current === tab.id ? 'page' : undefined}
                className={cn('spaces-segmented-tab', current === tab.id && 'is-selected')}
                onClick={() => onSelect(tab.go)}>
                <span>{tab.label}</span>{' '}
                <UnreadBadge badge={tab.badge} direct={direct} label={tab.badgeLabel} />
            </Pressable>)}
            {folded.length > 0 && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    {/* On a folded view the chip takes its name and stays lit, so you can still see where you are. */}
                    {/* Exception (kit/button): the segmented control's "More" tab, sized to match its measuring twin below. */}
                    <Pressable data-selected={foldedCurrent !== undefined}
                        aria-current={foldedCurrent ? 'page' : undefined}
                        aria-label={foldedCurrent ? `${foldedCurrent.label}, more views` : 'More views'}
                        className={cn('spaces-segmented-tab spaces-segmented-more', foldedCurrent && 'is-selected')}>
                        <span>{foldedCurrent?.label ?? 'More'}</span>
                        {!foldedCurrent && foldedBadge.unread > 0 && <span aria-hidden="true"
                            className={cn('size-1.5 rounded-full', foldedBadge.forYou > 0 ? 'bg-[var(--stream-alert)]' : 'bg-muted-foreground')} />}
                        <ChevronDown aria-hidden="true" className="size-3.5" />
                    </Pressable>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" sideOffset={6} className="min-w-44 p-1.5">
                    {folded.map((tab) => {
                        const Icon = ICONS[tab.id]
                        return <DropdownMenuItem key={tab.id} aria-current={current === tab.id ? 'page' : undefined}
                            className={cn('text-sm', current === tab.id && 'bg-accent font-medium')}
                            onSelect={() => onSelect(tab.go)}>
                            {Icon && <Icon />}
                            <span className="flex-1">{tab.label}</span>
                            <UnreadBadge badge={tab.badge} direct={direct} label={tab.badgeLabel} />
                        </DropdownMenuItem>
                    })}
                </DropdownMenuContent>
            </DropdownMenu>}
        </nav>
        <div ref={measureRef} aria-hidden="true" className="spaces-tabs-measure">
            {tabs.map((tab) => <span key={tab.id} data-measure="tab" className="spaces-segmented-tab is-selected">
                <span>{tab.label}</span>{' '}<UnreadBadge badge={tab.badge} direct={direct} label={tab.badgeLabel} />
            </span>)}
            {[{ id: 'more', label: 'More' }, ...foldable].map(({ id, label }) => <span key={id} data-measure="more" data-tab={id}
                className="spaces-segmented-tab spaces-segmented-more is-selected">
                <span>{label}</span><span className="size-1.5" /><ChevronDown className="size-3.5" />
            </span>)}
        </div>
    </div>
}
