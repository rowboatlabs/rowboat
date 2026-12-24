import { useEffect, useRef, useState } from 'react'
import { Pressable } from '@/components/kit/button'
import { loadPdfJs } from '@/lib/pdfjs'
import { fetchBlob } from '@/lib/spaces-presentation'

const THUMB_WIDTH = 240

/**
 * A PDF shared in a message shows its first page where it is (2026-12-24, Arjun in
 * rowboat: "add a preview for PDFs uploaded"), the way a video plays in place. Drawn
 * with the same pdf.js as the full viewer, so the web's frame policy is no obstacle.
 * The bytes are fetched only once the message scrolls near view; tapping opens the
 * full preview. A PDF that won't load or draw renders nothing, leaving its card.
 */
export function BlobPdfThumbnail({ src, name, onOpen }: { src: string; name: string; onOpen?: () => void }) {
    const frame = useRef<HTMLSpanElement>(null)
    const canvas = useRef<HTMLCanvasElement>(null)
    const [visible, setVisible] = useState(false)
    const [aspect, setAspect] = useState(11 / 8.5)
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
                setAspect(base.height / base.width)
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
        <span ref={frame} className="block">
            {/* Exception (kit/button): the page itself is the control, like an image tile. */}
            <Pressable
                type="button"
                onClick={onOpen}
                aria-label={`Preview ${name}`}
                className="block cursor-pointer overflow-hidden rounded-lg bg-content-paper ring-1 ring-border hover:ring-ring"
                style={{ width: THUMB_WIDTH, height: Math.min(Math.round(THUMB_WIDTH * aspect), 320) }}
            >
                <canvas
                    ref={canvas}
                    data-testid="pdf-thumbnail"
                    className={state === 'ready' ? 'block' : 'block opacity-0'}
                    style={{ width: THUMB_WIDTH, height: Math.round(THUMB_WIDTH * aspect) }}
                />
            </Pressable>
        </span>
    )
}
