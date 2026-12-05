import { isValidElement, useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { Check, Copy, Maximize2, Minus, Plus } from 'lucide-react'
import { MermaidRenderer } from '@/components/mermaid-renderer'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

// A mermaid diagram in a Spaces message (2026-12-05). Streamdown's own block
// zoomed on the mouse wheel, so scrolling the thread over a diagram zoomed it
// instead, and its fullscreen was a fixed overlay with no portal, trapped in
// whichever pane the message sat in. This block is a picture in a frame: it
// fits the message's width and a capped height, the wheel scrolls the thread,
// and Expand opens a dialog over the whole app, the diagram fitted to it and
// zoomable there with buttons.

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
// width. Height auto keeps the aspect ratio; the cap keeps a tall flowchart
// from filling the thread, and Expand shows it full size.
const FIT_INLINE = '[&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:max-h-[28rem] [&_svg]:w-auto [&_svg]:max-w-full'
// In the dialog the width is set from the zoom; height follows the viewBox.
const SIZED_EXPANDED = '[&_svg]:block [&_svg]:h-auto [&_svg]:!max-w-none [&_svg]:w-[var(--diagram-width)]'

export function SpaceMermaid({ source }: { source: string }) {
    const [expanded, setExpanded] = useState(false)
    const [copied, setCopied] = useState(false)
    const copy = () => {
        void navigator.clipboard.writeText(source).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
        })
    }
    return (
        <div className="group/mermaid relative my-3 overflow-hidden rounded-lg border border-border bg-background" data-space-mermaid>
            <div className="absolute top-1.5 right-1.5 z-10 flex gap-0.5 rounded-md border border-border bg-background/90 p-0.5 opacity-0 shadow-sm transition-opacity group-hover/mermaid:opacity-100 focus-within:opacity-100">
                <button type="button" onClick={copy} title="Copy Mermaid source" aria-label="Copy Mermaid source" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                </button>
                <button type="button" onClick={() => setExpanded(true)} title="Expand" aria-label="Expand diagram" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                    <Maximize2 className="size-3.5" />
                </button>
            </div>
            {/* Clicking the picture expands it too; the toolbar's button is the keyboard's way. */}
            <div onClick={() => setExpanded(true)} className={cn('cursor-zoom-in p-4', FIT_INLINE)}>
                <MermaidRenderer source={source} />
            </div>
            <Dialog open={expanded} onOpenChange={setExpanded}>
                <DialogContent aria-describedby={undefined} className="flex h-[calc(100vh-4rem)] w-[calc(100vw-4rem)] max-w-none flex-col gap-3 p-6 sm:max-w-none">
                    <ExpandedDiagram source={source} />
                </DialogContent>
            </Dialog>
        </div>
    )
}

const ZOOM_STEP = 1.25

const sameSize = (s: { w: number; h: number } | null, w: number, h: number) => s !== null && s.w === w && s.h === h

/** The dialog's diagram: fitted to the box at first, then zoomed by the buttons, scrolling when larger. */
function ExpandedDiagram({ source }: { source: string }) {
    const boxRef = useRef<HTMLDivElement>(null)
    // The diagram's natural size, from its viewBox once mermaid has drawn it.
    const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
    const [box, setBox] = useState<{ w: number; h: number } | null>(null)
    const [zoom, setZoom] = useState<number | null>(null) // null: fit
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
    const fit = natural && box ? Math.min(box.w / natural.w, box.h / natural.h) : 1
    const scale = zoom ?? fit
    const style = natural ? ({ '--diagram-width': `${Math.round(natural.w * scale)}px` } as CSSProperties) : undefined
    const btn = 'rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40'
    return (
        <>
            <div className="flex items-center gap-1 pr-8">
                <DialogTitle className="mr-auto text-sm font-medium text-muted-foreground">Diagram</DialogTitle>
                <button type="button" className={btn} aria-label="Zoom out" title="Zoom out" onClick={() => setZoom(scale / ZOOM_STEP)} disabled={scale < 0.1}><Minus className="size-4" /></button>
                <button type="button" className="min-w-14 rounded px-2 py-1 text-xs tabular-nums text-muted-foreground hover:bg-muted hover:text-foreground" title="Fit to window" onClick={() => setZoom(null)}>
                    {zoom === null ? 'Fit' : `${Math.round(scale * 100)}%`}
                </button>
                <button type="button" className={btn} aria-label="Zoom in" title="Zoom in" onClick={() => setZoom(scale * ZOOM_STEP)} disabled={scale > 8}><Plus className="size-4" /></button>
            </div>
            {/* m-auto centres a diagram smaller than the box and lets a larger one scroll from its top-left. */}
            <div ref={boxRef} className="flex min-h-0 flex-1 overflow-auto">
                <div className={cn('m-auto', SIZED_EXPANDED)} style={style}>
                    <MermaidRenderer source={source} />
                </div>
            </div>
        </>
    )
}
