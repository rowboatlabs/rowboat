import { useEffect, useState } from 'react'
import { X, RotateCcw, Play, UploadCloud, ArrowUpCircle, Trash2 } from 'lucide-react'
import type { rowboatApp } from '@x/shared'
import { PublishDialog } from '@/components/apps/publish-dialog'
import { Button, IconButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { Switch } from '@/components/kit/switch'
import { unpinApp } from '@/lib/pinned-apps'
import * as analytics from '@/lib/analytics'
import { LoadingState, PaneHeader } from '@/components/kit/page'
import { useConfirm } from '@/components/kit/use-confirm'
import { sayFailed } from '@/lib/say-failed'

// App detail panel (spec §14): manifest info, provenance/publish state,
// bundled agents with enable toggles, rollback when available. Update/publish
// actions land with M3.

type AgentRow = {
  slug: string
  name: string
  active: boolean
  lastRunAt?: string
  lastRunError?: string
}

export function AppDetail({ folder, onClose }: { folder: string; onClose: () => void }) {
  const { confirm, dialog: confirmDialog } = useConfirm()
  const [app, setApp] = useState<rowboatApp.AppSummary | null>(null)
  const [readme, setReadme] = useState<string | undefined>(undefined)
  const [rollback, setRollback] = useState(false)
  const [agents, setAgents] = useState<AgentRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [updateInfo, setUpdateInfo] = useState<{ current: string; latest: string; updateAvailable: boolean } | null>(null)
  const [showPublish, setShowPublish] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const runAction = async (name: string, fn: () => Promise<string | void>) => {
    setBusyAction(name)
    setError(null)
    setNotice(null)
    try {
      const msg = await fn()
      if (msg) setNotice(msg)
      setReloadNonce((n) => n + 1)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyAction(null)
    }
  }

  const checkForUpdate = () => runAction('check', async () => {
    const r = await window.ipc.invoke('apps:checkUpdate', { folder })
    setUpdateInfo(r)
    return r.updateAvailable ? `v${r.latest} is available (you have v${r.current}).` : `Up to date (v${r.current}).`
  })

  const doUpdate = () => runAction('update', async () => {
    try {
      await window.ipc.invoke('apps:update', { folder })
      return 'Updated.'
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // D18 / modified-files confirmation flows (§12.3)
      if (msg.includes('new_capabilities')) {
        if (!(await confirm({ title: 'Give the app wider access?', description: `This update widens what it can reach: ${msg}`, confirmLabel: 'Update' }))) return
        await window.ipc.invoke('apps:update', { folder, confirmNewCapabilities: true, confirmOverwriteModified: true })
        return 'Updated (new capabilities confirmed).'
      }
      if (msg.includes('modified_files')) {
        if (!(await confirm({ title: 'Overwrite your changes?', description: `You modified files this update replaces: ${msg}`, confirmLabel: 'Update', destructive: true }))) return
        await window.ipc.invoke('apps:update', { folder, confirmOverwriteModified: true })
        return 'Updated (local modifications overwritten).'
      }
      throw e
    }
  })

  const doRollback = () => runAction('rollback', async () => {
    await window.ipc.invoke('apps:rollback', { folder })
    return 'Rolled back to the previous version.'
  })

  const doUninstall = () => runAction('uninstall', async () => {
    const agentNote = agents.length ? ` This also deletes its background agents: ${agents.map((a) => a.name).join(', ')}.` : ''
    if (!(await confirm({ title: 'Uninstall this app?', description: `Its data/ folder is deleted.${agentNote}`, confirmLabel: 'Uninstall', destructive: true }))) return
    await window.ipc.invoke('apps:uninstall', { folder })
    unpinApp(folder)
    onClose()
  })

  // Local apps aren't "installed", so they get delete instead of uninstall.
  const doDelete = () => runAction('delete', async () => {
    const agentNote = agents.length ? ` This also deletes its background agents: ${agents.map((a) => a.name).join(', ')}.` : ''
    const publishNote = app?.publish ? ' The published copy (its GitHub repo and catalog listing) is not touched.' : ''
    if (!(await confirm({ title: 'Delete this app?', description: `Its whole folder, data/ included, is removed from this machine.${publishNote}${agentNote}`, confirmLabel: 'Delete', destructive: true }))) return
    await window.ipc.invoke('apps:delete', { folder })
    unpinApp(folder)
    onClose()
  })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const r = await window.ipc.invoke('apps:get', { folder })
        if (cancelled) return
        setApp(r.app)
        setReadme(r.readme)
        setRollback(r.rollbackAvailable)
        const rows: AgentRow[] = []
        for (const slug of r.app.agentSlugs) {
          try {
            const t = await window.ipc.invoke('bg-task:get', { slug })
            if (t.task) {
              rows.push({
                slug,
                name: t.task.name,
                active: t.task.active,
                lastRunAt: t.task.lastRunAt,
                lastRunError: t.task.lastRunError,
              })
            }
          } catch { /* not materialized yet */ }
        }
        if (!cancelled) setAgents(rows)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => { cancelled = true }
  }, [folder, reloadNonce])

  const toggleAgent = async (slug: string, active: boolean) => {
    setAgents((prev) => prev.map((a) => (a.slug === slug ? { ...a, active } : a)))
    try {
      await window.ipc.invoke('bg-task:patch', { slug, partial: { active } })
      analytics.bgAgentToggled(active)
    } catch (err) {
      setReloadNonce((n) => n + 1) // revert to truth on failure
      sayFailed(active ? 'Could not turn the agent on' : 'Could not turn the agent off', err)
    }
  }

  const runAgent = async (slug: string) => {
    analytics.bgAgentRunClicked()
    try {
      await window.ipc.invoke('bg-task:run', { slug })
    } catch { /* Best effort: surfaced via bg-task UI */ }
  }

  const manifest = app?.manifest

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {confirmDialog}
      <PaneHeader className="gap-2">
        <span className="flex-1 truncate text-base font-semibold">{manifest?.name ?? folder}</span>
        <IconButton label="Close" type="button" onClick={onClose}>
          <X />
        </IconButton>
      </PaneHeader>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-base">
        {error && <Card tone="danger" size="sm" className="mb-3 text-destructive">{error}</Card>}
        {notice && <Card variant="soft" size="sm" className="mb-3 text-muted-foreground">{notice}</Card>}
        {!app ? (
          <LoadingState />
        ) : (
          <div className="space-y-5">
            <section className="space-y-1.5">
              <div className="text-sm text-muted-foreground">App</div>
              {app.status === 'invalid' && (
                <Card tone="danger" size="sm" className="text-sm text-destructive">
                  Invalid manifest: {app.manifestError}
                </Card>
              )}
              <InfoRow k="Version" v={manifest ? `v${manifest.version}` : '—'} />
              <InfoRow k="Folder" v={app.folder} />
              <InfoRow k="Origin" v={app.origin} mono />
              {manifest?.description ? <p className="pt-1 text-muted-foreground">{manifest.description}</p> : null}
            </section>

            <section className="space-y-1.5">
              <div className="text-sm text-muted-foreground">Capabilities</div>
              {manifest && manifest.capabilities.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {manifest.capabilities.map((c) => (
                    <Badge key={c} size="lg" pill>{c}</Badge>
                  ))}
                </div>
              ) : (
                <p className="text-muted-foreground">None declared — this app can’t use tools, LLM, or the copilot.</p>
              )}
            </section>

            <section className="space-y-1.5">
              <div className="text-sm text-muted-foreground">Source</div>
              {app.kind === 'installed' && app.install ? (
                <>
                  <InfoRow k="Installed from" v={app.install.repo ?? app.install.sourceUrl ?? 'unknown'} mono />
                  <InfoRow k="Installed" v={new Date(app.install.installedAt).toLocaleString()} />
                  {app.install.updatedAt && <InfoRow k="Updated" v={new Date(app.install.updatedAt).toLocaleString()} />}
                </>
              ) : app.publish ? (
                <>
                  <p className="text-muted-foreground">Local app — published to the Rowboat catalog.</p>
                  <InfoRow k="Repository" v={app.publish.repo} mono link={`https://github.com/${app.publish.repo}`} />
                  {app.publish.lastPublishedVersion && (
                    <InfoRow
                      k="Published"
                      v={`v${app.publish.lastPublishedVersion}`}
                      link={`https://github.com/${app.publish.repo}/releases/tag/v${app.publish.lastPublishedVersion}`}
                    />
                  )}
                </>
              ) : (
                <p className="text-muted-foreground">Local app — created on this machine.</p>
              )}
              <div className="flex flex-wrap gap-2 pt-1">
                {app.kind === 'installed' && app.install?.repo && (
                  <Button variant="outline" size="sm" type="button" disabled={busyAction !== null}
                    onClick={() => void (updateInfo?.updateAvailable ? doUpdate() : checkForUpdate())}>
                    <ArrowUpCircle />
                    {busyAction === 'check' || busyAction === 'update' ? 'Working…'
                      : updateInfo?.updateAvailable ? `Update to v${updateInfo.latest}` : 'Check for update'}
                  </Button>
                )}
                {rollback && (
                  <Button variant="outline" size="sm" type="button" disabled={busyAction !== null} onClick={() => void doRollback()}>
                    <RotateCcw /> Roll back
                  </Button>
                )}
                {app.kind === 'local' && (
                  <Button variant="outline" size="sm" type="button" disabled={busyAction !== null} onClick={() => setShowPublish(true)}>
                    <UploadCloud /> {app.publish ? 'Publish update' : 'Publish'}
                  </Button>
                )}
                {app.kind === 'installed' ? (
                  <Button variant="destructive-ghost" size="sm" type="button" disabled={busyAction !== null} onClick={() => void doUninstall()}>
                    <Trash2 /> Uninstall
                  </Button>
                ) : (
                  <Button variant="destructive-ghost" size="sm" type="button" disabled={busyAction !== null} onClick={() => void doDelete()}>
                    <Trash2 /> Delete
                  </Button>
                )}
              </div>
            </section>

            <section className="space-y-2">
              <div className="text-sm text-muted-foreground">Background agents</div>
              {agents.length === 0 ? (
                <p className="text-muted-foreground">No bundled agents.</p>
              ) : agents.map((a) => (
                <Card key={a.slug} size="sm" className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-base font-medium">{a.name}</div>
                    <div className="truncate text-sm text-muted-foreground">
                      {a.lastRunError ? `Failed: ${a.lastRunError}` : a.lastRunAt ? `Last run ${new Date(a.lastRunAt).toLocaleString()}` : 'Never run'}
                    </div>
                  </div>
                  <IconButton
                    label="Run now"
                    type="button"
                    tooltip="Run now"
                    onClick={() => void runAgent(a.slug)}
                  >
                    <Play className="size-3.5" />
                  </IconButton>
                  <Switch
                    aria-label={`${a.name} active`}
                    checked={a.active}
                    onCheckedChange={(on) => void toggleAgent(a.slug, on)}
                  />
                </Card>
              ))}
            </section>

            {readme && (
              <section className="space-y-1.5">
                <div className="text-sm text-muted-foreground">README</div>
                <Card asChild variant="soft" size="sm">
                  <pre className="whitespace-pre-wrap text-sm leading-relaxed">{readme}</pre>
                </Card>
              </section>
            )}
          </div>
        )}
      </div>
      {showPublish && app && (
        <PublishDialog
          folder={folder}
          appName={manifest?.name ?? folder}
          published={!!app.publish}
          onClose={() => setShowPublish(false)}
          onPublished={() => setReloadNonce((n) => n + 1)}
        />
      )}
    </div>
  )
}

function InfoRow({ k, v, mono, link }: { k: string; v: string; mono?: boolean; link?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="w-28 shrink-0 text-sm text-muted-foreground">{k}</span>
      {link ? (
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          className={`min-w-0 truncate text-primary hover:underline ${mono ? 'font-mono text-sm' : ''}`}
        >
          {v}
        </a>
      ) : (
        <span className={`min-w-0 truncate ${mono ? 'font-mono text-sm' : ''}`}>{v}</span>
      )}
    </div>
  )
}
