import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Github, Loader2, XCircle } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { NativeSelect } from '@/components/kit/input'
import { Spinner } from '@/components/kit/page'

// Publish dialog (spec §14): device-flow sign-in → confirmation → step
// progress (§11.2 step names) → success links / typed error (name_taken gets
// an inline hint to rename and retry). With `published` the dialog runs the
// UPDATE path instead (§11.3: version bump + new release, no registry) —
// re-running first-publish on a published app always fails with name_taken.

type Phase = 'auth' | 'device' | 'confirm' | 'publishing' | 'done' | 'error'
type Increment = 'patch' | 'minor' | 'major'

export function PublishDialog({ folder, appName, published, onClose, onPublished }: {
  folder: string
  appName: string
  /** App already has a publish record — run publish-update instead. */
  published?: boolean
  onClose: () => void
  onPublished: () => void
}) {
  const [phase, setPhase] = useState<Phase>('auth')
  const [login, setLogin] = useState<string | undefined>()
  const [userCode, setUserCode] = useState('')
  const [steps, setSteps] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [increment, setIncrement] = useState<Increment>('patch')
  const [result, setResult] = useState<{ repoUrl?: string; releaseUrl: string; prUrl?: string; status: string; version?: string } | null>(null)
  const pollTimer = useRef<number | null>(null)

  useEffect(() => {
    void (async () => {
      const s = await window.ipc.invoke('githubAuth:status', {})
      if (s.signedIn) {
        setLogin(s.login)
        setPhase('confirm')
      }
    })()
    return () => { if (pollTimer.current) window.clearInterval(pollTimer.current) }
  }, [])

  useEffect(() => {
    return window.ipc.on('apps:progress', ({ folder: f, step }) => {
      if (f === folder) setSteps((prev) => (prev.includes(step) ? prev : [...prev, step]))
    })
  }, [folder])

  const startSignIn = async () => {
    setError(null)
    try {
      const r = await window.ipc.invoke('githubAuth:start', {})
      setUserCode(r.userCode)
      setPhase('device')
      pollTimer.current = window.setInterval(() => {
        void (async () => {
          const p = await window.ipc.invoke('githubAuth:poll', {})
          if (p.status === 'authorized') {
            if (pollTimer.current) window.clearInterval(pollTimer.current)
            setLogin(p.login)
            setPhase('confirm')
          } else if (p.status === 'expired' || p.status === 'denied') {
            if (pollTimer.current) window.clearInterval(pollTimer.current)
            setError(p.status === 'expired' ? 'The code expired — start again.' : 'Authorization was denied.')
            setPhase('auth')
          }
        })().catch((e: unknown) => {
          // A hard failure (bad client config, network) must surface, not spin.
          if (pollTimer.current) window.clearInterval(pollTimer.current)
          setError(e instanceof Error ? e.message : String(e))
          setPhase('auth')
        })
        // Heartbeat only — core paces the actual GitHub requests to the
        // flow's required interval (and skips the request when it's too soon).
      }, 2000)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const publish = async () => {
    setPhase('publishing')
    setError(null)
    setSteps([])
    try {
      if (published) {
        const r = await window.ipc.invoke('apps:publishUpdate', { folder, increment })
        setResult({ releaseUrl: r.releaseUrl, status: 'published', version: r.version })
      } else {
        const r = await window.ipc.invoke('apps:publish', { folder })
        setResult(r)
      }
      setPhase('done')
      onPublished()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase('error')
    }
  }

  const STEP_LABELS: Record<string, string> = {
    packaged: 'Packaged bundle',
    repo_created: 'Created GitHub repo',
    source_pushed: 'Pushed source',
    release_created: 'Created release',
    assets_uploaded: 'Uploaded assets',
    registered: 'Opened registry PR',
    polling: 'Waiting for registry validation…',
    published: 'Published',
  }

  // The kit's Dialog (2026-12-08): Escape and a click outside close it, as Close does at any step.
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Github className="size-5" /> Publish {appName}
          </DialogTitle>
          <DialogDescription className="sr-only">Publish this app to GitHub and the app registry.</DialogDescription>
        </DialogHeader>

        {error && <Card tone="danger" size="sm" className="text-base text-destructive">
          {error}
          {error.includes('name_taken') && <div className="mt-1 text-sm">That name is taken — rename the app in <code>rowboat-app.json</code> and retry.</div>}
        </Card>}

        {phase === 'auth' && (
          <div className="space-y-3 text-base">
            <p className="text-muted-foreground">Publishing creates a public GitHub repo under your account, uploads the app as a release, and lists it in the Rowboat catalog. A generated MIT LICENSE is added if your app has none.</p>
            <Button type="button" size="lg" onClick={() => void startSignIn()} className="w-full">
              Sign in with GitHub
            </Button>
          </div>
        )}

        {phase === 'device' && (
          <div className="space-y-3 text-center text-base">
            <p className="text-muted-foreground">Enter this code on the GitHub page that just opened:</p>
            <Card variant="soft" size="none" className="select-all py-3 font-mono text-3xl font-bold tracking-widest">{userCode}</Card>
            <p className="flex items-center justify-center gap-2 text-muted-foreground"><Spinner size="md" /> Waiting for authorization…</p>
          </div>
        )}

        {phase === 'confirm' && (
          <div className="space-y-3 text-base">
            <p className="text-muted-foreground">
              Signed in as <span className="font-medium text-foreground">@{login}</span>.{' '}
              {published
                ? <>This will publish a new version of <span className="font-medium text-foreground">{appName}</span> (a new release on the existing repo).</>
                : <>This will publish <span className="font-medium text-foreground">{appName}</span> publicly.</>}
            </p>
            {published && (
              <label className="flex items-center gap-2 text-muted-foreground">
                Version bump
                <NativeSelect size="md" value={increment} onChange={(e) => setIncrement(e.target.value as Increment)}>
                  <option value="patch">patch</option>
                  <option value="minor">minor</option>
                  <option value="major">major</option>
                </NativeSelect>
              </label>
            )}
            <Button type="button" size="lg" onClick={() => void publish()} className="w-full">
              {published ? 'Publish update' : 'Publish'}
            </Button>
          </div>
        )}

        {published && (phase === 'publishing' || phase === 'done' || phase === 'error') && (
          <div className="space-y-3 text-base">
            {phase === 'publishing' && (
              <p className="flex items-center gap-2 text-muted-foreground">
                <Spinner size="md" /> Publishing update…
              </p>
            )}
            {phase === 'done' && result && (
              <div className="space-y-1">
                <p className="flex items-center gap-2"><CheckCircle2 className="size-4 text-success" /> Published v{result.version}</p>
                <div className="text-sm">Release: <a className="text-primary underline" href={result.releaseUrl} target="_blank" rel="noreferrer">{result.releaseUrl}</a></div>
              </div>
            )}
          </div>
        )}

        {!published && (phase === 'publishing' || phase === 'done' || phase === 'error') && (
          <div className="space-y-1.5 text-base">
            {Object.entries(STEP_LABELS).map(([key, label]) => {
              const doneStep = steps.includes(key) || phase === 'done'
              const active = phase === 'publishing' && !doneStep && steps[steps.length - 1] !== key
              if (key === 'published' && phase !== 'done') return null
              return (
                <div key={key} className="flex items-center gap-2">
                  {doneStep
                    ? <CheckCircle2 className="size-4 text-success" />
                    : phase === 'error'
                      ? <XCircle className="size-4 text-muted-foreground/40" />
                      : active ? <Loader2 className="size-4 text-muted-foreground/40" /> : <Spinner size="md" className="text-muted-foreground" />}
                  <span className={doneStep ? '' : 'text-muted-foreground'}>{label}</span>
                </div>
              )
            })}
            {phase === 'done' && result && (
              <div className="mt-3 space-y-1 text-sm">
                <div>Repo: <a className="text-primary underline" href={result.repoUrl} target="_blank" rel="noreferrer">{result.repoUrl}</a></div>
                <div>Release: <a className="text-primary underline" href={result.releaseUrl} target="_blank" rel="noreferrer">{result.releaseUrl}</a></div>
                {result.status === 'pending' && result.prUrl && (
                  <div className="text-warning">Registry validation still pending — track it at <a className="underline" href={result.prUrl} target="_blank" rel="noreferrer">the PR</a>.</div>
                )}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {phase === 'done' ? 'Done' : 'Close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
