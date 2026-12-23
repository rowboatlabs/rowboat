import { useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { IconButton } from '@/components/kit/button'
import { LoadingState } from '@/components/kit/page'

/**
 * A PDF drawn in the page with pdf.js (2026-12-23, Gagan in rowboat: "This content is blocked"
 * on the web). The web app used to hand the bytes to the browser's own PDF viewer in a frame,
 * and a browser or extension that draws that viewer in a frame of its own (Adobe Acrobat's
 * does) is refused by the page's `frame-src blob:`. Canvases need nothing the policy forbids:
 * the worker is one of the page's own scripts. Pages draw as they come into view.
 */

async function loadPdfJs() {
    const [pdfjs, worker] = await Promise.all([
        import('pdfjs-dist'),
        import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ])
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default
    return pdfjs
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

export function PdfCanvasView({ bytes, onError }: { bytes: ArrayBuffer; onError: () => void }) {
    const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
    const [zoom, setZoom] = useState(2)
    const [width, setWidth] = useState(0)
    const scroller = useRef<HTMLDivElement>(null)

    useEffect(() => {
        let cancelled = false
        let loaded: PDFDocumentProxy | null = null
        void loadPdfJs()
            // A copy: pdf.js hands the buffer to its worker, which detaches it.
            // No eval: the page's policy forbids it, and pdf.js draws fonts without it.
            .then((pdfjs) => pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)), isEvalSupported: false }).promise)
            .then((d) => {
                loaded = d
                if (cancelled) void d.destroy()
                else setDoc(d)
            })
            .catch(() => { if (!cancelled) onError() })
        return () => {
            cancelled = true
            void loaded?.destroy()
        }
        // onError is a fresh closure each render; the document belongs to the bytes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bytes])

    // Pages fit the pane's width at 100%, and follow it when the pane resizes.
    useEffect(() => {
        const el = scroller.current
        if (!el) return
        const observer = new ResizeObserver(() => setWidth(el.clientWidth))
        observer.observe(el)
        setWidth(el.clientWidth)
        return () => observer.disconnect()
    }, [doc])

    if (!doc) return <LoadingState align="center" label="Loading PDF…" />
    const scale = ZOOMS[zoom]!
    const pageWidth = Math.max(200, Math.floor((width - 64) * scale))
    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5 text-sm text-muted-foreground">
                <span className="tabular-nums">{doc.numPages === 1 ? '1 page' : `${doc.numPages} pages`}</span>
                <span className="ml-auto flex items-center gap-1">
                    <IconButton label="Zoom out" size="sm" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><Minus /></IconButton>
                    <span className="w-12 text-center tabular-nums">{Math.round(scale * 100)}%</span>
                    <IconButton label="Zoom in" size="sm" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}><Plus /></IconButton>
                </span>
            </div>
            <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-muted/40" data-testid="pdf-pages">
                <div className="flex w-max min-w-full flex-col items-center gap-4 p-6">
                    {width > 0 && Array.from({ length: doc.numPages }, (_, i) => (
                        <PdfPage key={i} doc={doc} number={i + 1} width={pageWidth} root={scroller.current} />
                    ))}
                </div>
            </div>
        </div>
    )
}

function PdfPage({ doc, number, width, root }: { doc: PDFDocumentProxy; number: number; width: number; root: Element | null }) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const [aspect, setAspect] = useState(11 / 8.5)
    const [visible, setVisible] = useState(number === 1)

    useEffect(() => {
        const el = canvas.current
        if (!el || visible) return
        const observer = new IntersectionObserver((seen) => {
            if (seen.some((s) => s.isIntersecting)) setVisible(true)
        }, { root, rootMargin: '600px 0px' })
        observer.observe(el)
        return () => observer.disconnect()
    }, [root, visible])

    useEffect(() => {
        if (!visible) return
        let cancelled = false
        let task: { cancel: () => void; promise: Promise<void> } | null = null
        void doc.getPage(number).then((page) => {
            if (cancelled || !canvas.current) return
            const base = page.getViewport({ scale: 1 })
            setAspect(base.height / base.width)
            const ratio = window.devicePixelRatio || 1
            const viewport = page.getViewport({ scale: (width / base.width) * ratio })
            const el = canvas.current
            el.width = Math.floor(viewport.width)
            el.height = Math.floor(viewport.height)
            task = page.render({ canvas: el, viewport })
            task.promise.catch(() => {})
        })
        return () => {
            cancelled = true
            task?.cancel()
        }
    }, [doc, number, width, visible])

    return (
        <canvas ref={canvas} aria-label={`Page ${number}`} className="block bg-content-paper shadow-sm ring-1 ring-border"
            style={{ width, height: Math.round(width * aspect) }} />
    )
}
