import { useEffect, useState } from 'react'
import { ArrowLeft, BadgeCheck, ExternalLink, Info, RotateCw, UploadCloud } from 'lucide-react'
import type { rowboatApp } from '@x/shared'
import { appOpened } from '@/lib/analytics'
import { AppDetail } from '@/components/apps/app-detail'
import { PublishDialog } from '@/components/apps/publish-dialog'
import { Button, IconButton } from '@/components/kit/button'
import { PaneHeader } from '@/components/kit/page'

// Full-height iframe on the app's own origin (spec §6.6). No sandbox attr —
// per-app browser origins are the isolation boundary. Toolbar: back, reload,
// open-in-browser, detail panel.

export function AppFrame({ app, onBack }: { app: rowboatApp.AppSummary; onBack: () => void }) {
  const [reloadNonce, setReloadNonce] = useState(0)
  const [showDetail, setShowDetail] = useState(false)
  const [showPublish, setShowPublish] = useState(false)
  // Load watchdog: if the iframe hasn't fired `load` within the deadline,
  // surface a visible retry state instead of a silent blank pane.
  const [loadState, setLoadState] = useState<'loading' | 'ok' | 'stuck'>('loading')
  const title = app.manifest?.name ?? app.folder

  useEffect(() => {
    appOpened(app.folder)
  }, [app.folder])

  // Reset the watchdog when the target changes (adjust-during-render pattern).
  const [watchKey, setWatchKey] = useState(`${app.folder}:${reloadNonce}`)
  if (watchKey !== `${app.folder}:${reloadNonce}`) {
    setWatchKey(`${app.folder}:${reloadNonce}`)
    setLoadState('loading')
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setLoadState((s) => (s === 'loading' ? 'stuck' : s))
    }, 6000)
    return () => window.clearTimeout(timer)
  }, [watchKey])

  // Stuck diagnosis: the usual cause is the apps server not being reachable
  // yet (it starts with the main process; on a fresh launch or a quick
  // relaunch the first iframe load can beat it). Say when the server itself
  // is the problem.
  const [serverDown, setServerDown] = useState(false)
  useEffect(() => {
    if (loadState !== 'stuck') return
    let cancelled = false
    void window.ipc.invoke('apps:serverStatus', {}).then((s) => {
      if (!cancelled) setServerDown(!s.running)
    }).catch(() => { /* status probe is best-effort */ })
    return () => { cancelled = true }
  }, [loadState])

  return (
    <div className="flex h-full flex-col">
      <PaneHeader className="gap-2 px-3">
        <Button
          variant="ghost"
          onClick={onBack}
        >
          <ArrowLeft />
          Apps
        </Button>
        <span className="flex-1 truncate text-base font-medium">{title}</span>
        <IconButton
          label="Reload"
          tooltip="Reload"
          onClick={() => setReloadNonce((n) => n + 1)}
        >
          <RotateCw />
        </IconButton>
        <IconButton
          label="Open in browser"
          tooltip="Open in browser"
          onClick={() => window.open(app.origin, '_blank')}
        >
          <ExternalLink />
        </IconButton>
        {app.kind === 'local' && (
          app.publish ? (
            <Button
              variant="ghost"
              tooltip={`Published as ${app.publish.repo} — view details`}
              onClick={() => setShowDetail(true)}
            >
              <BadgeCheck className="text-success" /> Published
            </Button>
          ) : (
            <Button
              variant="ghost"
              tooltip="Publish this app"
              onClick={() => setShowPublish(true)}
            >
              <UploadCloud /> Publish
            </Button>
          )
        )}
        <IconButton
          label="App details"
          tooltip="App details"
          aria-pressed={showDetail}
          onClick={() => setShowDetail((v) => !v)}
        >
          <Info />
        </IconButton>
      </PaneHeader>
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          <iframe
            key={reloadNonce}
            title={title}
            src={`${app.origin}/`}
            onLoad={() => setLoadState('ok')}
            // Mic (voice-capable apps) + autoplay delegated into the app's
            // origin; the session permission handler still gates "media".
            allow="microphone; autoplay"
            className="h-full w-full border-0 bg-background"
          />
          {loadState === 'stuck' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/95 text-base">
              <div className="text-muted-foreground">
                {serverDown ? 'The Rowboat apps server is still starting up.' : 'This app is taking too long to load.'}
              </div>
              <Button
                variant="outline"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Retry
              </Button>
              <div className="max-w-xs text-center text-sm text-muted-foreground">
                If it still doesn&apos;t load, go back to Apps and open it again.
              </div>
              <div className="font-mono text-sm text-muted-foreground">{app.origin}</div>
            </div>
          )}
        </div>
        {showDetail && (
          <div className="w-80 shrink-0 border-l border-border">
            <AppDetail folder={app.folder} onClose={() => setShowDetail(false)} />
          </div>
        )}
      </div>
      {showPublish && (
        <PublishDialog
          folder={app.folder}
          appName={title}
          onClose={() => setShowPublish(false)}
          onPublished={() => setShowDetail(true)}
        />
      )}
    </div>
  )
}
