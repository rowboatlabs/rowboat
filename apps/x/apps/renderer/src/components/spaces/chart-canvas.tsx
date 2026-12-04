import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Bot, ChevronDown, ChevronRight, Hash, ListTodo, Lock } from 'lucide-react'
import { spaces } from '@x/shared'
import { MemberAvatar } from '@/components/spaces/atoms'
import { memberLabel } from '@/lib/spaces-direct'
import { countHolders, holderKind, holdersLine, positionsBelow, positionWork } from '@/lib/spaces-chart'
import { roleLabel, roleOrdinals } from '@/lib/spaces-chart-draft'
import { cn } from '@/lib/utils'
import '@/styles/spaces-chart.css'

// The org chart's canvas (2026-12-01, "pods, org charts and tasks"; a tree of
// positions with named teams since 2026-12-02, Arjun: "a team is a named
// collection of positions … not every position is part of a named team";
// "an agent can report to another agent"): a forest drawn top down, one box
// per position, people, agents and open seats alike, where a line is whom a
// position reports to. A named team is a label strip on its head's box: its
// name, which opens its channel, the channel's name when it is called
// something else, a mark when the channel is autonomous, and its open tasks;
// the box whose holder is the channel's DRI says DRI. The tree is laid out by
// the browser (nested lists, lines as borders: spaces-chart.css), and the
// whole of it sits on one layer that pans and zooms, the hand-built way: a
// translate and a scale on that layer, no canvas library.
//
// Everything asked of the chart is asked of the protocol (`directReports`,
// `rootPositions`, `teamHeadedBy`), so a draft, which is the same shape,
// draws through here too. While the chart can be changed (`edit`: edited in
// place, or a draft in Plan changes) the connections are made on the canvas
// itself (Arjun, 2026-12-03: "make it drag and drop and connection
// throughout"): a box, or the handle under it, is dragged onto whom it
// reports to; a line is clicked to select it, and Delete or Backspace
// disconnects it; a box dropped from the palette with no one to report to
// yet (an agent) is drawn loose, marked "Not connected". There are no
// seats: a box Harbor still holds with no one in it is drawn quietly, never
// as a vacancy. What a drop, a line or a menu does is the editor's business,
// not the canvas's.

type Chart = spaces.Chart
type Team = spaces.Team
type Position = spaces.Position
type Member = spaces.Member

/** Whose positions stand out: everyone's, or one kind with the other dimmed. */
export type ChartFilter = 'everyone' | 'people' | 'agents'

/** What is being dragged: a person or an agent from the palette, or a box on the canvas (by itself or by its handle). */
export type ChartDrag = { kind: 'member'; id: string } | { kind: 'position'; id: string }
/** Where it can land: the empty canvas, or a box. */
export type ChartDropTarget = { kind: 'canvas' } | { kind: 'position'; id: string }

/** A box in the page only, not yet sent (2026-12-03): an agent dropped on the canvas, until it is connected. */
export const isLoose = (id: string): boolean => id.startsWith('loose:')

/** What the canvas needs while the chart can be changed. Everything here is the editor's: the canvas only says what was dropped where. */
export interface ChartEdit {
    /** The boxes and team labels made or changed. */
    pending: { positions: ReadonlySet<string>; teams: ReadonlySet<string> }
    /** The boxes and labels something is wrong with, that the app can already see. */
    problems: { positions: ReadonlySet<string>; teams: ReadonlySet<string> }
    onDragStart: (drag: ChartDrag, event: React.DragEvent) => void
    onDragEnd: () => void
    /** Whether what is being dragged can land here. */
    accepts: (target: ChartDropTarget) => boolean
    /** `copy`: a modifier key was held, which duplicates a position instead of moving it. */
    onDrop: (target: ChartDropTarget, copy: boolean) => void
    /** The box whose title is being typed where it stands. */
    renaming: string | null
    onStartRename: (positionId: string) => void
    /** null: the typing was abandoned. */
    onRename: (positionId: string, value: string | null) => void
    /** The boxes in the page only, not connected yet. */
    loose: ReadonlySet<string>
    /** A line deleted: the box below it goes to the top of the chart, which an agent's cannot. */
    onDisconnect: (positionId: string) => void
    /** The menu on a box, so nothing needs a drag. */
    positionMenu: (position: Position) => ReactNode
    /** The chart itself is being edited, not a draft of it (2026-12-02, Arjun: "editable in place"): a team's name opens its channel. */
    inPlace?: boolean
}

/** The props that make an element a place to drop on. A box that takes a drag stops it there, so a box under the pointer never also counts as empty canvas. */
function dropProps(edit: ChartEdit | undefined, target: ChartDropTarget, over: boolean, setOver: (over: boolean) => void, contain = true) {
    if (!edit) return {}
    return {
        onDragOver: (event: React.DragEvent) => {
            const ok = edit.accepts(target)
            if (ok || contain) event.stopPropagation()
            if (!ok) return
            event.preventDefault()
            event.dataTransfer.dropEffect = event.altKey || event.ctrlKey ? 'copy' : 'move'
            if (!over) setOver(true)
        },
        onDragLeave: (event: React.DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false) },
        onDrop: (event: React.DragEvent) => {
            const ok = edit.accepts(target)
            if (ok || contain) event.stopPropagation()
            setOver(false)
            if (!ok) return
            event.preventDefault()
            edit.onDrop(target, event.altKey || event.ctrlKey)
        },
    }
}

/** A name typed where the box stands: Enter or leaving the field keeps it, Escape does not. */
function RenameInput({ value, label, className, onDone }: { value: string; label: string; className?: string; onDone: (value: string | null) => void }) {
    const settled = useRef(false)
    const field = useRef<HTMLInputElement | null>(null)
    const reveal = useContext(RevealContext)
    const finish = (next: string | null): void => {
        if (settled.current) return
        settled.current = true
        onDone(next)
    }
    // Not autoFocus (2026-12-01, the UI pass): a box made off the edge of the view would have the browser scroll the
    // clipped canvas under its own pan to show the field. The field takes focus where it is, and the canvas pans to its box.
    useEffect(() => {
        const input = field.current
        if (!input) return
        input.focus({ preventScroll: true })
        reveal(input.closest('[data-position]') ?? input)
    }, [reveal])
    return (
        <input ref={field} aria-label={label} defaultValue={value} maxLength={128} data-no-pan
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => finish(event.currentTarget.value)}
            onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Enter') finish(event.currentTarget.value)
                if (event.key === 'Escape') finish(null)
            }}
            className={cn('relative z-10 min-w-0 flex-1 rounded border border-[var(--stream-link)] bg-background px-1 outline-none', className)} />
    )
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
/** The room left around a box the canvas pans to. */
const REVEAL_MARGIN = 32
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/** Pans the canvas so a box on it is in view: a position just made, whose name is about to be typed. */
const RevealContext = createContext<(el: Element) => void>(() => {})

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

    const reveal = useCallback((target: Element) => {
        const [el, layer] = [viewRef.current, layerRef.current]
        if (!el || !layer || layer.offsetWidth === 0 || el.clientWidth === 0) return
        // A scroll the browser made for the same box is undone first: this pan is the one that shows it.
        if (el.scrollLeft !== 0) el.scrollLeft = 0
        if (el.scrollTop !== 0) el.scrollTop = 0
        // Where the box sits on the layer, whatever the layer's transform is at this moment: the view is worked out from the state, which may be ahead of the DOM.
        const [box, sheet] = [target.getBoundingClientRect(), layer.getBoundingClientRect()]
        const drawn = sheet.width / layer.offsetWidth
        if (!drawn) return
        const at = { x: (box.left - sheet.left) / drawn, y: (box.top - sheet.top) / drawn, w: box.width / drawn, h: box.height / drawn }
        setSettling(true)
        setView((v) => {
            const shift = (start: number, size: number, room: number): number => {
                if (start < REVEAL_MARGIN) return REVEAL_MARGIN - start
                // A box larger than the view shows its start.
                if (start + size > room - REVEAL_MARGIN) return Math.max(REVEAL_MARGIN - start, room - REVEAL_MARGIN - (start + size))
                return 0
            }
            const dx = shift(v.x + at.x * v.k, at.w * v.k, el.clientWidth)
            const dy = shift(v.y + at.y * v.k, at.h * v.k, el.clientHeight)
            return dx === 0 && dy === 0 ? v : { k: v.k, x: v.x + dx, y: v.y + dy }
        })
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
    // it: a button reached with Tab on a box off the edge. That scroll is the right move made the wrong way, so it is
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
                <RevealContext.Provider value={reveal}>{children}</RevealContext.Provider>
            </div>
        </div>
    )
}

// --- a position -------------------------------------------------------------------------

/** A small label beside a title or a name: "DRI", "Agent". */
export function ChartTag({ children, className, ...rest }: { children: ReactNode; className?: string } & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'className'>) {
    return <span {...rest} className={cn('shrink-0 rounded bg-muted px-1 py-px text-[10px] font-medium leading-4 text-muted-foreground', className)}>{children}</span>
}

/** Who holds a position: their face and name, with "Agent" for an agent, or "Open". */
export function PositionHolder({ position, member, orgId }: { position: Pick<Position, 'holder'>; member: Member | undefined; orgId: string }) {
    // There are no seats (2026-12-03): a box Harbor holds with no one in it says nothing of who is missing.
    if (!position.holder) return null
    const name = member ? memberLabel(member) : position.holder
    const agent = member?.kind === 'agent'
    return (
        <span className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
            <MemberAvatar orgId={orgId} avatarUrl={member?.avatarUrl} id={position.holder} name={name} size="sm" agent={agent} agentKind={member?.agentKind} />
            <span className="truncate">{name}</span>
            {agent && <ChartTag>Agent</ChartTag>}
        </span>
    )
}

/** What a position has in hand: a status dot and its task, a count, or "Idle". */
export function PositionWorkLine({ position, className }: { position: Pick<Position, 'holder' | 'liveTasks' | 'current'>; className?: string }) {
    const work = positionWork(position)
    return (
        <span className={cn('flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', className)}>
            {work.status ? <span aria-hidden="true" className="space-task-dot" data-status={work.status} /> : <span aria-hidden="true" className="space-chart-idle" />}
            <span className={cn('truncate', work.status && work.status !== 'open' && 'text-foreground/85')} title={work.text}>{work.text}</span>
            {work.more > 0 && <span className="shrink-0 tabular-nums" title={`${work.more} more open ${work.more === 1 ? 'task' : 'tasks'}`}>+{work.more}</span>}
        </span>
    )
}

/** Whether the holder of a position runs its channel: the DRI of its team's autonomous space (2026-12-02; the DRI is the channel's, never the team's). */
export function runsChannel(position: Pick<Position, 'holder' | 'teamId'>, teams: ReadonlyMap<string, Pick<Team, 'autonomous' | 'dri'>>): boolean {
    const team = position.teamId ? teams.get(position.teamId) : undefined
    return position.holder !== undefined && team?.autonomous === true && team.dri === position.holder
}

/** Whether a position is in an archived channel: nothing in it is changed until it is unarchived. */
const lockedOf = (position: Pick<Position, 'teamId'>, view: CanvasView): boolean => (position.teamId ? view.teams.get(position.teamId)?.archived === true : false)

/**
 * The line above a box, as something to click (2026-12-03): selected, Delete or Backspace disconnects it. It lies over
 * the line the stylesheet draws: the drop from the bar to a box beside a column, or the elbow into a box in one.
 */
function LineButton({ child, view, kind }: { child: Position; view: CanvasView; kind: 'drop' | 'elbow' }) {
    const edit = lockedOf(child, view) ? undefined : view.edit
    if (!edit || child.reportsTo === undefined) return null
    const above = view.chart.positions.find((p) => p.id === child.reportsTo)
    const selected = view.selectedLine === child.id
    return (
        <button type="button" data-line={child.id} data-selected={selected || undefined} aria-pressed={selected}
            aria-label={`Line from ${child.title} to ${above?.title ?? 'whom it reports to'}`}
            title={selected ? 'Delete or Backspace disconnects it' : 'Select the line'}
            onClick={(event) => { event.stopPropagation(); view.onSelectLine(selected ? undefined : child.id) }}
            className={cn('space-chart-line', kind === 'drop' ? 'space-chart-line-drop' : 'space-chart-line-elbow')} />
    )
}

function PositionBox({ position, view, folding, elbow = false }: { position: Position; view: CanvasView; /** The fold toggle, for a box with reports. */ folding?: ReactNode; /** It hangs in a column: its line is the elbow into it. */ elbow?: boolean }) {
    const member = position.holder ? view.members.get(position.holder) : undefined
    const kind = holderKind(position, view.members)
    const dim = (view.filter === 'people' && kind === 'agent') || (view.filter === 'agents' && kind === 'person')
    const edit = lockedOf(position, view) ? undefined : view.edit
    const [over, setOver] = useState(false)
    const renaming = edit?.renaming === position.id
    const team = position.teamId ? view.teams.get(position.teamId) : undefined
    const dri = runsChannel(position, view.teams)
    const loose = edit?.loose.has(position.id) === true
    const connect = (event: React.DragEvent): void => { event.stopPropagation(); edit?.onDragStart({ kind: 'position', id: position.id }, event) }
    return (
        <div data-position={position.id} data-empty={kind === 'open' || undefined} data-loose={loose || undefined} data-dim={dim} data-selected={view.selected === position.id}
            data-pending={(!loose && edit?.pending.positions.has(position.id)) || undefined} data-problem={edit?.problems.positions.has(position.id) || undefined} data-drop={over || undefined}
            draggable={!!edit && !renaming}
            onDragStart={edit ? connect : undefined}
            onDragEnd={edit?.onDragEnd}
            // A person or an agent dropped here reports to it; a box dropped here, or its handle, too, with everything under it.
            {...dropProps(edit, { kind: 'position', id: position.id }, over, setOver)}
            className={cn('space-chart-position flex flex-col gap-1 px-2.5 py-2', edit && 'cursor-grab active:cursor-grabbing')}>
            {elbow && <LineButton child={position} view={view} kind="elbow" />}
            <div className="flex min-w-0 items-center gap-1.5">
                {folding}
                {renaming ? (
                    <RenameInput value={position.title} label="Role" className="text-[13px] font-semibold leading-5" onDone={(value) => edit.onRename(position.id, value)} />
                ) : (
                    <button type="button" onClick={() => { if (!loose) view.onOpenPosition(position.id) }} onDoubleClick={edit ? () => edit.onStartRename(position.id) : undefined}
                        className="space-chart-open min-w-0 truncate text-left text-[13px] font-semibold leading-5 outline-none after:absolute after:inset-0 after:rounded-[10px]">
                        {position.title}
                    </button>
                )}
                {dri && team && <ChartTag data-position-dri className="bg-[var(--stream-you-wash)] text-[var(--stream-you-ink)]" title={`Runs #${team.spaceName} as its DRI`}>DRI</ChartTag>}
                {edit && <span className="relative z-10 ml-auto flex shrink-0 items-center">{edit.positionMenu(position)}</span>}
            </div>
            <span className="flex min-w-0 items-center gap-1.5">
                <PositionHolder position={position} member={member} orgId={view.orgId} />
                {/* Someone in more than one box: each after their first says which (2026-12-04), quiet as the Agent tag. */}
                {view.roles.has(position.id) && <ChartTag data-role-ordinal>{roleLabel(view.roles.get(position.id)!)}</ChartTag>}
            </span>
            {loose
                ? <p data-loose-note className="text-[11.5px] leading-snug text-[var(--stream-you-ink)]">Not connected — drag it onto whom it reports to</p>
                : position.holder && <PositionWorkLine position={position} />}
            {/* The handle: dragged onto another box, this one reports to it; onto the canvas, it goes to the top. */}
            {edit && !renaming && (
                <span draggable data-connect={position.id} role="img" aria-label={`Connect ${position.title}`} title="Drag onto whom it reports to"
                    onDragStart={connect} onDragEnd={edit.onDragEnd} className="space-chart-handle" />
            )}
        </div>
    )
}

// --- a named team ------------------------------------------------------------------------

/** What the autonomous mark says: who runs the channel, or that no one does yet. */
function autonomyLine(team: Pick<Team, 'spaceName' | 'dri'>, members: ReadonlyMap<string, Member>): string {
    const dri = team.dri ? members.get(team.dri) : undefined
    return team.dri
        ? `Autonomous: ${dri ? memberLabel(dri) : 'an agent'} runs #${team.spaceName} as its DRI`
        : `Autonomous: #${team.spaceName} has no DRI yet. One is named in its settings.`
}

/**
 * A team's label, a quiet strip over its head's box: its name, which opens its channel (in a draft the channel may
 * not exist yet, and the name is only a name), a lock and a dashed outline when the channel is private, the
 * channel's name when it is called something else, the autonomous mark, and the channel's open tasks.
 */
function TeamLabel({ team, view }: { team: Team; view: CanvasView }) {
    const Mark = team.visibility === 'private' ? Lock : Hash
    const counts = holdersLine(countHolders(spaces.positionsInTeam(view.chart, team.id), view.members))
    const opens = !view.edit || view.edit.inPlace
    return (
        <header data-team={team.id} data-private={team.visibility === 'private'} data-pending={view.edit?.pending.teams.has(team.id) || undefined} data-problem={view.edit?.problems.teams.has(team.id) || undefined}
            className="space-chart-team-label flex min-w-0 items-center gap-1" title={[team.purpose, counts].filter(Boolean).join('\n')}>
            <Mark aria-label={team.visibility === 'private' ? 'Private channel' : undefined} aria-hidden={team.visibility === 'private' ? undefined : true} className="ml-1 size-3 shrink-0 text-muted-foreground" />
            {opens ? (
                <button type="button" title={`Open #${team.spaceName}`} onClick={() => view.onOpenChannel(team.spaceId)} className="min-w-0 truncate text-left text-[12.5px] font-semibold leading-5 hover:underline focus-visible:underline focus-visible:outline-none">
                    {team.name}
                </button>
            ) : <span className="min-w-0 truncate text-[12.5px] font-semibold leading-5">{team.name}</span>}
            {/* Its channel, when the team is called something else: one shared with other teams, or renamed (2026-12-02). */}
            {team.spaceName !== team.name && <span data-team-channel className="min-w-0 shrink truncate text-[11px] text-muted-foreground" title={`Its channel is #${team.spaceName}`}>in #{team.spaceName}</span>}
            <span className="min-w-0 flex-1" />
            {team.autonomous && (
                <span data-team-autonomous role="img" aria-label="Autonomous channel" title={autonomyLine(team, view.members)} className="inline-flex shrink-0 items-center text-[var(--stream-you-ink)]">
                    <Bot aria-hidden="true" className="size-3.5" />
                </span>
            )}
            {team.archived && <ChartTag>Archived</ChartTag>}
            <span data-team-tasks className="inline-flex shrink-0 items-center gap-1 pr-1 text-[11px] tabular-nums text-muted-foreground" title={`${team.liveTasks} open ${team.liveTasks === 1 ? 'task' : 'tasks'} in #${team.spaceName}`} aria-label={`${team.liveTasks} open ${team.liveTasks === 1 ? 'task' : 'tasks'}`}>
                <ListTodo aria-hidden="true" className="size-3" />{team.liveTasks}
            </span>
        </header>
    )
}

// --- the tree ------------------------------------------------------------------------------

/** A box with its label when it heads a team: the node of the tree. */
function PositionHead({ position, view, below }: { position: Position; view: CanvasView; /** How many boxes are under it. */ below: number }) {
    const team = spaces.teamHeadedBy(view.chart, position.id)
    const collapsed = view.collapsed.has(position.id)
    // Boxes are drawn in the order they were made, so one renamed does not move; a team's label can change its width, so the view follows a rename.
    const reveal = useContext(RevealContext)
    const panel = useRef<HTMLElement | null>(null)
    const named = useRef(position.title)
    const editing = view.edit !== undefined
    useEffect(() => {
        if (named.current === position.title) return
        named.current = position.title
        if (editing && panel.current) reveal(panel.current)
    }, [position.title, editing, reveal])
    const folding = below > 0 ? (
        <button type="button" aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${position.title}`} aria-expanded={!collapsed} onClick={() => view.onToggleCollapsed(position.id)}
            className="relative z-10 -ml-1 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)]">
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </button>
    ) : undefined
    return (
        <section ref={panel} {...(team ? { 'aria-label': `Team ${team.name}` } : {})} data-head={position.id} data-archived={team?.archived || undefined} className="space-chart-head flex flex-col gap-1">
            {team && <TeamLabel team={team} view={view} />}
            {position.reportsToHidden && <p className="px-1 text-[11px] italic text-muted-foreground">reports to someone you can’t see</p>}
            <PositionBox position={position} view={view} folding={folding} />
            {collapsed && below > 0 && <p data-folded className="px-1 text-[11px] text-muted-foreground">{below} more folded</p>}
        </section>
    )
}

/** The reports of a box with none of their own: one column that hangs from it, each on the column's rail. */
function ReportColumn({ position, leaves, view }: { position: Position; leaves: readonly Position[]; view: CanvasView }) {
    return (
        <div role="group" aria-label={`Reports to ${position.title}`} data-reports={position.id} className="space-chart-staff flex flex-col">
            {leaves.map((leaf) => <PositionBox key={leaf.id} position={leaf} view={view} elbow />)}
        </div>
    )
}

function PositionNode({ position, view, depth }: { position: Position; view: CanvasView; depth: number }) {
    const collapsed = view.collapsed.has(position.id)
    const reports = depth > 200 ? [] : spaces.directReports(view.chart, position.id)
    const below = positionsBelow(view.chart.positions, position.id).length
    // Reports with none of their own hang in one column; those with reports, or heading a team, are nodes beside it.
    const leaves = reports.filter((r) => !view.chart.positions.some((p) => p.reportsTo === r.id) && !view.chart.teams.some((t) => t.headId === r.id))
    const branches = reports.filter((r) => !leaves.includes(r))
    const open = !collapsed && (leaves.length > 0 || branches.length > 0)
    return (
        <li className="space-chart-node">
            {depth > 0 && <LineButton child={position} view={view} kind="drop" />}
            <PositionHead position={position} view={view} below={below} />
            {open && (
                <ul className="space-chart-children">
                    {leaves.length > 0 && <li className="space-chart-node"><ReportColumn position={position} leaves={leaves} view={view} /></li>}
                    {branches.map((child) => <PositionNode key={child.id} position={child} view={view} depth={depth + 1} />)}
                </ul>
            )}
        </li>
    )
}

// --- the canvas -----------------------------------------------------------------------------

/**
 * A draft that opens with changes already in it (a proposal's, a template's) starts on the first of them: on a chart
 * wider than its window what a proposal adds is otherwise somewhere off the right edge.
 */
function RevealFirstPending() {
    const reveal = useContext(RevealContext)
    const anchor = useRef<HTMLSpanElement | null>(null)
    useEffect(() => {
        const first = anchor.current?.closest('.space-chart-layer')?.querySelector('[data-pending="true"]')
        if (first) reveal(first)
        // Once, as the canvas opens: after that the view is the reader's own.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return <span ref={anchor} hidden />
}

/** What every box on the canvas is drawn from. */
interface CanvasView {
    orgId: string
    chart: Chart
    /** The chart's teams by id, for what a box asks of its channel. */
    teams: ReadonlyMap<string, Team>
    /** Which box is someone's 2nd, 3rd… role (2026-12-04). */
    roles: ReadonlyMap<string, number>
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    selected: string | undefined
    collapsed: ReadonlySet<string>
    /** The line clicked, by the box below it. */
    selectedLine: string | undefined
    onSelectLine: (positionId: string | undefined) => void
    onOpenPosition: (positionId: string) => void
    onOpenChannel: (spaceId: string) => void
    onToggleCollapsed: (positionId: string) => void
    /** Present while the chart can be changed. */
    edit?: ChartEdit
}

export function ChartCanvas({ orgId, chart, members, filter, selected, onOpenPosition, onOpenChannel, viewport, onZoom, edit }: {
    orgId: string
    chart: Chart
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    /** The position whose panel is open. */
    selected?: string
    onOpenPosition: (positionId: string) => void
    /** A team's name opens its channel: the space's id. */
    onOpenChannel: (spaceId: string) => void
    viewport?: Ref<ChartViewportHandle>
    onZoom?: (scale: number) => void
    /** The chart can be changed: boxes are dragged, dropped on, renamed, and carry menus. */
    edit?: ChartEdit
}) {
    const [over, setOver] = useState(false)
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
    const [selectedLine, setSelectedLine] = useState<string | undefined>(undefined)
    // A selected line is disconnected with Delete or Backspace, as anything selected on a canvas is deleted; Escape lets it go.
    useEffect(() => {
        if (!selectedLine || !edit) return
        const onKey = (event: KeyboardEvent): void => {
            if ((event.target as Element | null)?.closest?.('input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
            if (event.key === 'Escape') setSelectedLine(undefined)
            if (event.key !== 'Delete' && event.key !== 'Backspace') return
            event.preventDefault()
            setSelectedLine(undefined)
            edit.onDisconnect(selectedLine)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [selectedLine, edit])
    const toggle = (set: ReadonlySet<string>, key: string): Set<string> => {
        const next = new Set(set)
        if (!next.delete(key)) next.add(key)
        return next
    }
    const view = useMemo<CanvasView>(() => ({
        orgId, chart, members, filter, selected, collapsed, selectedLine, onOpenPosition, onOpenChannel, edit,
        teams: new Map(chart.teams.map((t) => [t.id, t])),
        // A loose box is in the page only: it is no one's role yet.
        roles: roleOrdinals({ positions: chart.positions.filter((p) => !isLoose(p.id)) }),
        onSelectLine: setSelectedLine,
        onToggleCollapsed: (id) => setCollapsed((set) => toggle(set, id)),
    }), [orgId, chart, members, filter, selected, collapsed, selectedLine, onOpenPosition, onOpenChannel, edit])
    const roots = spaces.rootPositions(chart)
    return (
        <ChartViewport handle={viewport} onZoom={onZoom} aria-label="Org chart canvas" role="group" data-drop={over || undefined}
            // The empty canvas: a person dropped here is at the top of the chart; an agent, a loose box.
            {...dropProps(edit, { kind: 'canvas' }, over, setOver)}>
            <ul className="space-chart-forest">
                {roots.map((p) => <PositionNode key={p.id} position={p} view={view} depth={0} />)}
            </ul>
            {edit && <RevealFirstPending />}
        </ChartViewport>
    )
}
