import { useEffect, useRef, useState } from 'react'
import { Pressable } from '@/components/kit/button'
import { loadPdfJs } from '@/lib/pdfjs'
import { fetchBlob } from '@/lib/spaces-presentation'

// Drawn at the card's widest; the canvas scales down with a narrower card.
const THUMB_WIDTH = 420
// The top of the page, as Slack shows it: enough to recognise the document.
const THUMB_HEIGHT = 240

/**
 * The top of a shared PDF's first page, the body of its card in a message (2026-12-24,
 * Arjun in rowboat: "add a preview for PDFs uploaded"). Drawn with the same pdf.js as the
 * full viewer, so the web's frame policy is no obstacle. The bytes are fetched only once
 * the message scrolls near view; tapping opens the full preview. A PDF that won't load or
 * draw renders nothing, leaving the card's header.
 */
export function BlobPdfThumbnail({ src, onOpen }: { src: string; onOpen?: () => void }) {
    const frame = useRef<HTMLSpanElement>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const [visible, setVisible] = useState(false)
    const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')

    useEffect(() => {
        const el = frame.current
        if (!el || visible) return
        if (typeof IntersectionObserver === 'undefined') { setVisible(true); return }
        const observer = new IntersectionObserver((seen) => {
            if (seen.some((s) => s.isIntersecting)) setVisible(true)
        }, { rootMargin: '400px 0px' })
        observer.observe(el)
        return () => observer.disconnect()
    }, [visible])

    useEffect(() => {
        if (!visible) return
        const controller = new AbortController()
        let cancelled = false
        let destroy: (() => Promise<void>) | null = null
        let task: { cancel: () => void } | null = null
        void (async () => {
            try {
                const response = await fetchBlob(src, { signal: controller.signal })
                if (!response.ok) throw new Error('Could not load PDF')
                const data = new Uint8Array(await response.arrayBuffer())
                const pdfjs = await loadPdfJs()
                if (cancelled) return
                // No eval: the page's policy forbids it (see pdf-canvas-view.tsx).
                const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise
                destroy = () => doc.destroy()
                if (cancelled) return void doc.destroy()
                const page = await doc.getPage(1)
                const el = canvas.current
                if (cancelled || !el) return
                const base = page.getViewport({ scale: 1 })
                const ratio = window.devicePixelRatio || 1
                const viewport = page.getViewport({ scale: (THUMB_WIDTH / base.width) * ratio })
                el.width = Math.floor(viewport.width)
                el.height = Math.floor(viewport.height)
                const render = page.render({ canvas: el, viewport })
                task = render
                await render.promise
                if (!cancelled) setState('ready')
            } catch {
                if (!cancelled) setState('failed')
            }
        })()
        return () => {
            cancelled = true
            controller.abort()
            task?.cancel()
            void destroy?.()
        }
    }, [src, visible])

    if (state === 'failed') return null
    return (
        <span ref={frame} className="block border-t border-border">
            {/* Exception (kit/button): the page itself is the control, like an image tile. Not named: the header is. */}
            <Pressable
                type="button"
                tabIndex={-1}
                aria-hidden
                onClick={onOpen}
                className="block w-full cursor-pointer overflow-hidden bg-content-paper"
                style={{ height: THUMB_HEIGHT }}
            >
                <canvas
                    ref={canvas}
                    data-testid="pdf-thumbnail"
                    className={state === 'ready' ? 'block w-full' : 'block w-full opacity-0'}
                />
            </Pressable>
        </span>
    )
}
