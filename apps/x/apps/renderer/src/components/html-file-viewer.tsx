import { useFileViewerSource } from './file-viewer-source'
import { useEffect, useMemo, useState } from 'react'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { AlertCircleIcon, ExternalLinkIcon, FileTextIcon, Loader2Icon } from 'lucide-react'

const MAX_SIZE_BYTES = 5 * 1024 * 1024

type ViewerState =
  | { kind: 'loading' }
  | { kind: 'loaded' }
  | { kind: 'empty' }
  | { kind: 'tooLarge'; sizeMB: number }
  | { kind: 'error'; message: string }

interface HtmlFileViewerProps {
  path: string
}

export function HtmlFileViewer({ path }: HtmlFileViewerProps) {
  const source = useFileViewerSource()
  const [state, setState] = useState<ViewerState>({ kind: 'loading' })
  const [iframeLoaded, setIframeLoaded] = useState(false)
  const iframeSrc = useMemo(() => source.url(path), [path, source])
  // The web app (2026-10-12) has no protocol to serve a document's folder from,
  // and a sandboxed frame without allow-same-origin isn't controlled by its
  // service worker. So the document goes in as srcdoc, in the same sandbox:
  // HTML and inline styles render, relative files don't, and a script can't
  // reach the page. The page's CSP, which srcdoc inherits, also blocks inline
  // script in production.
  const [srcdoc, setSrcdoc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setState({ kind: 'loading' })
    setIframeLoaded(false)

    ;(async () => {
      try {
        const stat = await source.stat({ path })
        if (cancelled) return
        if (stat.kind !== 'file') {
          setState({ kind: 'error', message: 'Selected path is not a file.' })
          return
        }
        if (stat.size > MAX_SIZE_BYTES) {
          setState({ kind: 'tooLarge', sizeMB: stat.size / (1024 * 1024) })
          return
        }
        if (stat.size === 0) {
          setState({ kind: 'empty' })
          return
        }
        if (!LOCAL_RUNTIME) {
          const doc = await source.read({ path, encoding: 'utf8' })
          if (cancelled) return
          setSrcdoc(doc.data)
        }
        setState({ kind: 'loaded' })
      } catch (err) {
        if (cancelled) return
        const message = err instanceof Error ? err.message : String(err)
        setState({ kind: 'error', message })
      }
    })()

    return () => {
      cancelled = true
    }
  }, [path, source])

  if (state.kind === 'error') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
        <AlertCircleIcon className="size-6 text-destructive" />
        <p className="text-base font-medium text-foreground">Could not load preview</p>
        <p className="max-w-md text-sm">{state.message}</p>
        <p className="text-sm opacity-60">{path}</p>
      </div>
    )
  }

  if (state.kind === 'empty') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-muted-foreground">
        <FileTextIcon className="size-6" />
        <p className="text-base">This file is empty</p>
      </div>
    )
  }

  if (state.kind === 'tooLarge') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <FileTextIcon className="size-6" />
        <p className="text-base font-medium text-foreground">File too large to preview</p>
        <p className="text-sm">
          {state.sizeMB.toFixed(1)} MB — preview limit is {(MAX_SIZE_BYTES / (1024 * 1024)).toFixed(0)} MB.
        </p>
        <button
          type="button"
          onClick={() => {
            void source.open({ path })
          }}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-accent"
        >
          <ExternalLinkIcon className="size-3.5" />
          Open in system
        </button>
      </div>
    )
  }

  // Serve via the `app://workspace/<rel-path>` protocol so the iframe has a
  // proper base URL — relative `<link>`, `<img>`, `<script>` references next
  // to the file resolve correctly (the path-traversal guard in
  // resolveWorkspacePath already gates the protocol handler).
  return (
    <div className="relative h-full w-full">
      {state.kind === 'loaded' && (
        <iframe
          key={path}
          {...(LOCAL_RUNTIME ? { src: iframeSrc } : { srcDoc: srcdoc ?? '' })}
          // `allow-popups` lets `target="_blank"` links reach the main process
          // window-open handler, which routes them to the system browser. Plain
          // links (same-frame navigations) are handled there via
          // `will-frame-navigate`. No `allow-same-origin` — the doc stays
          // origin-isolated.
          sandbox="allow-scripts allow-popups"
          // A page that sets no background is drawn on white, as in a browser, in either appearance:
          // `light` pins paper to the light palette (2026-12-07, consistent-ui theme).
          className="light h-full w-full border-0 bg-background"
          title="HTML preview"
          onLoad={() => setIframeLoaded(true)}
        />
      )}
      {(state.kind === 'loading' || !iframeLoaded) && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" />
          <p className="text-base">Rendering preview…</p>
        </div>
      )}
    </div>
  )
}
