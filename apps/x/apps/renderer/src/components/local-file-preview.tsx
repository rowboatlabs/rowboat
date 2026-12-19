import { useEffect, useMemo, useRef, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import { DocumentFileViewer } from './document-file-viewer'
import { FileViewerSourceContext } from './file-viewer-source'
import { createLocalFileSource, type LocalFilePreview as Preview } from '@/lib/local-file-source'
import { getViewerType } from '@/lib/file-types'
import { toast } from '@/components/kit/toast'
import { IconButton } from '@/components/kit/button'
import { EmptyState, ErrorState, LoadingState, PaneHeader } from '@/components/kit/page'

/** Same document column and format viewers as Spaces attachments. */
export function LocalFilePreview({ path, onClose }: { path: string; onClose: () => void }) {
  const [name, setName] = useState<string | null>(null)
  return <section aria-label="File preview" className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
    <PaneHeader className="gap-2 px-3 text-sm text-muted-foreground">
      <span className="min-w-0 flex-1 truncate font-mono text-ink-secondary" title={path}>{name ?? path.split(/[\\/]/).pop()}</span>
      <IconButton type="button" label="Open in Finder" size="sm" onClick={() => { void window.ipc.invoke('shell:showItemInFolder', { path }).catch((e) => toast.error(String(e))) }}><FolderOpen /></IconButton>
      <IconButton type="button" label="Close file preview" size="sm" onClick={onClose}><X /></IconButton>
    </PaneHeader>
    <LocalFilePreviewBody path={path} onLoaded={(file) => setName(file.name)} />
  </section>
}

/**
 * The viewer alone, for a caller with its own chrome: the email reader's
 * attachment preview (2026-12-19) steps through a thread's files in one.
 */
export function LocalFilePreviewBody({ path, onLoaded }: { path: string; onLoaded?: (file: Preview) => void }) {
  const [file, setFile] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const onLoadedRef = useRef(onLoaded)
  onLoadedRef.current = onLoaded
  useEffect(() => {
    let cancelled = false
    let url: string | undefined
    setFile(null)
    setError(null)
    const release = (url: string) => { void window.ipc.invoke('shell:releaseFilePreview', { url }).catch(() => {}) }
    void window.ipc.invoke('shell:previewFile', { path }).then((file) => {
      if (cancelled) { release(file.url); return }
      url = file.url
      setFile(file)
      onLoadedRef.current?.(file)
    }).catch((error) => { if (!cancelled) setError(error instanceof Error ? error.message : 'Could not open file') })
    return () => { cancelled = true; if (url) release(url) }
  }, [path])
  const source = useMemo(() => file ? createLocalFileSource(file) : null, [file])
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
    {error ? <ErrorState align="center" title="Could not open this file">{error}</ErrorState> : source && file ?
      <FileViewerSourceContext.Provider value={source}>{getViewerType(file.name)
        ? <DocumentFileViewer path={file.name} />
        : <LocalTextPreview file={file} />}</FileViewerSourceContext.Provider>
      : <LoadingState align="center" label="Loading preview…" />}
  </div>
}
function LocalTextPreview({ file }: { file: Preview }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const supported = /\.(md|txt|json|ya?ml|xml|log|[cm]?[jt]sx?|py|sh|css|sql|toml|ini|rs|go|java|c|h|cpp)$/i.test(file.name)
  useEffect(() => {
    if (!supported) return
    const controller = new AbortController()
    void fetch(file.url, { signal: controller.signal, headers: { Range: 'bytes=0-999999' } }).then(async (r) => {
      if (!r.ok) throw new Error('Could not load preview')
      const blob = await r.blob()
      const text = await blob.slice(0, 1_000_000).text()
      if (!controller.signal.aborted) setText(text)
    }).catch(() => { if (!controller.signal.aborted) setError(true) })
    return () => controller.abort()
  }, [file.url, supported])
  if (!supported) return <EmptyState align="center" title="No preview for this kind of file">Use Open in Finder to locate the file.</EmptyState>
  if (error) return <ErrorState align="center" title="Could not load this preview" />
  if (text === null) return <LoadingState align="center" label="Loading preview…" />
  return <div>{file.size > 1_000_000 && <p className="px-4 text-sm text-muted-foreground">Showing the first 1 MB.</p>}<pre className="whitespace-pre-wrap break-words p-4 text-sm">{text}</pre></div>
}
