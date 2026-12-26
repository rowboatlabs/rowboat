import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/kit/sidebar'
import { enabledApps, openOrgApp, useOpenOrgApp, useOrgApps } from '@/hooks/use-org-apps'
import { AppIcon } from './app-icon'

/**
 * The sidebar's Apps section (2026-12-26, harbor spec §8 Server apps): the
 * apps an admin turned on for the server, each one click away, then the page
 * with all of them, drafts included.
 */
export function RailApps({ orgId, active, onOpen, head }: {
    orgId: string
    /** The Apps page is what the main pane shows. */
    active: boolean
    /** Show the Apps page; which app it shows is this section's to say. */
    onOpen: () => void
    head: ReactNode
}) {
    const { apps } = useOrgApps(orgId)
    const open = useOpenOrgApp(orgId)
    const shown = enabledApps(apps)
    return (
        <section aria-label="Apps" className="spaces-sec mt-3.5">
            {head}
            <SidebarMenu className="mt-0.5 gap-0.5">
                {shown.map((app) => (
                    <SidebarMenuItem key={app.id}>
                        <SidebarMenuButton isActive={active && open?.appId === app.id && open.version === undefined} title={app.enabled!.description || app.enabled!.name}
                            onClick={() => { openOrgApp(orgId, { appId: app.id }); onOpen() }} className="spaces-rail-row">
                            <AppIcon icon={app.enabled!.icon} name={app.enabled!.name} size="sm" />
                            <span className="flex-1 truncate">{app.enabled!.name}</span>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                ))}
                <SidebarMenuItem>
                    <SidebarMenuButton isActive={active && !open} onClick={() => { openOrgApp(orgId, null); onOpen() }} aria-label="All apps" title="All apps, drafts included"
                        className="spaces-rail-row text-muted-foreground">
                        <ChevronRight className="size-3.5 shrink-0" />
                        <span className="flex-1 truncate">All apps</span>
                        {apps.length > shown.length && <span className="text-sm tabular-nums">{apps.length}</span>}
                    </SidebarMenuButton>
                </SidebarMenuItem>
            </SidebarMenu>
        </section>
    )
}
