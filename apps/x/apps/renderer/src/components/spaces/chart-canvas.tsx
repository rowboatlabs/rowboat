import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { ChevronDown, ChevronRight, FileText, Hash, ListTodo, Lock } from 'lucide-react'
import { spaces } from '@x/shared'
import { MemberAvatar } from '@/components/spaces/atoms'
import { memberLabel } from '@/lib/spaces-direct'
import { memberWork } from '@/lib/spaces-chart'
import { cn } from '@/lib/utils'
import '@/styles/spaces-chart.css'

// The chart's canvas (2026-12-02, "autonomous channels"; harbor spec §5
// Autonomous spaces): every autonomous space this member can read, side by
// side. Each is drawn as its DRI's box with the space's name as the label on
// it, and the space's other members hanging below in one column, people
// first, each with what they have in hand. A line is who runs the space and
// who works in it; nothing is stored for the chart, so it cannot disagree
// with the spaces (it replaced an org chart of pods and positions, 2026-12-01).
// The tree is laid out by the browser (nested lists, lines as borders:
// spaces-chart.css), on one layer that pans and zooms, a translate and a
// scale, no canvas library.
//
// The canvas takes drops and says what landed where; what a drop does is
// the page's business (chart-view.tsx): a new autonomous space, a member
// added, or another DRI.

type Chart = spaces.Chart
type ChartSpace = spaces.ChartSpace
type ChartMember = spaces.ChartMember
type Member = spaces.Member

/** Whose boxes stand out: everyone's, or one kind with the other dimmed. */
export type ChartFilter = 'everyone' | 'people' | 'agents'

/** Where a member dragged from the palette can land: the empty canvas, a space, or a space's DRI. */
export type ChartDropTarget = { kind: 'canvas' } | { kind: 'space'; spaceId: string } | { kind: 'dri'; spaceId: string }

/** What the canvas needs to take drops. */
export interface ChartDrops {
    /** Whether what is being dragged can land here. */
    accepts: (target: ChartDropTarget) => boolean
    onDrop: (target: ChartDropTarget) => void
}

/** The props that make an element a place to drop on. A box that takes a drag stops it there, so a space under the pointer never also counts as empty canvas. */
function dropProps(drops: ChartDrops | undefined, target: ChartDropTarget, over: boolean, setOver: (over: boolean) => void) {
    if (!drops) return {}
    // A DRI's box that will not take what is dragged (a person, say) passes it to its space, which adds them
    // (2026-12-02): the box is most of a space's node, so a person dropped on it was otherwise dropped on nothing.
    const passes = target.kind === 'dri'
    return {
        onDragOver: (event: React.DragEvent) => {
            if (!drops.accepts(target)) { if (!passes) event.stopPropagation(); return }
            event.stopPropagation()
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            if (!over) setOver(true)
        },
        onDragLeave: (event: React.DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false) },
        onDrop: (event: React.DragEvent) => {
            setOver(false)
            if (!drops.accepts(target)) { if (!passes) event.stopPropagation(); return }
            event.stopPropagation()
            event.preventDefault()
            drops.onDrop(target)
        },
    }
}

// --- the layer that pans and zooms ---------------------------------------------------

const ZOOM_MIN = 0.2
const ZOOM_MAX = 2
/**
 * The smallest the chart opens at: below this a title cannot be read, so a wide chart opens on its left and is
 * panned. It was 0.6, where a 13px title is under 8px and the chart of a ten-pod team opened as boxes nobody could
 * read and was still cut off on the right (2026-12-01, the UI pass): a chart is opened to be read, and Fit shows all of it.
 */
const OPEN_MIN = 0.85
/** How much of the chart a pan always leaves in view, so it cannot be lost off an edge. */
const KEEP_IN_VIEW = 80
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))


export interface ChartViewportHandle {
    zoomBy: (factor: number) => void
    /** The whole chart in view, never larger than life. */
    fit: () => void
}

interface View { x: number; y: number; k: number }

/** Where a pan must not start: on something that is clicked, typed in, or dragged for its own sake. */
const NO_PAN = 'button, a, input, textarea, select, [draggable="true"], [data-no-pan]'

export function ChartViewport({ children, handle, onZoom, className, ...rest }: {
    children: ReactNode
    handle?: Ref<ChartViewportHandle>
    /** Told the scale whenever it changes, for the header's figure. */
    onZoom?: (scale: number) => void
    className?: string
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'className'>) {
    const viewRef = useRef<HTMLDivElement | null>(null)
    const layerRef = useRef<HTMLDivElement | null>(null)
    const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 })
    const [panning, setPanning] = useState(false)
    // A step from a button eases; a drag or the wheel follows the hand.
    const [settling, setSettling] = useState(false)
    const fitted = useRef(false)

    const fit = useCallback((ease = true, floor = ZOOM_MIN) => {
        const [el, layer] = [viewRef.current, layerRef.current]
        if (!el || !layer || layer.offsetWidth === 0 || el.clientWidth === 0) return
        const k = clamp(Math.min(el.clientWidth / layer.offsetWidth, el.clientHeight / layer.offsetHeight, 1), floor, 1)
        setSettling(ease)
        // Centred across when it fits, and from the top: a chart is read from its head down.
        setView({ k, x: Math.max(0, Math.round((el.clientWidth - layer.offsetWidth * k) / 2)), y: 0 })
    }, [])

    /** A pan, held so that some of the chart stays in view. */
    const bounded = useCallback((v: View): View => {
        const [el, layer] = [viewRef.current, layerRef.current]
        if (!el || !layer || layer.offsetWidth === 0 || el.clientWidth === 0) return v
        return {
            k: v.k,
            x: clamp(v.x, KEEP_IN_VIEW - layer.offsetWidth * v.k, el.clientWidth - KEEP_IN_VIEW),
            y: clamp(v.y, KEEP_IN_VIEW - layer.offsetHeight * v.k, el.clientHeight - KEEP_IN_VIEW),
        }
    }, [])

    const zoomAt = useCallback((factor: number, at?: { x: number; y: number }, ease = false) => {
        setSettling(ease)
        setView((v) => {
            const el = viewRef.current
            const point = at ?? { x: (el?.clientWidth ?? 0) / 2, y: (el?.clientHeight ?? 0) / 2 }
            const k = clamp(v.k * factor, ZOOM_MIN, ZOOM_MAX)
            // The point under the pointer stays under it.
            return { k, x: point.x - (point.x - v.x) * (k / v.k), y: point.y - (point.y - v.y) * (k / v.k) }
        })
    }, [])

    useImperativeHandle(handle, () => ({ zoomBy: (factor) => zoomAt(factor, undefined, true), fit: () => fit(true) }), [zoomAt, fit])

    useEffect(() => { onZoom?.(view.k) }, [view.k, onZoom])

    // The first time the chart has a size, show all of it. After that the reader's own view is left alone.
    useLayoutEffect(() => {
        const layer = layerRef.current
        if (!layer) return
        const first = (): void => {
            if (fitted.current || layer.offsetWidth === 0) return
            fitted.current = true
            fit(false, OPEN_MIN)
        }
        first()
        if (typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(first)
        observer.observe(layer)
        return () => observer.disconnect()
    }, [fit])

    // The wheel pans, and zooms about the pointer with Ctrl or Cmd held, which is also what a pinch on a trackpad
    // sends (2026-12-01, the UI pass). It used to zoom on its own: two fingers across a trackpad, the way anything
    // wider than its window is moved, did nothing sideways and zoomed up and down, so the right of a wide chart was
    // reached only by dragging. Not React's onWheel: that listener is passive and cannot stop the page scrolling.
    useEffect(() => {
        const el = viewRef.current
        if (!el) return
        const onWheel = (event: WheelEvent): void => {
            event.preventDefault()
            if (event.ctrlKey || event.metaKey) {
                const box = el.getBoundingClientRect()
                // One notch of a mouse wheel is a hundred of a pinch's steps: held to a step that is neither a lurch nor a crawl.
                zoomAt(Math.exp(-clamp(event.deltaY, -60, 60) * 0.004), { x: event.clientX - box.left, y: event.clientY - box.top })
                return
            }
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1
            // Shift turns a mouse wheel sideways, where the browser has not already.
            const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY]
            setSettling(false)
            setView((v) => bounded({ k: v.k, x: v.x - dx * unit, y: v.y - dy * unit }))
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
    }, [zoomAt, bounded])

    // The view is the layer's transform alone, but a browser still scrolls a clipped box to bring what takes focus into
    // it: a button reached with Tab on a pod off the edge. That scroll is the right move made the wrong way, so it is
    // taken over as a pan and the box is put back unscrolled, before the frame is drawn.
    const onScroll = (event: React.UIEvent<HTMLDivElement>): void => {
        const el = event.currentTarget
        const [dx, dy] = [el.scrollLeft, el.scrollTop]
        if (dx === 0 && dy === 0) return
        el.scrollLeft = 0
        el.scrollTop = 0
        flushSync(() => {
            setSettling(false)
            setView((v) => ({ k: v.k, x: v.x - dx, y: v.y - dy }))
        })
    }

    const drag = useRef<{ id: number; x: number; y: number; from: View } | null>(null)
    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || (event.target as Element).closest(NO_PAN)) return
        // A box's menu is drawn in a portal, and React hands its events up through here all the same: a press
        // on a menu item is not a press on the canvas, and capturing it would take the click from the item.
        if (!event.currentTarget.contains(event.target as Node)) return
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: view }
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setSettling(false)
    }
    const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
        const start = drag.current
        if (!start || start.id !== event.pointerId) return
        const [dx, dy] = [event.clientX - start.x, event.clientY - start.y]
        if (!panning && Math.abs(dx) + Math.abs(dy) < 3) return
        setPanning(true)
        setView(bounded({ k: start.from.k, x: start.from.x + dx, y: start.from.y + dy }))
    }
    const endPan = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (drag.current?.id !== event.pointerId) return
        drag.current = null
        setPanning(false)
    }

    return (
        <div ref={viewRef} {...rest} data-panning={panning} className={cn('space-chart-viewport min-h-0 min-w-0 flex-1', className)}
            onScroll={onScroll}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endPan} onPointerCancel={endPan}>
            <div ref={layerRef} data-settling={settling} className="space-chart-layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
                {children}
            </div>
        </div>
    )
}

// --- a member -------------------------------------------------------------------------------

/** A small label beside a title or a name: "DRI", "Agent". */
export function ChartTag({ children, className }: { children: ReactNode; className?: string }) {
    return <span className={cn('shrink-0 rounded bg-muted px-1 py-px text-[10px] font-medium leading-4 text-muted-foreground', className)}>{children}</span>
}

/** What a member has in hand: a status dot and its task, a count, or "Idle". */
export function MemberWorkLine({ member, className }: { member: Pick<ChartMember, 'liveTasks' | 'current'>; className?: string }) {
    const work = memberWork(member)
    return (
        <span className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', className)}>
            {work.status ? <span aria-hidden="true" className="space-task-dot" data-status={work.status} /> : <span aria-hidden="true" className="space-chart-idle" />}
            <span className={cn('truncate', work.status && work.status !== 'open' && 'text-foreground/85')} title={work.text}>{work.text}</span>
            {work.more > 0 && <span className="shrink-0 tabular-nums" title={`${work.more} more open ${work.more === 1 ? 'task' : 'tasks'}`}>+{work.more}</span>}
        </span>
    )
}

/** One member of a space: their face and name, "Agent" for an agent, "DRI" for the one that runs it, and what they have in hand. */
function MemberBox({ space, entry, dri = false, view }: { space: ChartSpace; entry: ChartMember; dri?: boolean; view: CanvasView }) {
    const member = view.members.get(entry.memberId)
    const name = member ? memberLabel(member) : entry.memberId
    const agent = member?.kind === 'agent'
    const dim = (view.filter === 'people' && agent) || (view.filter === 'agents' && !agent)
    const [over, setOver] = useState(false)
    const current = entry.current
    return (
        <div data-chart-member={entry.memberId} data-dri={dri || undefined} data-dim={dim} data-drop={over || undefined}
            {...(dri ? dropProps(view.drops, { kind: 'dri', spaceId: space.spaceId }, over, setOver) : {})}
            className="space-chart-position flex flex-col gap-1 px-2.5 py-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[13px]">
                <MemberAvatar orgId={view.orgId} avatarUrl={member?.avatarUrl} id={entry.memberId} name={name} size="sm" agent={agent} agentKind={member?.agentKind} />
                <span className="truncate font-semibold">{name}</span>
                {dri ? <ChartTag className="bg-[var(--stream-you-wash)] text-[var(--stream-you-ink)]">DRI</ChartTag> : agent ? <ChartTag>Agent</ChartTag> : null}
            </span>
            {/* The task in hand opens in its space's Tasks tab. */}
            {current
                ? <button type="button" className="min-w-0 text-left outline-none hover:underline focus-visible:underline" onClick={() => view.onOpenTask(space.spaceId, current.taskId)}><MemberWorkLine member={entry} /></button>
                : <MemberWorkLine member={entry} />}
        </div>
    )
}

// --- a space ---------------------------------------------------------------------------------

/** The space's label and its DRI: the node of the tree, and a place to drop someone to add them. */
function SpaceHead({ space, view, folded }: { space: ChartSpace; view: CanvasView; folded: number }) {
    const collapsed = view.collapsed.has(space.spaceId)
    const Mark = space.visibility === 'private' ? Lock : Hash
    const [over, setOver] = useState(false)
    return (
        <section aria-label={`Space ${space.name}`} data-space={space.spaceId} data-private={space.visibility === 'private'} data-archived={space.archived} data-drop={over || undefined}
            {...dropProps(view.drops, { kind: 'space', spaceId: space.spaceId }, over, setOver)}
            className="space-chart-pod flex flex-col gap-1">
            <header className="space-chart-pod-label flex min-w-0 items-center gap-1">
                <button type="button" aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${space.name}`} aria-expanded={!collapsed} onClick={() => view.onToggleCollapsed(space.spaceId)}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)]">
                    {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
                <Mark aria-label={space.visibility === 'private' ? 'Private space' : undefined} aria-hidden={space.visibility === 'private' ? undefined : true} className="size-3 shrink-0 text-muted-foreground" />
                <button type="button" title={`Open #${space.name}`} onClick={() => view.onOpenSpace(space.spaceId)} className="min-w-0 truncate text-left text-[12.5px] font-semibold leading-5 hover:underline focus-visible:underline focus-visible:outline-none">
                    {space.name}
                </button>
                <span className="min-w-0 flex-1" />
                {space.archived && <ChartTag>Archived</ChartTag>}
                {space.charter && (
                    <button type="button" aria-label={`Open the charter of ${space.name}`} title="Charter" onClick={() => view.onOpenCharter(space.spaceId)}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"><FileText className="size-3" /></button>
                )}
                <span data-space-tasks className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground" title={`${space.liveTasks} open ${space.liveTasks === 1 ? 'task' : 'tasks'} in this space`} aria-label={`${space.liveTasks} open ${space.liveTasks === 1 ? 'task' : 'tasks'}`}>
                    <ListTodo aria-hidden="true" className="size-3" />{space.liveTasks}
                </span>
            </header>
            {space.dri
                ? <MemberBox space={space} entry={space.dri} dri view={view} />
                : <NoDri space={space} view={view} />}
            {collapsed && folded > 0 && <p data-space-folded className="px-1 text-[11px] text-muted-foreground">{folded} {folded === 1 ? 'member' : 'members'} folded</p>}
        </section>
    )
}

/** An autonomous space whose DRI left: an empty box that takes an agent. */
function NoDri({ space, view }: { space: ChartSpace; view: CanvasView }) {
    const [over, setOver] = useState(false)
    return (
        <div data-no-dri data-drop={over || undefined} {...dropProps(view.drops, { kind: 'dri', spaceId: space.spaceId }, over, setOver)}
            className="space-chart-position flex flex-col gap-0.5 px-2.5 py-2" data-open="true">
            <span className="text-[13px] font-semibold">No DRI</span>
            <span className="text-xs text-muted-foreground">Drop an agent here to have it run this space.</span>
        </div>
    )
}

function SpaceNode({ space, view }: { space: ChartSpace; view: CanvasView }) {
    const collapsed = view.collapsed.has(space.spaceId)
    const shown = collapsed ? [] : space.members
    return (
        <li className="space-chart-node">
            <SpaceHead space={space} view={view} folded={space.members.length} />
            {shown.length > 0 && (
                // Everyone else in the space hangs from its DRI: one column, people first, then agents.
                <ul className="space-chart-children">
                    <li className="space-chart-node">
                        <div role="group" aria-label={`Members of ${space.name}`} className="space-chart-staff flex flex-col">
                            {shown.map((entry) => <MemberBox key={entry.memberId} space={space} entry={entry} view={view} />)}
                        </div>
                    </li>
                </ul>
            )}
        </li>
    )
}

// --- the canvas -----------------------------------------------------------------------------

/** What every box on the canvas is drawn from. */
interface CanvasView {
    orgId: string
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    collapsed: ReadonlySet<string>
    onOpenSpace: (spaceId: string) => void
    onOpenCharter: (spaceId: string) => void
    onOpenTask: (spaceId: string, taskId: string) => void
    onToggleCollapsed: (spaceId: string) => void
    drops?: ChartDrops
}

export function ChartCanvas({ orgId, chart, members, filter, onOpenSpace, onOpenCharter, onOpenTask, viewport, onZoom, drops }: {
    orgId: string
    chart: Chart
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    /** A space's name opens it. */
    onOpenSpace: (spaceId: string) => void
    onOpenCharter: (spaceId: string) => void
    onOpenTask: (spaceId: string, taskId: string) => void
    viewport?: Ref<ChartViewportHandle>
    onZoom?: (scale: number) => void
    /** Present when members can be dropped on the chart. */
    drops?: ChartDrops
}) {
    const [over, setOver] = useState(false)
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
    const view = useMemo<CanvasView>(() => ({
        orgId, members, filter, collapsed, onOpenSpace, onOpenCharter, onOpenTask, drops,
        onToggleCollapsed: (spaceId) => setCollapsed((set) => {
            const next = new Set(set)
            if (!next.delete(spaceId)) next.add(spaceId)
            return next
        }),
    }), [orgId, members, filter, collapsed, onOpenSpace, onOpenCharter, onOpenTask, drops])
    return (
        <ChartViewport handle={viewport} onZoom={onZoom} aria-label="Chart canvas" role="group" data-drop={over || undefined}
            // The empty canvas: an agent dropped here is a new autonomous space with it as DRI.
            {...dropProps(drops, { kind: 'canvas' }, over, setOver)}>
            <ul className="space-chart-forest">
                {chart.spaces.map((space) => <SpaceNode key={space.spaceId} space={space} view={view} />)}
            </ul>
        </ChartViewport>
    )
}
