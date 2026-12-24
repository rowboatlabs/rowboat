import { FlaskConical } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { SidebarMenuButton, SidebarMenuItem } from '@/components/kit/sidebar'
import { Switch } from '@/components/kit/switch'
import { setHomeRowEnabled, useHomeRowEnabled } from '@/lib/spaces-experiments'
import { setSessionsTabEnabled, useSessionsTabEnabled } from '@/lib/spaces-session-mute'

// Experiments (2026-12-24, "Home" in rowboat, Arjun): the rail's own button
// for what is being tried, each a switch its person turns on for themselves.
// The Sessions switch moved here from the web's account menu and the
// desktop's Settings → Sidebar, so each switch has one place.

function Experiment({ label, description, checked, onChange }: { label: string; description: string; checked: boolean; onChange: (next: boolean) => void }) {
    return (
        <div className="flex items-start gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
                <div className="text-base">{label}</div>
                <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
            </div>
            <Switch aria-label={label} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
        </div>
    )
}

/** The Experiments row at the rail's foot, and the switches it opens. */
export function ExperimentsRow() {
    const sessionsTab = useSessionsTabEnabled()
    const homeRow = useHomeRowEnabled()
    return (
        <SidebarMenuItem>
            <Popover>
                <PopoverTrigger asChild>
                    <SidebarMenuButton title="Try what is being worked on" className="spaces-rail-row text-muted-foreground">
                        <FlaskConical className="size-4 shrink-0" />
                        <span className="flex-1 truncate">Experiments</span>
                    </SidebarMenuButton>
                </PopoverTrigger>
                <PopoverContent side="top" align="start" sideOffset={8} className="w-80 p-0 py-1.5">
                    <div className="px-3 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Experiments</div>
                    <Experiment label="Sessions in sidebar" checked={sessionsTab} onChange={setSessionsTabEnabled}
                        description="A Sessions tab beside Channels: your active sessions across every channel, with mute." />
                    <Experiment label="Home row" checked={homeRow} onChange={setHomeRowEnabled}
                        description="Home at the top of the sidebar: a private channel where each channel's agent tells you what changed and what waits on you." />
                    <p className="px-3 pb-1.5 pt-1 text-sm text-muted-foreground">Off by default. Kept on this device.</p>
                </PopoverContent>
            </Popover>
        </SidebarMenuItem>
    )
}
