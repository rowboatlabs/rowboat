import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Info, RotateCw, ShieldAlert } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton } from '@/components/kit/button'
import { EmptyState, ErrorState, LoadingState, PaneHeader } from '@/components/kit/page'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { useTheme } from '@/contexts/theme-context'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { AppIcon } from './app-icon'
import { APP_FRAME_SANDBOX, APP_FRAME_URL, serveAppFrame, type AppFrameSession } from './app-host'
import { AppPermissions } from './app-permissions'

/** The drafts this person chose to open since the app started: asked once per version, never remembered across a restart. */
const acceptedDrafts = new Set<string>()

type Source = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; version: spaces.AppVersion; html: string }

/**
 * One app, open (harbor spec §8 Server apps, 2026-12-26): its bar, and the
 * sealed frame its page runs in. `version` is a draft being previewed;
 * absent, the version an admin turned on.
 */
export function AppPane({ org, app, version, self, onBack, onEnable }: {
    org: OrgWithSpaces
    app: spaces.App
    version?: number | undefined
    self: { id: string; displayName: string; admin: boolean }
    onBack: () => void
    /** Turn the version shown on for everyone: an admin's, offered on a draft. */
    onEnable?: ((version: number) => void) | undefined
}) {
    const shown = version ?? app.enabled?.version ?? app.latest.version
    const isDraft = app.enabled?.version !== shown
    const { resolvedTheme } = useTheme()
    const [source, setSource] = useState<Source>({ state: 'loading' })
    const [reload, setReload] = useState(0)
    const draftKey = `${org.id}/${app.id}/${shown}`
    const [accepted, setAccepted] = useState(() => !isDraft || acceptedDrafts.has(draftKey))
    const frameRef = useRef<HTMLIFrameElement>(null)
    const session = useRef<AppFrameSession | null>(null)

    useEffect(() => {
        let cancelled = false
        setSource({ state: 'loading' })
        window.ipc.invoke('spaces:getApp', { orgId: org.id, appId: app.id, version: shown })
            .then((read) => { if (!cancelled) setSource({ state: 'ready', version: read.version, html: read.html }) })
            .catch((err: unknown) => { if (!cancelled) setSource({ state: 'error', message: err instanceof Error ? err.message : 'Could not load this app' }) })
        return () => { cancelled = true }
    }, [org.id, app.id, shown, reload])

    const ready = source.state === 'ready' ? source : null
    const running = !!ready && accepted
    // The theme the app starts in; later changes go through the session, without restarting the app.
    const startTheme = useRef(resolvedTheme)
    startTheme.current = resolvedTheme
    const context = useMemo(() => ready && ({
        app: { id: app.id, name: ready.version.name, version: ready.version.version },
        me: { id: self.id, displayName: self.displayName, role: self.admin ? 'admin' : 'member' },
    }), [ready, app.id, self.id, self.displayName, self.admin])

    useEffect(() => {
        if (!running || !ready || !context) return
        const served = serveAppFrame({
            frame: () => frameRef.current?.contentWindow,
            orgId: org.id,
            appId: app.id,
            version: ready.version.version,
            html: ready.html,
            context: { ...context, theme: startTheme.current },
            invoke: (channel, args) => window.ipc.invoke(channel, args),
        })
        session.current = served
        return () => { served.dispose(); session.current = null }
    }, [running, ready, context, org.id, app.id])

    useEffect(() => { session.current?.setTheme(resolvedTheme) }, [resolvedTheme])

    const name = ready?.version.name ?? (isDraft ? app.latest.name : app.enabled?.name ?? app.latest.name)
    const icon = ready?.version.icon ?? (isDraft ? app.latest.icon : app.enabled?.icon)
    const tools = ready?.version.tools ?? []

    return (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
            <PaneHeader className="gap-2 px-3">
                <Button variant="ghost" onClick={onBack}><ArrowLeft />Apps</Button>
                <AppIcon icon={icon} name={name} size="sm" />
                <span className="min-w-0 truncate text-base font-medium">{name}</span>
                {isDraft
                    ? <Badge variant="warning" size="md">Draft · v{shown}</Badge>
                    : <Badge variant="neutral" size="md">v{shown}</Badge>}
                <span className="flex-1" />
                {isDraft && onEnable && self.admin && ready && (
                    <Button size="sm" onClick={() => onEnable(shown)}>Turn on for everyone</Button>
                )}
                <Popover>
                    <PopoverTrigger asChild>
                        <IconButton label="What this app can do" tooltip="What this app can do"><Info /></IconButton>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-80">
                        {ready?.version.description && <p className="mb-3 text-sm text-foreground">{ready.version.description}</p>}
                        <AppPermissions tools={tools} />
                        <p className="mt-3 text-sm text-muted-foreground">It runs sealed off from your session and has no network access.</p>
                    </PopoverContent>
                </Popover>
                <IconButton label="Reload" tooltip="Reload" onClick={() => setReload((n) => n + 1)}><RotateCw /></IconButton>
            </PaneHeader>
            <div className="relative min-h-0 flex-1">
                {source.state === 'loading' && <div className="flex h-full flex-col justify-center"><LoadingState align="center" label="Loading app…" /></div>}
                {source.state === 'error' && <div className="flex h-full flex-col justify-center"><ErrorState align="center" title="This app could not be loaded" onRetry={() => setReload((n) => n + 1)}>{source.message}</ErrorState></div>}
                {ready && !accepted && (
                    <div className="flex h-full flex-col justify-center"><EmptyState align="center" icon={<ShieldAlert />} title="This is a draft"
                        action={<div className="flex gap-2">
                            <Button variant="outline" onClick={onBack}>Back</Button>
                            <Button onClick={() => { acceptedDrafts.add(draftKey); setAccepted(true) }}>Open draft</Button>
                        </div>}>
                        <p className="mb-3">No admin has approved this version. If you open it, it runs as you.</p>
                        <div className="text-left"><AppPermissions tools={tools} /></div>
                    </EmptyState></div>
                )}
                {running && (
                    <iframe
                        // A new frame for each version and each reload: the app starts from its document, never from a page left behind.
                        key={`${shown}:${reload}`}
                        ref={frameRef}
                        title={name}
                        src={APP_FRAME_URL}
                        sandbox={APP_FRAME_SANDBOX}
                        className="h-full w-full border-0 bg-background"
                    />
                )}
            </div>
        </div>
    )
}
