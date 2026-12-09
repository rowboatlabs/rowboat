import { useFileViewerSource } from './file-viewer-source'
import { useEffect, useState } from 'react'
import { ExternalLinkIcon, FileVideoIcon } from 'lucide-react'
import { Button } from '@/components/kit/button'

interface VideoFileViewerProps {
  path: string
}

type State = 'loading' | 'ready' | 'error'

export function VideoFileViewer({ path }: VideoFileViewerProps) {
  const source = useFileViewerSource()
  const [state, setState] = useState<State>('loading')

  useEffect(() => {
    setState('loading')
  }, [path])

  const src = source.url(path)

  if (state === 'error') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <FileVideoIcon className="size-6" />
        <p className="text-base font-medium text-foreground">Cannot play this video</p>
        <p className="max-w-md text-sm">
          The codec or container format isn&apos;t supported by Chromium (e.g. WMV, AVI, or some MKV files).
        </p>
        <Button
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
    // The letterbox around a video stays dark in either appearance, as a player's does (2026-12-07, consistent-ui theme).
    <div className="dark flex h-full w-full items-center justify-center bg-ground">
      <video
        key={path}
        src={src}
        controls
        className="max-h-full max-w-full"
        onLoadedMetadata={() => setState('ready')}
        onError={() => setState('error')}
      />
    </div>
  )
}
