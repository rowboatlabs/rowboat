import { useFileViewerSource } from './file-viewer-source'
import { useState } from 'react'
import { ExternalLinkIcon, FileTextIcon, Loader2Icon } from 'lucide-react'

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

  const src = source.url(path)

  if (state === 'error') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <FileTextIcon className="size-6" />
        <p className="text-base font-medium text-foreground">Cannot preview this PDF</p>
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

  return (
    <div className="relative h-full w-full">
      <iframe
        src={src}
        className="h-full w-full border-0 bg-background"
        title="PDF preview"
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
      />
      {state === 'loading' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
          <Loader2Icon className="size-6 animate-spin" />
          <p className="text-base">Loading PDF…</p>
        </div>
      )}
    </div>
  )
}
