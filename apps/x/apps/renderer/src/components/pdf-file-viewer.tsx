import { useFileViewerSource } from './file-viewer-source'
import { useEffect, useState } from 'react'
import { fetchBlob } from '@/lib/spaces-presentation'
import { ExternalLinkIcon, FileTextIcon } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { LoadingState } from '@/components/kit/page'
import { PdfCanvasView } from './pdf-canvas-view'

interface PdfFileViewerProps {
  path: string
}

type State = 'loading' | 'ready' | 'error'

export function PdfFileViewer({ path }: PdfFileViewerProps) {
  // 2026-10-08, CI #1198: reset on navigation without an effect overwriting a fast iframe load.
  return <PdfPreview key={path} path={path} />
}

function PdfPreview({ path }: PdfFileViewerProps) {
  const source = useFileViewerSource()
  const [state, setState] = useState<State>('loading')

  const url = source.url(path)
  const remote = /^https?:/i.test(url)
  const bytes = useRemotePdf(remote ? url : null, () => setState('error'))

  if (state === 'error') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <FileTextIcon className="size-6" />
        <p className="text-base font-medium text-foreground">Cannot preview this PDF</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void source.open({ path })
          }}
        >
          <ExternalLinkIcon />
          Open in system
        </Button>
      </div>
    )
  }

  // On the web the page draws the PDF itself (2026-12-23); the desktop frames its app:// URL.
  if (remote) {
    return bytes
      ? <PdfCanvasView bytes={bytes} onError={() => setState('error')} />
      : <LoadingState align="center" label="Loading PDF…" />
  }

  return (
    <div className="relative h-full w-full">
      {<iframe
        src={url}
        className="h-full w-full border-0 bg-background"
        title="PDF preview"
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
      />}
      {state === 'loading' && (
        <div className="absolute inset-0 flex bg-background"><LoadingState align="center" label="Loading PDF…" className="flex-1 justify-center" /></div>
      )}
    </div>
  )
}

/**
 * A web PDF's bytes, fetched on the session cookie. Harbor serves every non-image as an
 * attachment under `default-src 'none'`, so the page can't frame the Harbor URL itself
 * (2026-12-10). Until 2026-12-23 the bytes became a `blob:` URL for the browser's own PDF
 * viewer, which a browser or an extension that frames that viewer had blocked; now the page
 * draws them with pdf.js (`pdf-canvas-view.tsx`).
 */
function useRemotePdf(url: string | null, onError: () => void): ArrayBuffer | null {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null)
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetchBlob(url, { signal: controller.signal })
        if (!response.ok) throw new Error(`PDF fetch failed: ${response.status}`)
        const buffer = await response.arrayBuffer()
        if (!controller.signal.aborted) setBytes(buffer)
      } catch {
        if (!controller.signal.aborted) onError()
      }
    })()
    return () => controller.abort()
    // onError is a fresh closure each render; the fetch belongs to the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])
  return bytes
}
