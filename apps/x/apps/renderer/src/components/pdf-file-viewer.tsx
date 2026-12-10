import { useFileViewerSource } from './file-viewer-source'
import { useEffect, useState } from 'react'
import { fetchBlob } from '@/lib/spaces-presentation'
import { ExternalLinkIcon, FileTextIcon } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { Spinner } from '@/components/kit/page'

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
  const src = usePdfFrameSrc(url, () => setState('error'))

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

  return (
    <div className="relative h-full w-full">
      {src && <iframe
        src={src}
        className="h-full w-full border-0 bg-background"
        title="PDF preview"
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
      />}
      {state === 'loading' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
          <Spinner size="xl" />
          <p className="text-base">Loading PDF…</p>
        </div>
      )}
    </div>
  )
}

/**
 * The URL the iframe loads. The desktop's app:// URLs load as they are. On the
 * web a blob is a Harbor URL, and the page's CSP has `frame-src 'none'` while
 * Harbor serves every non-image as an attachment under `default-src 'none'`,
 * so framing it directly never rendered (2026-12-10). The bytes come in on the
 * session cookie instead and the iframe loads a `blob:` URL typed as a PDF,
 * which only the browser's PDF viewer can draw, and which the CSP allows.
 */
function usePdfFrameSrc(url: string, onError: () => void): string | null {
  const remote = /^https?:/i.test(url)
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!remote) return
    const controller = new AbortController()
    let created: string | null = null
    void (async () => {
      try {
        const response = await fetchBlob(url, { signal: controller.signal })
        if (!response.ok) throw new Error(`PDF fetch failed: ${response.status}`)
        const bytes = await response.arrayBuffer()
        if (controller.signal.aborted) return
        created = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
        setObjectUrl(created)
      } catch {
        if (!controller.signal.aborted) onError()
      }
    })()
    return () => {
      controller.abort()
      if (created) URL.revokeObjectURL(created)
    }
    // onError is a fresh closure each render; the fetch belongs to the URL.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, remote])
  return remote ? objectUrl : url
}
