import { isValidElement, useEffect, useRef, useState, type JSX, type PointerEvent as ReactPointerEvent } from 'react'
import { Check, Copy, Maximize2, Minus, Plus } from 'lucide-react'
import { MermaidRenderer } from '@/components/mermaid-renderer'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { cn } from '@/lib/utils'

// A mermaid diagram in a Spaces message (2026-12-05). Streamdown's own block
// zoomed on the mouse wheel, so scrolling the thread over a diagram zoomed it
// instead, and its fullscreen was a fixed overlay with no portal, trapped in
// whichever pane the message sat in. This block is a picture in a frame: it
// fits the message's width and a capped height, the wheel scrolls the thread,
// and Expand opens a dialog over the whole app, the diagram fitted to it.
// There the wheel (and a trackpad pinch) zooms toward the cursor and a drag
// pans, as a map does: the dialog holds nothing else to scroll (2026-12-05).

/** A mermaid fence as a framed diagram; any other `<pre>` passes through. */
export function SpacePre(props: JSX.IntrinsicElements['pre'] & { node?: unknown }) {
    // react-markdown passes its hast node; it is not a DOM attribute.
    const { children, ...rest } = props
    delete rest.node
    if (isValidElement(children)) {
        const code = children.props as { className?: unknown; children?: unknown }
        if (typeof code.className === 'string' && code.className.includes('language-mermaid') && typeof code.children === 'string' && code.children.trim()) {
            return <SpaceMermaid source={code.children.trim()} />
        }
    }
    return <pre {...rest}>{children}</pre>
}

// Mermaid writes width="100%" with an inline max-width of the diagram's natural
// width, so the preview fits the message's width without ever growing past
// 100%. A tall diagram is clipped at the cap, not shrunk to fit it: its top
// stays readable, and a fade says there is more (Ramnique, 2026-12-05).
const FIT_INLINE = '[&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:w-full'
// In the dialog the diagram is drawn at its natural size and scaled by a transform.
const NATURAL_SIZE = '[&>div]:h-full [&_svg]:block [&_svg]:h-full [&_svg]:w-full [&_svg]:!max-w-none'

export function SpaceMermaid({ source }: { source: string }) {
    const [expanded, setExpanded] = useState(false)
    const [copied, setCopied] = useState(false)
    // Whether the diagram runs past the preview's cap, read again as it draws and as the pane resizes.
    const previewRef = useRef<HTMLDivElement>(null)
    const [clipped, setClipped] = useState(false)
    useEffect(() => {
        const el = previewRef.current
        if (!el) return
        const read = () => setClipped(el.scrollHeight > el.clientHeight + 1)
        read()
        const resize = new ResizeObserver(read)
        resize.observe(el)
        const drawn = new MutationObserver(read)
        drawn.observe(el, { childList: true, subtree: true })
        return () => { resize.disconnect(); drawn.disconnect() }
    }, [])
    const copy = () => {
        void navigator.clipboard.writeText(source).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
        })
    }
    return (
        <div className="group/mermaid relative my-3 overflow-hidden rounded-lg border border-border bg-background" data-space-mermaid>
            <div className="absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border border-border bg-background/90 p-0.5 opacity-0 shadow-sm transition-opacity group-hover/mermaid:opacity-100 focus-within:opacity-100">
                <button type="button" onClick={copy} title="Copy Mermaid source" aria-label="Copy Mermaid source" className="rounded-xs p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </button>
                <button type="button" onClick={() => setExpanded(true)} title="Expand" aria-label="Expand diagram" className="rounded-xs p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <Maximize2 className="size-3.5" />
                </button>
            </div>
            {/* Clicking the picture expands it too; the toolbar's button is the keyboard's way. */}
            <div ref={previewRef} onClick={() => setExpanded(true)} className={cn('max-h-[28rem] cursor-zoom-in overflow-hidden p-4', FIT_INLINE)}>
                <MermaidRenderer source={source} />
            </div>
            {clipped && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-20 items-end justify-center bg-gradient-to-t from-background via-background/80 to-transparent pb-2">
                    <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-sm text-muted-foreground shadow-sm">Click to expand</span>
                </div>
            )}
            <Dialog open={expanded} onOpenChange={setExpanded}>
                <DialogContent aria-describedby={undefined} className="flex h-[calc(100vh-4rem)] w-[calc(100vw-4rem)] max-w-none flex-col gap-3 p-6 sm:max-w-none">
                    <ExpandedDiagram source={source} />
                </DialogContent>
            </Dialog>
        </div>
    )
}

const ZOOM_STEP = 1.25
const MIN_SCALE = 0.05
const MAX_SCALE = 10

type Size = { w: number; h: number }
type View = { s: number; x: number; y: number }

const sameSize = (a: Size | null, w: number, h: number) => a !== null && a.w === w && a.h === h

/** The scale and offset that fit the whole diagram in the box, centred. */
function fitView(natural: Size, box: Size): View {
    const s = Math.min(box.w / natural.w, box.h / natural.h)
    return { s, x: (box.w - natural.w * s) / 2, y: (box.h - natural.h * s) / 2 }
}

/** Scale by `factor` keeping the point (cx, cy) of the box where it is. */
function zoomAt(v: View, factor: number, cx: number, cy: number): View {
    const s = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.s * factor))
    const k = s / v.s
    return { s, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }
}

/** The dialog's diagram: fitted at first; the wheel zooms toward the cursor, a drag pans, the buttons zoom about the centre. */
function ExpandedDiagram({ source }: { source: string }) {
    const boxRef = useRef<HTMLDivElement>(null)
    // The diagram's natural size, from its viewBox once mermaid has drawn it.
    const [natural, setNatural] = useState<Size | null>(null)
    const [box, setBox] = useState<Size | null>(null)
    const [view, setView] = useState<View | null>(null) // null: fit
    const [dragging, setDragging] = useState(false)
    useEffect(() => {
        const el = boxRef.current
        if (!el) return
        const read = () => {
            // Only a real change re-renders: a re-render that wrote the box again would loop.
            setBox((prev) => sameSize(prev, el.clientWidth, el.clientHeight) ? prev : { w: el.clientWidth, h: el.clientHeight })
            const vb = el.querySelector('svg')?.viewBox.baseVal
            if (vb && vb.width > 0 && vb.height > 0) setNatural((prev) => sameSize(prev, vb.width, vb.height) ? prev : { w: vb.width, h: vb.height })
        }
        read()
        const resize = new ResizeObserver(read)
        resize.observe(el)
        const drawn = new MutationObserver(read)
        drawn.observe(el, { childList: true, subtree: true })
        return () => { resize.disconnect(); drawn.disconnect() }
    }, [])
    const current: View | null = view ?? (natural && box ? fitView(natural, box) : null)
    const currentRef = useRef(current)
    useEffect(() => { currentRef.current = current })

    // React's onWheel is passive and can't stop the page from scrolling, so the listener is the DOM's own.
    useEffect(() => {
        const el = boxRef.current
        if (!el) return
        const onWheel = (e: WheelEvent) => {
            const v = currentRef.current
            if (!v) return
            e.preventDefault()
            const lines = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1
            // A pinch arrives as ctrl+wheel with small deltas, so it zooms faster per unit.
            const factor = Math.exp(-e.deltaY * lines * (e.ctrlKey ? 0.01 : 0.002))
            const r = el.getBoundingClientRect()
            setView(zoomAt(v, factor, e.clientX - r.left, e.clientY - r.top))
        }
        el.addEventListener('wheel', onWheel, { passive: false })
        return () => el.removeEventListener('wheel', onWheel)
    }, [])

    const drag = useRef<{ id: number; x: number; y: number; from: View } | null>(null)
    const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (e.button !== 0 || !current) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: current }
        setDragging(true)
    }
    const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        setView({ ...d.from, x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y })
    }
    // A double click fits again. Pointer capture swallows the browser's own dblclick, so two
    // presses that didn't move, close together, count as one.
    const lastTap = useRef(0)
    const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = drag.current
        drag.current = null
        setDragging(false)
        if (!d || e.type !== 'pointerup' || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return
        if (e.timeStamp - lastTap.current < 350) { setView(null); lastTap.current = 0 } else lastTap.current = e.timeStamp
    }

    const zoomCentre = (factor: number) => { if (current && box) setView(zoomAt(current, factor, box.w / 2, box.h / 2)) }
    const btn = 'rounded-xs p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40'
    return (
        <>
            <div className="flex items-center gap-1 pr-8">
                <DialogTitle className="mr-auto text-base font-medium text-muted-foreground">Diagram</DialogTitle>
                <span className="mr-2 text-sm text-muted-foreground">Scroll to zoom · drag to move</span>
                <button type="button" className={btn} aria-label="Zoom out" title="Zoom out" onClick={() => zoomCentre(1 / ZOOM_STEP)} disabled={!current || current.s <= MIN_SCALE}><Minus className="size-4" /></button>
                <button type="button" className="min-w-14 rounded-xs px-2 py-1 text-sm tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground" title="Fit to window" onClick={() => setView(null)}>
                    {view === null ? 'Fit' : `${Math.round(view.s * 100)}%`}
                </button>
                <button type="button" className={btn} aria-label="Zoom in" title="Zoom in" onClick={() => zoomCentre(ZOOM_STEP)} disabled={!current || current.s >= MAX_SCALE}><Plus className="size-4" /></button>
            </div>
            <div
                ref={boxRef}
                data-testid="diagram-viewport"
                className={cn('relative min-h-0 flex-1 touch-none overflow-hidden rounded-md bg-muted/30 select-none', dragging ? 'cursor-grabbing' : 'cursor-grab')}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
            >
                <div
                    className={cn('absolute top-0 left-0 origin-top-left', NATURAL_SIZE, !current && 'invisible')}
                    style={natural && current ? { width: natural.w, height: natural.h, transform: `translate(${current.x}px, ${current.y}px) scale(${current.s})` } : undefined}
                >
                    <MermaidRenderer source={source} />
                </div>
            </div>
        </>
    )
}
