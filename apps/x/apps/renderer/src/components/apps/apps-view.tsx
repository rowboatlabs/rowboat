import { useEffect, useState } from 'react'
import { PanelLeft, PanelLeftClose, Plus, RefreshCw } from 'lucide-react'
import type { rowboatApp } from '@x/shared'
import { AppFrame } from '@/components/apps/app-frame'
import { CatalogTab } from '@/components/apps/catalog'
import { themeForIndex, patternFor } from '@/components/apps/card-theme'
import { getPinnedApps, onPinnedAppsChanged, pinApp, unpinApp } from '@/lib/pinned-apps'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/kit/context-menu'

// Apps home (spec §14): "My apps" grid + Catalog placeholder (M3). Cards are
// AppSummary-driven; click opens the app full-height on its own origin.

const CARD_CSS = `
.ma-page {
  container-type: inline-size;
  /* The page's own names for theme roles (2026-12-07, theme migration). */
  --ma-bg:var(--background);
  --ma-card-from:var(--raised); --ma-card-mid:var(--ground-soft); --ma-card-to:var(--ground);
  --ma-sheen:color-mix(in srgb, var(--raised) 55%, transparent); --ma-top-highlight:color-mix(in srgb, var(--raised) 90%, transparent);
  --ma-border:var(--border); --ma-border-hover:var(--input);
  --ma-shadow:0 1px 2px color-mix(in srgb, var(--shadow-color) 8%, transparent);
  --ma-title:var(--foreground); --ma-desc:var(--ink-secondary);
  --ma-h1:var(--foreground); --ma-sub:var(--muted-foreground); --ma-lastrun:var(--muted-foreground);
  --ma-off-bg:var(--selected); --ma-off-fg:var(--muted-foreground);
  --ma-new-border:var(--input); --ma-new-title:var(--ink-secondary); --ma-new-hint:var(--muted-foreground);
  --ma-pat-opacity:0.10; --ma-glow-opacity:0.16; --ma-glow-hover-opacity:0.24;
  --ma-badge-mix:20%; --ma-pill-mix:16%; --ma-tint:16%; --ma-tint-hover:22%;
  height:100%; overflow:auto; background:var(--ma-bg);
}
/* Raised is dark here, so the sheen and the top edge are a touch of ink,
   and the shadow is deeper to read on the dark page. */
.dark .ma-page {
  --ma-sheen:color-mix(in srgb, var(--foreground) 7%, transparent); --ma-top-highlight:color-mix(in srgb, var(--foreground) 9%, transparent);
  --ma-shadow:0 1px 2px color-mix(in srgb, var(--shadow-color) 35%, transparent);
  --ma-pat-opacity:0.05; --ma-glow-opacity:0.10; --ma-glow-hover-opacity:0.16;
  --ma-badge-mix:15%; --ma-pill-mix:13%; --ma-tint:20%; --ma-tint-hover:26%;
}
.ma-inner { max-width:1120px; margin:0 auto; padding:34px 30px 48px; }
.ma-h1 { font-size: var(--text-3xl); font-weight:650; letter-spacing:-0.02em; color:var(--ma-h1); margin:0 0 4px; }
.ma-sub { font-size:clamp(13px,1.5cqw,14px); color:var(--ma-sub); margin:0 0 clamp(14px,2cqw,20px); }
.ma-hint { font-size: var(--text-sm); color:var(--ma-sub); margin:-6px 0 clamp(12px,1.8cqw,16px); }
.ma-welcome {
  border:1px solid var(--ma-border); border-radius:var(--radius-xl); padding:12px 16px;
  font-size: var(--text-sm); color:var(--ma-desc); margin-bottom:clamp(14px,2cqw,20px);
  background:var(--muted);
}
.ma-welcome button { color:var(--ma-title); font-weight:600; text-decoration:underline; text-underline-offset:3px; background:none; border:none; padding:0; font-size:inherit; cursor:pointer; }
.ma-owner { font-size: var(--text-sm); color:var(--ma-sub); margin:-4px 0 8px; }
.ma-tabs { display:flex; gap:6px; margin-bottom:clamp(14px,2cqw,22px); }
.ma-tab { border:1px solid var(--ma-border); background:transparent; color:var(--ma-sub); border-radius:999px; padding:5px 14px; font-size: var(--text-sm); font-weight:600; cursor:pointer; }
.ma-tab.on { color:var(--ma-title); border-color:var(--ma-border-hover); background:var(--selected); }
.ma-banner { border:1px solid color-mix(in srgb, var(--destructive) 40%, transparent); background:color-mix(in srgb, var(--destructive) 10%, transparent); color:var(--ma-title); border-radius:var(--radius-xl); padding:10px 14px; font-size: var(--text-sm); margin-bottom:16px; }
.ma-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%,248px),1fr)); gap:clamp(14px,2cqw,24px); }
.ma-card {
  position:relative; min-height:clamp(190px,24cqw,244px); border-radius:var(--radius-2xl);
  border:1px solid var(--ma-border);
  background:
    linear-gradient(135deg, var(--ma-sheen) 0%, transparent 34%),
    linear-gradient(158deg, color-mix(in srgb, var(--ma-hue) var(--ma-tint), transparent) 0%, transparent 62%),
    linear-gradient(158deg, var(--ma-card-from) 0%, var(--ma-card-mid) 52%, var(--ma-card-to) 100%);
  padding:clamp(15px,2cqw,22px); text-align:left; cursor:pointer; overflow:hidden;
  display:flex; flex-direction:column; isolation:isolate;
  box-shadow: var(--ma-shadow), inset 0 1px 0 var(--ma-top-highlight), 0 8px 22px -20px var(--ma-glow);
  transition: box-shadow .22s ease, border-color .22s ease, background .22s ease;
}
.ma-card:hover {
  border-color: var(--ma-border-hover);
  background:
    linear-gradient(135deg, var(--ma-sheen) 0%, transparent 36%),
    linear-gradient(158deg, color-mix(in srgb, var(--ma-hue) var(--ma-tint-hover), transparent) 0%, transparent 64%),
    linear-gradient(158deg, var(--ma-card-from) 0%, var(--ma-card-mid) 52%, var(--ma-card-to) 100%);
}
.ma-card::before { content:''; position:absolute; inset:0; z-index:-1; opacity:var(--ma-pat-opacity); pointer-events:none; }
.ma-card::after {
  content:''; position:absolute; top:-45%; right:-25%; width:75%; height:75%; z-index:-1;
  background: radial-gradient(circle, var(--ma-hue) 0%, transparent 70%);
  opacity:var(--ma-glow-opacity); filter: blur(18px); pointer-events:none; transition: opacity .22s ease;
}
.ma-card:hover::after { opacity:var(--ma-glow-hover-opacity); }
.ma-pat-dots::before { background-image: radial-gradient(var(--ma-hue) 1px, transparent 1.4px); background-size:16px 16px; }
.ma-pat-grid::before { background-image: linear-gradient(var(--ma-hue) 1px, transparent 1px), linear-gradient(90deg, var(--ma-hue) 1px, transparent 1px); background-size:26px 26px; }
.ma-pat-diagonal::before { background-image: repeating-linear-gradient(45deg, var(--ma-hue) 0 1px, transparent 1px 14px); }
.ma-pat-radial::before { background-image: radial-gradient(circle at 78% 18%, var(--ma-hue) 0%, transparent 55%); opacity:calc(var(--ma-pat-opacity) + 0.05); }
.ma-pat-waves::before { background-image: repeating-radial-gradient(circle at 50% -30%, transparent 0 20px, var(--ma-hue) 20px 21px); }
.ma-pat-mesh::before { background-image: radial-gradient(circle at 12% 18%, var(--ma-hue) 0%, transparent 42%), radial-gradient(circle at 88% 82%, var(--ma-hue) 0%, transparent 42%); opacity:calc(var(--ma-pat-opacity) + 0.03); }
.ma-pat-cross::before { background-image: repeating-linear-gradient(45deg, var(--ma-hue) 0 1px, transparent 1px 18px), repeating-linear-gradient(-45deg, var(--ma-hue) 0 1px, transparent 1px 18px); }
.ma-pat-rings::before { background-image: repeating-radial-gradient(circle at 82% 20%, transparent 0 14px, var(--ma-hue) 14px 15px); }
.ma-pat-zigzag::before { background-image: linear-gradient(135deg, var(--ma-hue) 25%, transparent 25%), linear-gradient(225deg, var(--ma-hue) 25%, transparent 25%); background-size: 22px 12px; background-position: 0 0, 11px 0; opacity:calc(var(--ma-pat-opacity) - 0.03); }
.ma-pat-plus::before { background-image: radial-gradient(var(--ma-hue) 0.8px, transparent 1px), linear-gradient(var(--ma-hue) 1px, transparent 1px), linear-gradient(90deg, var(--ma-hue) 1px, transparent 1px); background-size: 24px 24px, 24px 24px, 24px 24px; background-position: 12px 12px, 0 11.5px, 11.5px 0; opacity:calc(var(--ma-pat-opacity) - 0.02); }
.ma-pat-checker::before { background-image: repeating-conic-gradient(var(--ma-hue) 0% 25%, transparent 0% 50%); background-size: 26px 26px; opacity:calc(var(--ma-pat-opacity) - 0.04); }
.ma-pat-beams::before { background-image: repeating-linear-gradient(100deg, var(--ma-hue) 0 2px, transparent 2px 34px); }
.ma-top { display:flex; justify-content:flex-end; gap:6px; }
.ma-badge {
  display:inline-flex; align-items:center; height:22px; padding:0 10px; border-radius:999px;
  font-size: var(--text-2xs); font-weight:600; letter-spacing:0.07em;
  color: var(--ma-hue); background: color-mix(in srgb, var(--ma-hue) var(--ma-badge-mix), transparent);
}
.ma-badge.off { color: var(--ma-off-fg); background: var(--ma-off-bg); }
.ma-badge.err { color:var(--destructive); background:color-mix(in srgb, var(--destructive) 14%, transparent); }
.ma-title { font-size:clamp(17px,2.3cqw,21px); font-weight:600; letter-spacing:-0.02em; color:var(--ma-title); margin:clamp(12px,2cqw,18px) 0 8px; }
.ma-desc {
  font-size:clamp(13px,1.5cqw,14.5px); font-weight:400; line-height:1.45; color:var(--ma-desc); margin:0;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}
.ma-footer { margin-top:auto; padding-top:clamp(14px,2cqw,22px); display:flex; align-items:center; justify-content:space-between; gap:10px; }
.ma-source { font-size: var(--text-sm); font-weight:600; color:var(--ma-hue-ink); background: color-mix(in srgb, var(--ma-hue) var(--ma-pill-mix), transparent); padding:5px 10px; border-radius:999px; white-space:nowrap; }
.ma-lastrun { font-size: var(--text-sm); color:var(--ma-lastrun); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.ma-new {
  width:100%; font:inherit; min-height:clamp(190px,24cqw,244px); border-radius:var(--radius-2xl); border:1px dashed var(--ma-new-border);
  background:transparent; display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap:8px; color:var(--ma-new-title); cursor:pointer; transition: border-color .2s ease, background .2s ease;
}
.ma-new:hover { border-color:var(--ma-border-hover); background:var(--accent); }
.ma-new-title { font-size: var(--text-base); font-weight:600; color:var(--ma-new-title); }
.ma-new-hint { font-size: var(--text-sm); color:var(--ma-new-hint); text-align:center; padding:0 12px; }
.ma-empty { padding:36px 8px; text-align:center; color:var(--ma-sub); font-size: var(--text-base); grid-column:1/-1; }
@container (max-width: 380px) {
  .ma-footer { flex-direction:column; align-items:flex-start; gap:6px; }
}
`

function Card({ app, index, onOpen, isPinned, onTogglePin }: {
  app: rowboatApp.AppSummary
  index: number
  onOpen: () => void
  isPinned: boolean
  onTogglePin: () => void
}) {
  const theme = themeForIndex(index)
  const pattern = patternFor(app.folder)
  const invalid = app.status === 'invalid'
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          onClick={onOpen}
          title={invalid ? app.manifestError : undefined}
          className={`ma-card ma-pat-${pattern}`}
          style={{ '--ma-hue': theme.hue, '--ma-hue-ink': theme.hueInk, '--ma-glow': theme.glow } as React.CSSProperties}
        >
          <div className="ma-top">
            {invalid && <span className="ma-badge err">INVALID</span>}
            <span className={`ma-badge${app.kind === 'installed' ? '' : ' off'}`}>
              {app.kind === 'installed' ? 'INSTALLED' : 'LOCAL'}
            </span>
          </div>
          <div className="ma-title">{app.manifest?.name ?? app.folder}</div>
          <div className="ma-desc">{invalid ? (app.manifestError ?? 'Invalid manifest') : (app.manifest?.description || 'No description yet.')}</div>
          <div className="ma-footer">
            <span className="ma-source">v{app.manifest?.version ?? '?'}</span>
            <span className="ma-lastrun">{app.folder}</span>
          </div>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={onTogglePin}>
          {isPinned ? <PanelLeftClose className="mr-2 size-3.5" /> : <PanelLeft className="mr-2 size-3.5" />}
          {isPinned ? 'Remove from sidebar' : 'Add to sidebar'}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function AppsView({ initialAppFolder, initialVersion, onNewApp }: {
  initialAppFolder?: string | null
  initialVersion?: number
  onNewApp?: () => void
} = {}) {
  // null = auto: land on "My apps" normally, but fall through to the catalog
  // until the user has an app of their own. An explicit tab click wins.
  const [tab, setTab] = useState<'mine' | 'catalog' | null>(null)
  const [selectedFolder, setSelectedFolder] = useState<string | null>(initialAppFolder ?? null)
  const [apps, setApps] = useState<rowboatApp.AppSummary[]>([])
  const [appsLoaded, setAppsLoaded] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [pinnedFolders, setPinnedFolders] = useState<string[]>(() => getPinnedApps())

  useEffect(() => onPinnedAppsChanged(setPinnedFolders), [])

  // Open a specific app when asked from outside (app-navigation open-app).
  const [appliedVersion, setAppliedVersion] = useState(initialVersion)
  if (initialVersion !== appliedVersion) {
    setAppliedVersion(initialVersion)
    setSelectedFolder(initialAppFolder ?? null)
  }

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const r = await window.ipc.invoke('apps:list', {})
        if (cancelled) return
        setApps(r.apps)
        setAppsLoaded(true)
        // Drop a selection whose app no longer exists (uninstalled while
        // open). Left stale, a later reinstall makes this view yank the user
        // into the app frame mid-flow — e.g. while they're in the catalog's
        // post-install agent dialog.
        setSelectedFolder((cur) => (cur && !r.apps.some((a) => a.folder === cur) ? null : cur))
        // Prune sidebar pins for apps that no longer exist (uninstalled via
        // the copilot or another window) — but only off an authoritative
        // list, never while the apps server is down.
        if (r.serverRunning) {
          const live = new Set(r.apps.map((a) => a.folder))
          for (const f of getPinnedApps()) if (!live.has(f)) unpinApp(f)
        }
        setServerError(r.serverRunning ? null : (r.serverError ?? 'Apps server is not running.'))
      } catch (e) {
        if (!cancelled) setServerError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    const interval = setInterval(load, 4000) // keep the grid fresh (copilot installs)
    return () => { cancelled = true; clearInterval(interval) }
  }, [initialVersion])

  const selected = selectedFolder ? apps.find((a) => a.folder === selectedFolder) : undefined
  if (selected) {
    return <AppFrame key={selected.folder} app={selected} onBack={() => setSelectedFolder(null)} />
  }

  const noOwnApps = appsLoaded && apps.length === 0
  const activeTab = tab ?? (noOwnApps ? 'catalog' : 'mine')

  return (
    <div className="ma-page">
      <style>{CARD_CSS}</style>
      <div className="ma-inner">
        <h1 className="ma-h1">Apps</h1>
        <p className="ma-sub">Apps that live inside Rowboat, powered by your agents and integrations.</p>

        <div className="ma-tabs">
          <button type="button" className={`ma-tab${activeTab === 'mine' ? ' on' : ''}`} onClick={() => setTab('mine')}>My apps</button>
          <button type="button" className={`ma-tab${activeTab === 'catalog' ? ' on' : ''}`} onClick={() => setTab('catalog')}>Catalog</button>
        </div>

        {serverError && (
          <div className="ma-banner">
            <RefreshCw className="mr-1.5 inline size-3.5" /> Apps server unavailable: {serverError}
          </div>
        )}

        {!appsLoaded && !serverError ? null : activeTab === 'catalog' ? (
          <>
            {noOwnApps && (
              <div className="ma-welcome">
                You don&apos;t have any apps of your own yet. Install one from this catalog, or{' '}
                <button type="button" onClick={onNewApp}>build your own</button>.
              </div>
            )}
            <CatalogTab onInstalled={(folder) => { setSelectedFolder(folder); setTab('mine') }} />
          </>
        ) : (
          <>
            {apps.length > 0 && (
              <p className="ma-hint">Tip: right-click an app to add it to the sidebar for quick access.</p>
            )}
            <div className="ma-grid">
              {apps.map((app, i) => (
                <Card
                  key={app.folder}
                  app={app}
                  index={i}
                  onOpen={() => setSelectedFolder(app.folder)}
                  isPinned={pinnedFolders.includes(app.folder)}
                  onTogglePin={() => (pinnedFolders.includes(app.folder) ? unpinApp(app.folder) : pinApp(app.folder))}
                />
              ))}
              <button type="button" className="ma-new" onClick={onNewApp}>
                <Plus className="size-5" />
                <div className="ma-new-title">New app</div>
                <div className="ma-new-hint">Describe one to the copilot</div>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
