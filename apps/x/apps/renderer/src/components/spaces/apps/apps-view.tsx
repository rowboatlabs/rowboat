import { useMemo, useState } from 'react'
import { Blocks, MoreHorizontal, Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { EmptyState, ErrorState, LoadingState, Page, SectionTitle } from '@/components/kit/page'
import { toast } from '@/components/kit/toast'
import { useConfirm } from '@/components/kit/use-confirm'
import { openOrgApp, putOrgApp, refreshOrgApps, useOpenOrgApp, useOrgApps } from '@/hooks/use-org-apps'
import { useOrgRoster } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { memberLabel } from '@/lib/spaces-direct'
import { AppEditorDialog } from './app-editor-dialog'
import { AppIcon } from './app-icon'
import { AppPane } from './app-pane'
import { AppPermissions } from './app-permissions'
import { toolsLine } from './app-tools'

/**
 * The server's own apps (2026-12-26, harbor spec §8 Server apps): the ones
 * an admin turned on for everyone, the drafts waiting for one, and whichever
 * app is open. Anyone can add an app or a new version and preview it; only an
 * admin's switch puts a version in front of everyone.
 */
export function AppsView({ org, active = true }: { org: OrgWithSpaces; active?: boolean }) {
    const { apps, loaded, error } = useOrgApps(org.id, active)
    const open = useOpenOrgApp(org.id)
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    const me = roster.find((m) => m.id === org.memberId)
    const self = useMemo(() => ({ id: org.memberId, displayName: me?.displayName ?? 'You', admin: me?.role === 'admin' }), [org.memberId, me?.displayName, me?.role])
    const { confirm, dialog } = useConfirm()
    const [editing, setEditing] = useState<{ app?: spaces.App } | null>(null)

    const failed = (what: string) => (err: unknown) => { toast.error(err instanceof Error ? err.message : what) }

    const enable = async (app: spaces.App, version: number | null): Promise<void> => {
        if (version !== null) {
            const target = version === app.latest.version ? app.latest : app.enabled
            const ok = await confirm({
                title: `Turn on ${target?.name ?? app.latest.name} for everyone?`,
                description: `Version ${version} will show in everyone's sidebar on this server, and runs as whoever opens it.`,
                children: <AppPermissions tools={target?.tools ?? app.latest.tools} />,
                confirmLabel: 'Turn on',
            })
            if (!ok) return
        }
        try {
            const { app: updated } = await window.ipc.invoke('spaces:enableApp', { orgId: org.id, appId: app.id, version })
            putOrgApp(org.id, updated)
            // A draft that was being previewed is now the app itself.
            if (version !== null && open?.appId === app.id) openOrgApp(org.id, { appId: app.id })
        } catch (err) { failed('Could not change the app')(err) }
    }

    const remove = async (app: spaces.App): Promise<void> => {
        const ok = await confirm({
            title: `Delete ${app.latest.name}?`,
            description: 'Its versions and everything it stored are deleted for everyone. This cannot be undone.',
            confirmLabel: 'Delete',
            destructive: true,
        })
        if (!ok) return
        try {
            await window.ipc.invoke('spaces:deleteApp', { orgId: org.id, appId: app.id })
            if (open?.appId === app.id) openOrgApp(org.id, null)
            await refreshOrgApps(org.id)
        } catch (err) { failed('Could not delete the app')(err) }
    }

    const opened = open ? apps.find((a) => a.id === open.appId) : undefined
    if (opened && (open?.version !== undefined || opened.enabled)) {
        return <>
            <AppPane key={`${opened.id}:${open?.version ?? 'on'}`} org={org} app={opened} version={open?.version} self={self}
                onBack={() => openOrgApp(org.id, null)} onEnable={(version) => void enable(opened, version)} />
            {dialog}
        </>
    }

    const live = apps.filter((a) => a.enabled)
    const drafts = apps.filter((a) => !a.enabled)

    const card = (app: spaces.App) => {
        const shown = app.enabled ?? app.latest
        const newer = app.enabled && app.latest.version > app.enabled.version
        const mayDelete = self.admin || app.createdBy === org.memberId
        return (
            <Card key={app.id} size="md" className="flex items-start gap-3" data-app-id={app.id}>
                <AppIcon icon={shown.icon} name={shown.name} />
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-base font-medium text-foreground">{shown.name}</span>
                        {app.enabled ? <Badge variant="success" size="md">On · v{app.enabled.version}</Badge> : <Badge variant="warning" size="md">Draft · v{app.latest.version}</Badge>}
                        {newer && <Badge variant="outline" size="md">v{app.latest.version} waiting</Badge>}
                    </div>
                    {shown.description && <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{shown.description}</p>}
                    <p className="mt-1 text-sm text-muted-foreground">
                        {toolsLine(shown.tools)} · by {names.get(app.createdBy) ?? 'a member'}
                    </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {app.enabled
                        ? <Button size="sm" variant="outline" onClick={() => openOrgApp(org.id, { appId: app.id })}>Open</Button>
                        : <Button size="sm" variant="outline" onClick={() => openOrgApp(org.id, { appId: app.id, version: app.latest.version })}>Preview</Button>}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <IconButton label={`More for ${shown.name}`}><MoreHorizontal /></IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                            {newer && <DropdownMenuItem onSelect={() => openOrgApp(org.id, { appId: app.id, version: app.latest.version })}>Preview v{app.latest.version}</DropdownMenuItem>}
                            {self.admin && (!app.enabled || newer) && <DropdownMenuItem onSelect={() => void enable(app, app.latest.version)}>Turn on v{app.latest.version} for everyone</DropdownMenuItem>}
                            {self.admin && app.enabled && <DropdownMenuItem onSelect={() => void enable(app, null)}>Turn off</DropdownMenuItem>}
                            <DropdownMenuItem onSelect={() => setEditing({ app })}>Upload a new version…</DropdownMenuItem>
                            {mayDelete && <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem variant="destructive" onSelect={() => void remove(app)}>Delete…</DropdownMenuItem>
                            </>}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </Card>
        )
    }

    return (
        <Page title="Apps" width="list"
            description="Pages made for this server. Ask an agent in any thread to build one, or add your own. An admin turns an app on for everyone."
            actions={<Button size="sm" variant="outline" onClick={() => setEditing({})}><Plus className="size-3.5" />New app</Button>}>
            {!loaded && <LoadingState />}
            {loaded && error && <ErrorState title="Apps could not be loaded" onRetry={() => void refreshOrgApps(org.id)}>{error}</ErrorState>}
            {loaded && !error && apps.length === 0 && (
                <EmptyState icon={<Blocks />} title="No apps yet">
                    Ask an agent for one, for example “build an app that shows everyone’s open tasks by person”. It appears here as a draft to preview.
                </EmptyState>
            )}
            {live.length > 0 && <section aria-label="On for everyone" className="flex flex-col gap-2">
                <SectionTitle size="sm">On for everyone</SectionTitle>
                {live.map(card)}
            </section>}
            {drafts.length > 0 && <section aria-label="Drafts" className={live.length > 0 ? 'mt-8 flex flex-col gap-2' : 'flex flex-col gap-2'}>
                <SectionTitle size="sm">Drafts</SectionTitle>
                {drafts.map(card)}
            </section>}
            {editing && <AppEditorDialog orgId={org.id} app={editing.app} onClose={() => setEditing(null)}
                onSaved={(app) => { putOrgApp(org.id, app); setEditing(null); openOrgApp(org.id, { appId: app.id, version: app.latest.version }) }} />}
            {dialog}
        </Page>
    )
}
