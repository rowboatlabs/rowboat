import { useEffect, useState } from 'react'
import { BadgeCheck, Bot, Download, Link2, RefreshCw, ShieldAlert, Star } from 'lucide-react'
import type { rowboatApp } from '@x/shared'
import { themeForIndex, patternFor } from '@/components/apps/card-theme'
import { ModelSelector } from '@/components/model-selector'
import { Button, Pressable } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { SearchField } from '@/components/kit/search-field'

// Catalog tab (spec §14): search the registry, install with the D18 capability
// disclosure, install from a direct bundle URL.

type Preview = {
  name?: string
  version?: string
  description?: string
  capabilities?: string[]
  agents?: string[]
  updateSource?: 'github' | 'none'
  url?: string // set for URL installs
}

function capabilityDescription(cap: string): string {
  if (cap === 'llm') return 'use your AI models (spends your tokens)'
  if (cap === 'copilot') return 'run the copilot agent on your behalf (tools + your knowledge)'
  return `read and act on your ${cap} through your connected account`
}

/** D18 disclosure dialog: every declared capability + bundled agent, explicit confirm. */
function InstallConfirmDialog({ preview, busy, onConfirm, onCancel }: {
  preview: Preview
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const caps = preview.capabilities ?? []
  const agents = preview.agents ?? []
  // The kit's Dialog (2026-12-08): Escape and a click outside cancel, as Cancel does, except while installing.
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Install {preview.name} v{preview.version}?</DialogTitle>
          {preview.description ? <DialogDescription>{preview.description}</DialogDescription> : <DialogDescription className="sr-only">Review what the app can do before you install it.</DialogDescription>}
        </DialogHeader>

        <Card variant="soft" size="sm" className="text-base">
          <div className="mb-1.5 flex items-center gap-1.5 font-medium">
            <ShieldAlert className="size-4 text-warning" /> This app will be able to:
          </div>
          {caps.length === 0 ? (
            <p className="text-muted-foreground">Nothing — it declares no capabilities (no tools, LLM, or copilot access).</p>
          ) : (
            <ul className="list-inside list-disc space-y-0.5 text-muted-foreground">
              {caps.map((c) => <li key={c}><span className="font-medium text-foreground">{c}</span>: {capabilityDescription(c)}</li>)}
            </ul>
          )}
          {agents.length > 0 && (
            <div className="mt-2">
              <div className="font-medium">Bundled background agents (installed disabled):</div>
              <ul className="list-inside list-disc text-muted-foreground">
                {agents.map((a) => <li key={a}>{a}</li>)}
              </ul>
            </div>
          )}
        </Card>

        {preview.updateSource === 'none' && (
          <p className="text-sm text-warning">Installed from a direct URL — updates will be unavailable.</p>
        )}

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={onConfirm} disabled={busy}>
            {busy ? 'Installing…' : 'Install'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type ModelChoice = { provider: string; model: string }

/** Post-install opt-in (§8.3): bundled agents land disabled; without this
 * prompt a fresh installer opens an empty app with no hint that the refresher
 * exists, buried in bg-tasks. The model picker defaults to the host-pinned
 * model but lets the user override before the first run. */
function EnableAgentsDialog({ appName, names, defaultModel, busy, onEnable, onSkip }: {
  appName: string
  names: string[]
  defaultModel?: ModelChoice
  busy: boolean
  onEnable: (model: ModelChoice | null) => void
  onSkip: () => void
}) {
  // Pre-seeded with the host-pinned model; "(default)" (null) enables
  // without a model patch, keeping whatever each agent has pinned.
  const [selected, setSelected] = useState<ModelChoice | null>(defaultModel ?? null)

  // The kit's Dialog (2026-12-08): Escape and a click outside are "Not now", except while turning on.
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onSkip() }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="size-5" /> Turn on {names.length === 1 ? 'its background agent' : 'its background agents'}?
          </DialogTitle>
          <DialogDescription>
            {appName} ships {names.length === 1 ? 'an agent' : 'agents'} that keep{names.length === 1 ? 's' : ''} its
            data fresh on a schedule, using your connected accounts and AI models. {names.length === 1 ? 'It is' : 'They are'} currently off.
          </DialogDescription>
        </DialogHeader>
        <ul className="list-inside list-disc text-base text-muted-foreground">
          {names.map((n) => <li key={n}>{n}</li>)}
        </ul>
        <label className="flex items-center gap-2 text-base text-muted-foreground">
          Run with
          <div className="min-w-0 flex-1">
            <ModelSelector
              variant="field"
              inheritDefault={{ label: '(default)' }}
              value={selected}
              onChange={setSelected}
            />
          </div>
        </label>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onSkip} disabled={busy}>Not now</Button>
          <Button type="button" onClick={() => onEnable(selected)} disabled={busy}>
            {busy ? 'Turning on…' : 'Turn on & run now'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function CatalogTab({ onInstalled }: { onInstalled: (folder: string) => void }) {
  const [records, setRecords] = useState<rowboatApp.RegistryRecord[]>([])
  const [stale, setStale] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [urlDialog, setUrlDialog] = useState(false)
  const [url, setUrl] = useState('')
  const [agentPrompt, setAgentPrompt] = useState<{ folder: string; appName: string; slugs: string[]; names: string[]; defaultModel?: ModelChoice } | null>(null)
  const [enabling, setEnabling] = useState(false)
  // Registry name → local folder, for apps already installed from the catalog.
  const [installedByName, setInstalledByName] = useState<Map<string, string>>(new Map())
  // GitHub star counts rank the list; `starred` is the signed-in user's set.
  const [stars, setStars] = useState<Record<string, number>>({})
  const [starred, setStarred] = useState<Record<string, boolean>>({})

  const loadStars = async (recs: rowboatApp.RegistryRecord[]) => {
    if (recs.length === 0) return
    try {
      const r = await window.ipc.invoke('apps:catalogStars', { repos: recs.map((x) => x.repo) })
      setStars((prev) => ({ ...prev, ...r.stars }))
      setStarred((prev) => ({ ...prev, ...r.starred }))
    } catch { /* unranked list is fine */ }
  }

  const toggleStar = async (repo: string) => {
    const next = !starred[repo]
    // Optimistic; revert on failure.
    setStarred((prev) => ({ ...prev, [repo]: next }))
    setStars((prev) => ({ ...prev, [repo]: Math.max(0, (prev[repo] ?? 0) + (next ? 1 : -1)) }))
    try {
      await window.ipc.invoke('apps:star', { repo, star: next })
    } catch (e) {
      setStarred((prev) => ({ ...prev, [repo]: !next }))
      setStars((prev) => ({ ...prev, [repo]: Math.max(0, (prev[repo] ?? 0) + (next ? -1 : 1)) }))
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg.includes('not_signed_in')
        ? 'Starring uses your GitHub account — sign in once via any app’s Publish flow, then try again.'
        : msg)
    }
  }

  const loadInstalled = async () => {
    try {
      const r = await window.ipc.invoke('apps:list', {})
      setInstalledByName(new Map(
        r.apps.filter((a) => a.kind === 'installed' && a.install).map((a) => [a.install!.name, a.folder]),
      ))
    } catch { /* cards just show Install */ }
  }
  useEffect(() => { void loadInstalled() }, [])

  const load = async (force = false) => {
    setError(null)
    try {
      const r = await window.ipc.invoke('apps:catalogIndex', { force })
      setRecords(r.records)
      setStale(r.stale)
      void loadStars(r.records)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  useEffect(() => { void load() }, [])

  const search = async (q: string) => {
    setQuery(q)
    try {
      const r = q.trim()
        ? await window.ipc.invoke('apps:catalogSearch', { query: q })
        : await window.ipc.invoke('apps:catalogIndex', {})
      setRecords(r.records)
      void loadStars(r.records)
    } catch { /* keep current list */ }
  }

  // Rank by stars (unknown counts sink), name as the stable tiebreak.
  const ranked = [...records].sort((a, b) =>
    ((stars[b.repo] ?? -1) - (stars[a.repo] ?? -1)) || a.name.localeCompare(b.name))

  const startInstall = async (name: string) => {
    setError(null)
    try {
      const r = await window.ipc.invoke('apps:install', { name })
      if (r.status === 'preview') setPreview({ ...r })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const startUrlPreview = async () => {
    setError(null)
    try {
      const r = await window.ipc.invoke('apps:installFromUrl', { url: url.trim(), confirmed: false })
      if (r.status === 'preview') setPreview({ ...r, url: url.trim() })
      setUrlDialog(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const enableAgents = async (model: ModelChoice | null) => {
    if (!agentPrompt) return
    setEnabling(true)
    try {
      for (const slug of agentPrompt.slugs) {
        await window.ipc.invoke('bg-task:patch', {
          slug,
          partial: { active: true, ...(model ? { model: model.model, provider: model.provider } : {}) },
        })
        // First run so the app opens with data; resolves when the run ends, so
        // fire-and-forget.
        void window.ipc.invoke('bg-task:run', { slug }).catch(() => { /* Best effort: surfaced in bg-tasks */ })
      }
    } catch { /* Best effort: patch failures land the user in the same place as "Not now" */ }
    const folder = agentPrompt.folder
    setAgentPrompt(null)
    setEnabling(false)
    onInstalled(folder)
  }

  const confirmInstall = async () => {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      const r = preview.url
        ? await window.ipc.invoke('apps:installFromUrl', { url: preview.url, confirmed: true })
        : await window.ipc.invoke('apps:install', { name: preview.name ?? '', confirmed: true })
      setPreview(null)
      void loadInstalled()
      if (r.status === 'installed' && r.app) {
        if (r.app.agentSlugs.length > 0) {
          // Offer to switch the bundled agents on (they install disabled).
          let defaultModel: ModelChoice | undefined
          const names = await Promise.all(r.app.agentSlugs.map(async (slug) => {
            try {
              const g = await window.ipc.invoke('bg-task:get', { slug })
              if (g.task?.model && g.task.provider) defaultModel = { model: g.task.model, provider: g.task.provider }
              return g.task?.name ?? slug
            } catch {
              return slug
            }
          }))
          setAgentPrompt({ folder: r.app.folder, appName: r.app.manifest?.name ?? r.app.folder, slugs: r.app.agentSlugs, names, defaultModel })
        } else {
          onInstalled(r.app.folder)
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="mb-4 flex items-center gap-2">
        <SearchField
          className="flex-1"
          value={query}
          onChange={(e) => void search(e.target.value)}
          onClear={() => void search('')}
          placeholder="Search the catalog…"
        />
        <Button type="button" variant="outline" size="lg" tooltip="Install from URL"
          onClick={() => setUrlDialog(true)}>
          <Link2 /> From URL
        </Button>
        {stale && (
          <Button type="button" variant="outline" size="lg" onClick={() => void load(true)}>
            <RefreshCw className="text-warning" /> Stale — refresh
          </Button>
        )}
      </div>

      {error && <Card tone="danger" size="sm" className="mb-3 text-base text-destructive">{error}</Card>}

      {records.length === 0 ? (
        <div className="py-16 text-center text-base text-muted-foreground">
          {query ? 'No apps match your search.' : 'No apps in the catalog yet — be the first to publish one.'}
        </div>
      ) : (
        <div className="ma-grid">
          {ranked.map((r, i) => {
            const theme = themeForIndex(i)
            const installedFolder = installedByName.get(r.name)
            return (
              <div
                key={r.name}
                className={`ma-card ma-pat-${patternFor(r.name)}`}
                style={{ '--ma-hue': theme.hue, '--ma-glow': theme.glow } as React.CSSProperties}
              >
                {/* The whole card installs the app or opens it; its buttons sit above (2026-12-10:
                    a div with role="button" held them inside it). */}
                {/* Exception (kit/button): a transparent hit area over a card in a grid, the card is the surface. */}
                <Pressable type="button" aria-label={installedFolder ? `Open ${r.name}` : `Install ${r.name}`}
                  onClick={() => installedFolder ? onInstalled(installedFolder) : void startInstall(r.name)}
                  className="absolute inset-0 rounded-2xl" />
                <div className="ma-top">
                  {installedFolder && <span className="ma-badge">INSTALLED</span>}
                  <Button type="button" variant="ghost" size="xs" pill className="relative z-10"
                    aria-pressed={Boolean(starred[r.repo])}
                    tooltip={starred[r.repo] ? 'Unstar on GitHub' : 'Star on GitHub'}
                    onClick={() => void toggleStar(r.repo)}>
                    <Star className={`size-3.5 ${starred[r.repo] ? 'fill-current text-warning' : ''}`} />
                    {stars[r.repo] ?? '—'}
                  </Button>
                </div>
                <div className="ma-title">{r.name}</div>
                <div className="ma-owner">by {r.owner}</div>
                <div className="ma-desc">{r.description || 'No description.'}</div>
                <div className="ma-footer">
                  <span className="ma-lastrun">{r.repo}</span>
                  {installedFolder ? (
                    <Button type="button" variant="ghost" tooltip="Installed — open it" className="relative z-10"
                      onClick={() => onInstalled(installedFolder)}>
                      <BadgeCheck className="text-success" /> Open
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" className="relative z-10"
                      onClick={() => void startInstall(r.name)}>
                      <Download /> Install
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* The kit's Dialog, and a form so Enter previews (2026-12-08). */}
      <Dialog open={urlDialog} onOpenChange={setUrlDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Install from URL</DialogTitle>
            <DialogDescription>Paste a direct https link to a <code>.rowboat-app</code> bundle (e.g. a GitHub release asset).</DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (url.trim().startsWith('https://')) void startUrlPreview() }}>
            <Input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repo/releases/download/v1.0.0/name.rowboat-app"
              aria-label="Bundle URL"
              size="lg"
              className="w-full font-mono"
            />
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setUrlDialog(false)}>Cancel</Button>
              <Button type="submit" disabled={!url.trim().startsWith('https://')}>
                Preview
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {preview && (
        <InstallConfirmDialog
          preview={preview}
          busy={busy}
          onConfirm={() => void confirmInstall()}
          onCancel={() => setPreview(null)}
        />
      )}

      {agentPrompt && (
        <EnableAgentsDialog
          appName={agentPrompt.appName}
          names={agentPrompt.names}
          defaultModel={agentPrompt.defaultModel}
          busy={enabling}
          onEnable={(model) => void enableAgents(model)}
          onSkip={() => {
            const folder = agentPrompt.folder
            setAgentPrompt(null)
            onInstalled(folder)
          }}
        />
      )}
    </div>
  )
}
