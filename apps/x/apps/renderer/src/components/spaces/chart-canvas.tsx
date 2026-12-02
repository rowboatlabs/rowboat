import { createContext, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Bot, ChevronDown, ChevronRight, Hash, ListTodo, Lock } from 'lucide-react'
import { spaces } from '@x/shared'
import { MemberAvatar } from '@/components/spaces/atoms'
import { memberLabel } from '@/lib/spaces-direct'
import { childPods, countHolders, holderKind, holdersLine, podsBelow, positionRows, positionWork, runLabel, topPods, type PositionRow } from '@/lib/spaces-chart'
import { cn } from '@/lib/utils'
import '@/styles/spaces-chart.css'

// The org chart's canvas (2026-12-01, "pods, org charts and tasks"): a forest
// drawn top down as a tree of positions, people and agents, where a line is
// who reports to whom. A pod is the label on its lead (see "a pod" below).
// The tree is laid out by the browser (nested lists, lines as borders:
// spaces-chart.css), and the whole of it sits on one layer that pans and
// zooms, the hand-built way: a translate and a scale on that layer, no
// canvas library.
//
// Everything asked of the chart is asked of the protocol (`positionsIn`,
// `leadOf`), so the draft, which is the same shape, draws through here too.
//
// A pod points at its channel (2026-12-02, "by default each pod is a separate
// autonomous channel"): boxes are keyed by the pod's id, and its name opens
// its channel. The label says when the channel is autonomous and, when it is
// called something else (a channel shared with other pods), names it; the box
// of the position whose holder is the channel's DRI says DRI. The autonomy
// chart's drops that acted at once (an agent dropped on the canvas making a
// space, anyone dropped on a space joining it, an agent dropped on a DRI
// running it: 2026-12-02, 01d65d22 and 8e703810) are gone with it: here a
// member dropped on a position fills it in the draft, and joins the pod's
// channel when the draft is applied.
// While a draft is open (`edit`) the same boxes are dragged, dropped on,
// renamed where they stand and carry a menu; what a drop or a menu does is
// the draft's business, not the canvas's.

type Chart = spaces.Chart
type Pod = spaces.Pod
type Position = spaces.Position
type Member = spaces.Member

/** Whose positions stand out: everyone's, or one kind with the other dimmed. */
export type ChartFilter = 'everyone' | 'people' | 'agents'

/** What is being dragged: a block or a member from the palette, or a box already on the canvas. */
export type ChartDrag = { kind: 'new-pod' } | { kind: 'new-position' } | { kind: 'member'; id: string } | { kind: 'position'; id: string } | { kind: 'pod'; id: string }
/** Where it can land: the empty canvas, a pod, a position, or a folded row of positions. */
export type ChartDropTarget = { kind: 'canvas' } | { kind: 'pod'; id: string } | { kind: 'position'; id: string } | { kind: 'run'; podId: string; title: string }

/** What the canvas needs while a draft is open. Everything here is the draft's: the canvas only says what was dropped where. */
export interface ChartEdit {
    /** The boxes the draft made or changed. */
    pending: { pods: ReadonlySet<string>; positions: ReadonlySet<string> }
    /** The boxes something is wrong with, that the app can already see. */
    problems: { pods: ReadonlySet<string>; positions: ReadonlySet<string> }
    onDragStart: (drag: ChartDrag, event: React.DragEvent) => void
    onDragEnd: () => void
    /** Whether what is being dragged can land here. */
    accepts: (target: ChartDropTarget) => boolean
    /** `copy`: a modifier key was held, which duplicates a position instead of moving it. */
    onDrop: (target: ChartDropTarget, copy: boolean) => void
    /** The box whose name is being typed where it stands. */
    renaming: { kind: 'pod' | 'position'; id: string } | null
    onStartRename: (kind: 'pod' | 'position', id: string) => void
    /** null: the typing was abandoned. */
    onRename: (kind: 'pod' | 'position', id: string, value: string | null) => void
    /** The menu on a box, so nothing needs a drag. */
    podMenu: (pod: Pod) => ReactNode
    positionMenu: (position: Position) => ReactNode
    /**
     * The chart itself is being edited, not a draft of it (2026-12-02, Arjun: "editable in place"): a pod's name
     * opens its channel as on a chart that is only read, so it is renamed from its menu.
     */
    inPlace?: boolean
}

/** The props that make an element a place to drop on. A box that takes a drag stops it there, so a pod under the pointer never also counts as empty canvas. */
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
        reveal(input.closest('[data-position], [data-pod]') ?? input)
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

/** Pans the canvas so a box on it is in view: a pod or a position a draft just made, whose name is about to be typed. */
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
                <RevealContext.Provider value={reveal}>{children}</RevealContext.Provider>
            </div>
        </div>
    )
}

// --- a position -------------------------------------------------------------------------

/** A small label beside a title or a name: "Lead", "Agent". */
export function ChartTag({ children, className, ...rest }: { children: ReactNode; className?: string } & Omit<React.HTMLAttributes<HTMLSpanElement>, 'children' | 'className'>) {
    return <span {...rest} className={cn('shrink-0 rounded bg-muted px-1 py-px text-[10px] font-medium leading-4 text-muted-foreground', className)}>{children}</span>
}

/** Who holds a position: their face and name, with "Agent" for an agent, or "Open". */
export function PositionHolder({ position, member, orgId }: { position: Pick<Position, 'holder'>; member: Member | undefined; orgId: string }) {
    if (!position.holder) return <span className="text-[12.5px] text-muted-foreground">Open</span>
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

function PositionBox({ position, view, locked = false }: { position: Position; view: CanvasView; /** Its pod is archived: nothing in it is changed. */ locked?: boolean }) {
    const member = position.holder ? view.members.get(position.holder) : undefined
    // The DRI is the channel's (2026-12-02): marked on the box of the position its holder has in this pod.
    const pod = view.pods.get(position.podId)
    const dri = position.holder !== undefined && pod?.autonomous === true && pod.dri === position.holder
    const kind = holderKind(position, view.members)
    const dim = (view.filter === 'people' && kind === 'agent') || (view.filter === 'agents' && kind === 'person')
    const edit = locked ? undefined : view.edit
    const [over, setOver] = useState(false)
    const renaming = edit?.renaming?.kind === 'position' && edit.renaming.id === position.id
    return (
        <div data-position={position.id} data-open={kind === 'open'} data-dim={dim} data-selected={view.selected === position.id}
            data-pending={edit?.pending.positions.has(position.id) || undefined} data-problem={edit?.problems.positions.has(position.id) || undefined} data-drop={over || undefined}
            draggable={!!edit && !renaming}
            onDragStart={edit ? (event) => { event.stopPropagation(); edit.onDragStart({ kind: 'position', id: position.id }, event) } : undefined}
            onDragEnd={edit?.onDragEnd}
            // A member dropped here takes the position; anything else is for the pod around it.
            {...dropProps(edit, { kind: 'position', id: position.id }, over, setOver, false)}
            className={cn('space-chart-position flex flex-col gap-1 px-2.5 py-2', edit && 'cursor-grab active:cursor-grabbing')}>
            <div className="flex min-w-0 items-center gap-1.5">
                {renaming ? (
                    <RenameInput value={position.title} label="Position title" className="text-[13px] font-semibold leading-5" onDone={(value) => edit.onRename('position', position.id, value)} />
                ) : (
                    <button type="button" onClick={() => view.onOpenPosition(position.id)} onDoubleClick={edit ? () => edit.onStartRename('position', position.id) : undefined}
                        className="space-chart-open min-w-0 truncate text-left text-[13px] font-semibold leading-5 outline-none after:absolute after:inset-0 after:rounded-[10px]">
                        {position.title}
                    </button>
                )}
                {position.lead && <ChartTag>Lead</ChartTag>}
                {dri && pod && <ChartTag data-position-dri className="bg-[var(--stream-you-wash)] text-[var(--stream-you-ink)]" title={`Runs #${pod.spaceName} as its DRI`}>DRI</ChartTag>}
                {edit && <span className="relative z-10 ml-auto flex shrink-0 items-center">{edit.positionMenu(position)}</span>}
            </div>
            <PositionHolder position={position} member={member} orgId={view.orgId} />
            <PositionWorkLine position={position} />
        </div>
    )
}

/** Several positions with one title, as one row that opens: "SDR × 5, 2 open". */
function PositionRun({ run, view, locked = false }: { run: Extract<PositionRow, { kind: 'run' }>; view: CanvasView; locked?: boolean }) {
    const podId = run.positions[0]!.podId
    const key = `${podId}/${run.title}`
    const edit = locked ? undefined : view.edit
    const [over, setOver] = useState(false)
    // A row stays open while one of its positions is the one selected, or the one being named.
    const open = view.openRuns.has(key) || run.positions.some((p) => p.id === view.selected || (edit?.renaming?.kind === 'position' && edit.renaming.id === p.id))
    const marked = (set: ReadonlySet<string> | undefined): true | undefined => (!open && run.positions.some((p) => set?.has(p.id)) ? true : undefined)
    const held = run.positions.filter((p) => p.holder)
    const kinds = run.positions.map((p) => holderKind(p, view.members))
    const dim = (view.filter === 'people' && !kinds.includes('person') && !kinds.includes('open')) || (view.filter === 'agents' && !kinds.includes('agent') && !kinds.includes('open'))
    return (
        <div className="flex flex-col gap-1.5">
            <button type="button" aria-expanded={open} data-run={run.title} data-dim={!open && dim} onClick={() => view.onToggleRun(key)}
                data-pending={marked(edit?.pending.positions)} data-problem={marked(edit?.problems.positions)} data-drop={over || undefined}
                // Folded, the row takes a member for its first open position.
                {...(open ? {} : dropProps(edit, { kind: 'run', podId, title: run.title }, over, setOver, false))}
                className="space-chart-position flex min-h-9 w-full items-center gap-2 px-2.5 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)]">
                <span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug [overflow-wrap:anywhere]">{runLabel(run)}</span>
                {!open && held.length > 0 && (
                    <span aria-hidden="true" className="flex shrink-0 -space-x-1">
                        {held.slice(0, 4).map((p) => {
                            const m = view.members.get(p.holder!)
                            return <MemberAvatar key={p.id} orgId={view.orgId} avatarUrl={m?.avatarUrl} id={p.holder!} name={m ? memberLabel(m) : p.holder!} size="sm" agent={m?.kind === 'agent'} agentKind={m?.agentKind} className="ring-1 ring-background" />
                        })}
                    </span>
                )}
                {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
            </button>
            {open && run.positions.map((position) => <PositionBox key={position.id} position={position} view={view} locked={locked} />)}
        </div>
    )
}

// --- a pod ---------------------------------------------------------------------------------
//
// A pod is a label on its lead, not a box around its people (Arjun, 2026-12-01: "tree of ppl and a pod as label";
// the chart was a tree of pod boxes until then). Nobody reports to a pod. They report to its lead, and that is what the
// lines now join: the lead's box is the node, the pod's name rides on it, the positions in the pod hang from the lead
// in one column, and the leads of the pods under it hang beside that column from the same bar. The chart is the same
// chart and Harbor the same Harbor; only the drawing changed, so the rule it draws is still that a pod's lead is the
// one with reports.

/** What the autonomous mark says: who runs the channel, or that no one does yet. */
function autonomyLine(pod: Pick<Pod, 'spaceName' | 'dri'>, members: ReadonlyMap<string, Member>): string {
    const dri = pod.dri ? members.get(pod.dri) : undefined
    return pod.dri
        ? `Autonomous: ${dri ? memberLabel(dri) : 'an agent'} runs #${pod.spaceName} as its DRI`
        : `Autonomous: #${pod.spaceName} has no DRI yet. One is named in its settings.`
}

/** The pod's label and its lead: the node of the tree, and in a draft what is dragged and dropped on as the pod. */
function PodHead({ pod, view, staff }: { pod: Pod; view: CanvasView; /** How many positions the pod has besides its lead. */ staff: number }) {
    const positions = spaces.positionsIn(view.chart, pod.id)
    const lead = spaces.leadOf(view.chart, pod.id)
    const below = podsBelow(view.chart.pods, pod.id).length
    const collapsed = view.collapsed.has(pod.id)
    const counts = holdersLine(countHolders(positions, view.members))
    const Mark = pod.visibility === 'private' ? Lock : Hash
    // An archived pod is not changed, only removed (harbor CONTRACT.md, What a batch must leave): it is not dragged or
    // renamed. It keeps its menu, and stays a place to drop: a pod can go under it, and the draft says what it takes.
    const edit = pod.archived ? undefined : view.edit
    const [over, setOver] = useState(false)
    const renaming = edit?.renaming?.kind === 'pod' && edit.renaming.id === pod.id
    // Pods are drawn in name order, so one renamed in a draft may now stand somewhere else on the chart: the view goes
    // with it (2026-12-01, the UI pass), where it used to be left looking at the place the pod had been.
    const reveal = useContext(RevealContext)
    const panel = useRef<HTMLElement | null>(null)
    const named = useRef(pod.name)
    const drafting = view.edit !== undefined
    useEffect(() => {
        if (named.current === pod.name) return
        named.current = pod.name
        if (drafting && panel.current) reveal(panel.current)
    }, [pod.name, drafting, reveal])
    const folded = [
        ...(staff > 0 ? [`${staff} ${staff === 1 ? 'position' : 'positions'}`] : []),
        ...(below > 0 ? [`${below} ${below === 1 ? 'pod' : 'pods'}`] : []),
    ]
    return (
        <section ref={panel} aria-label={`Pod ${pod.name}`} data-pod={pod.id} data-private={pod.visibility === 'private'} data-archived={pod.archived}
            data-pending={view.edit?.pending.pods.has(pod.id) || undefined} data-problem={view.edit?.problems.pods.has(pod.id) || undefined} data-drop={over || undefined}
            draggable={!!edit && !renaming}
            onDragStart={edit ? (event) => { event.stopPropagation(); edit.onDragStart({ kind: 'pod', id: pod.id }, event) } : undefined}
            onDragEnd={edit?.onDragEnd}
            {...dropProps(view.edit, { kind: 'pod', id: pod.id }, over, setOver)}
            className={cn('space-chart-pod flex flex-col gap-1', edit && 'cursor-grab active:cursor-grabbing')}>
            {/* What the pod is for and who is in it are the label's tooltip: on the chart a pod is a name, and its people are the boxes. */}
            <header className="space-chart-pod-label flex min-w-0 items-center gap-1" title={[pod.purpose, counts].filter(Boolean).join('\n')}>
                <button type="button" aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${pod.name}`} aria-expanded={!collapsed} onClick={() => view.onToggleCollapsed(pod.id)}
                    className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)]">
                    {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                </button>
                <Mark aria-label={pod.visibility === 'private' ? 'Private pod' : undefined} aria-hidden={pod.visibility === 'private' ? undefined : true} className="size-3 shrink-0 text-muted-foreground" />
                {renaming ? (
                    <RenameInput value={pod.name} label="Pod name" className="text-[12.5px] font-semibold leading-5" onDone={(value) => edit.onRename('pod', pod.id, value)} />
                ) : view.edit && !view.edit.inPlace ? (
                    // In a draft the name is typed over where it stands; the space is opened from the chart as it is read.
                    <button type="button" title="Rename" onClick={edit ? () => edit.onStartRename('pod', pod.id) : undefined} className="min-w-0 truncate text-left text-[12.5px] font-semibold leading-5 focus-visible:underline focus-visible:outline-none">
                        {pod.name}
                    </button>
                ) : (
                    <button type="button" title={`Open #${pod.spaceName}`} onClick={() => view.onOpenPod(pod.spaceId)} className="min-w-0 truncate text-left text-[12.5px] font-semibold leading-5 hover:underline focus-visible:underline focus-visible:outline-none">
                        {pod.name}
                    </button>
                )}
                {/* Its channel, when the pod is called something else: one shared with other pods, or renamed (2026-12-02). */}
                {pod.spaceName !== pod.name && <span data-pod-channel className="min-w-0 shrink truncate text-[11px] text-muted-foreground" title={`Its channel is #${pod.spaceName}`}>in #{pod.spaceName}</span>}
                <span className="min-w-0 flex-1" />
                {pod.autonomous && (
                    <span data-pod-autonomous role="img" aria-label="Autonomous channel" title={autonomyLine(pod, view.members)} className="inline-flex shrink-0 items-center text-[var(--stream-you-ink)]">
                        <Bot aria-hidden="true" className="size-3.5" />
                    </span>
                )}
                {pod.archived && <ChartTag>Archived</ChartTag>}
                <span data-pod-tasks className="inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground" title={`${pod.liveTasks} open ${pod.liveTasks === 1 ? 'task' : 'tasks'} in #${pod.spaceName}`} aria-label={`${pod.liveTasks} open ${pod.liveTasks === 1 ? 'task' : 'tasks'}`}>
                    <ListTodo aria-hidden="true" className="size-3" />{pod.liveTasks}
                </span>
                {view.edit && <span className="flex shrink-0 items-center">{view.edit.podMenu(pod)}</span>}
            </header>
            {pod.parentHidden && <p className="px-1 text-[11px] italic text-muted-foreground">under a pod you can’t see</p>}
            {lead ? <PositionBox position={lead} view={view} locked={pod.archived} /> : <p className="rounded-[10px] border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground">No lead position</p>}
            {collapsed && folded.length > 0 && <p data-pod-folded className="px-1 text-[11px] text-muted-foreground">{folded.join(' · ')} folded</p>}
        </section>
    )
}

/** The positions in a pod besides its lead: one column that hangs from the lead, each row on the column's rail. In a draft it is the pod too, for whatever is dropped on it. */
function PodStaff({ pod, rows, view }: { pod: Pod; rows: readonly PositionRow[]; view: CanvasView }) {
    const [over, setOver] = useState(false)
    return (
        <div role="group" aria-label={`Positions in ${pod.name}`} data-pod-staff={pod.id} data-archived={pod.archived} data-drop={over || undefined}
            {...dropProps(view.edit, { kind: 'pod', id: pod.id }, over, setOver)}
            className="space-chart-staff flex flex-col">
            {rows.map((row) => (row.kind === 'one'
                ? <PositionBox key={row.position.id} position={row.position} view={view} locked={pod.archived} />
                : <PositionRun key={`run:${row.positions[0]!.id}`} run={row} view={view} locked={pod.archived} />))}
        </div>
    )
}

function PodNode({ pod, view, depth }: { pod: Pod; view: CanvasView; depth: number }) {
    const collapsed = view.collapsed.has(pod.id)
    const rows = positionRows(spaces.positionsIn(view.chart, pod.id).filter((p) => !p.lead))
    const staff = rows.reduce((sum, row) => sum + (row.kind === 'one' ? 1 : row.positions.length), 0)
    const children = collapsed || depth > 100 ? [] : childPods(view.chart.pods, pod.id)
    const column = !collapsed && rows.length > 0
    return (
        <li className="space-chart-node">
            <PodHead pod={pod} view={view} staff={staff} />
            {(column || children.length > 0) && (
                // Everyone who reports to the lead hangs from one bar: the pod's own positions first, as a column, then the leads of the pods under it.
                <ul className="space-chart-children">
                    {column && <li className="space-chart-node"><PodStaff pod={pod} rows={rows} view={view} /></li>}
                    {children.map((child) => <PodNode key={child.id} pod={child} view={view} depth={depth + 1} />)}
                </ul>
            )}
        </li>
    )
}

// --- the canvas -----------------------------------------------------------------------------

/**
 * A draft that opens with changes already in it (a proposal's, a template's) starts on the first of them: on a chart
 * wider than its window the pod a proposal adds is otherwise somewhere off the right edge, and the reviewer is shown
 * the part of the chart that does not change.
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
    /** The chart's pods by id, for what a box asks of its pod's channel. */
    pods: ReadonlyMap<string, Pod>
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    selected: string | undefined
    collapsed: ReadonlySet<string>
    openRuns: ReadonlySet<string>
    onOpenPosition: (positionId: string) => void
    onOpenPod: (spaceId: string) => void
    onToggleCollapsed: (podId: string) => void
    onToggleRun: (key: string) => void
    /** Present while a draft is open. */
    edit?: ChartEdit
}

export function ChartCanvas({ orgId, chart, members, filter, selected, onOpenPosition, onOpenPod, viewport, onZoom, edit }: {
    orgId: string
    chart: Chart
    members: ReadonlyMap<string, Member>
    filter: ChartFilter
    /** The position whose panel is open. */
    selected?: string
    onOpenPosition: (positionId: string) => void
    /** A pod's name opens its channel: the space's id. */
    onOpenPod: (spaceId: string) => void
    viewport?: Ref<ChartViewportHandle>
    onZoom?: (scale: number) => void
    /** A draft is open: boxes are dragged, dropped on, renamed, and carry menus. */
    edit?: ChartEdit
}) {
    const [over, setOver] = useState(false)
    const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
    const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(new Set())
    const toggle = (set: ReadonlySet<string>, key: string): Set<string> => {
        const next = new Set(set)
        if (!next.delete(key)) next.add(key)
        return next
    }
    const view = useMemo<CanvasView>(() => ({
        orgId, chart, members, pods: new Map(chart.pods.map((p) => [p.id, p])), filter, selected, collapsed, openRuns, onOpenPosition, onOpenPod, edit,
        onToggleCollapsed: (podId) => setCollapsed((set) => toggle(set, podId)),
        onToggleRun: (key) => setOpenRuns((set) => toggle(set, key)),
    }), [orgId, chart, members, filter, selected, collapsed, openRuns, onOpenPosition, onOpenPod, edit])
    const roots = topPods(chart.pods)
    return (
        <ChartViewport handle={viewport} onZoom={onZoom} aria-label="Org chart canvas" role="group" data-drop={over || undefined}
            // The empty canvas: a pod dropped here is a top-level one.
            {...dropProps(edit, { kind: 'canvas' }, over, setOver)}>
            <ul className="space-chart-forest">
                {roots.map((pod) => <PodNode key={pod.id} pod={pod} view={view} depth={0} />)}
            </ul>
            {edit && <RevealFirstPending />}
        </ChartViewport>
    )
}
