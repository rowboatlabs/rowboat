import { useFileViewerSource } from './file-viewer-source'
import { useEffect, useState } from 'react'
import { ExternalLinkIcon, FileAudioIcon } from 'lucide-react'
import { Button } from '@/components/kit/button'

interface AudioFileViewerProps {
  path: string
}

type State = 'loading' | 'ready' | 'error'

function basename(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx >= 0 ? path.slice(idx + 1) : path
}

export function AudioFileViewer({ path }: AudioFileViewerProps) {
  const source = useFileViewerSource()
  const [state, setState] = useState<State>('loading')

  useEffect(() => {
    setState('loading')
  }, [path])

  const src = source.url(path)

  if (state === 'error') {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-6 text-center text-muted-foreground">
        <FileAudioIcon className="size-6" />
        <p className="text-base font-medium text-foreground">Cannot play this audio file</p>
        <p className="max-w-md text-sm">The codec or container format isn&apos;t supported.</p>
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
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-muted/30 px-6">
      <FileAudioIcon className="size-10 text-muted-foreground" />
      <p className="max-w-md truncate text-base font-medium text-foreground" title={path}>
        {basename(path)}
      </p>
      <audio
        key={path}
        src={src}
        controls
        className="w-full max-w-lg"
        onLoadedMetadata={() => setState('ready')}
        onError={() => setState('error')}
      />
    </div>
  )
}
