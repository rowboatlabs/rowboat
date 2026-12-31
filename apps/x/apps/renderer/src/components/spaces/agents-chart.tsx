import { useMemo, useState, type ReactNode } from 'react'
import { RoleLabel } from '@/components/spaces/role-label'
import { ArrowUp, Hash, Lock, MoreHorizontal, Plus, Settings } from 'lucide-react'
import { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { IconButton, RowButton, TextButton } from '@/components/kit/button'
import { EmptyState, SectionTitle } from '@/components/kit/page'
import { MemberAvatar } from '@/components/spaces/atoms'
import { AgentMenuItems } from '@/components/spaces/agent-menu'
import { agentMenuHasItems, type AgentMenuActions } from '@/lib/spaces-agent-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Reveal } from '@/components/kit/reveal'
import { isAgentOffline, useAgentsOnline } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { BUILT_IN_CONNECTION, agentLabel } from '@/lib/agent-kinds'
import { agentsChart, type Pod, type PodAgent } from '@/lib/spaces-agents-chart'
import { cn } from '@/lib/utils'
import '@/styles/spaces-chart.css'

// The Agents page's Chart (2026-12-19, Arjun in "channel agents joining
// other channels": "add an org chart to all-agents view which shows a graph
// of agents including their reporting when that exists"). A box is a space
// and its rows are the agents in it; a line is a space that reports to
// another (harbor spec §5 Spaces that report to spaces). What goes where is
// lib/spaces-agents-chart.ts.
//
// Three parts, so nothing on the List is missing here: the lines of reports,
// top down; then the spaces whose agents report to no one; then the agents
// in none of this member's spaces. It is read only: who reports to whom is
// each space's setting, which every box opens.
//
// One agent can be in several spaces, and is a row in each: the row says
// which others ("Also in …"), and pointing at it marks its other rows and
// dims the rest. Rejected: one node per agent with a line to each of its
// spaces, whose lines would bury the lines of reports the chart is for.
// A box shows a few agents until it is opened, since one space here held 28.
//
// The tree is the org chart's (spaces-chart.css): nested lists whose borders
// are the lines, so it lays itself out. It scrolls sideways where it is
// wider than the page; it has no canvas to pan, since a line of reports is a
// few boxes, not an org.

export function AgentsChart({ org, roster, rosters, isAdmin, onOpenAgent, onOpenSpace, onOpenSpaceSettings, actions = {}, onAddAgent }: {
    org: OrgWithSpaces
    roster: readonly spaces.Member[]
    rosters: ReadonlyMap<string, readonly spaces.Member[]>
    isAdmin: boolean
    onOpenAgent: (agentId: string) => void
    /** What a row's menu does (agent-menu.tsx): message it, start a space it runs, delete it. */
    actions?: AgentMenuActions
    /** Put an agent that exists into this space. Offered to whoever may add members: anyone but a guest. */
    onAddAgent?: (space: spaces.Space) => void
    onOpenSpace?: (spaceId: string) => void
    /** Where "Reports to" is set. Offered to admins, who alone open a space's settings. */
    onOpenSpaceSettings?: (spaceId: string) => void
}) {
    const chart = useMemo(() => agentsChart(org.spaces, rosters, roster), [org.spaces, rosters, roster])
    const online = useAgentsOnline(org.id)
    // The agent pointed at, when it is in more than one place: its other rows stand out.
    const [hot, setHot] = useState<string | null>(null)
    // Its owner opens an agent, or an admin (to revoke its keys): the List's rule. A space's own agent has settings too; Ro has none.
    const canOpen = (agent: spaces.Member) => (agent.ownerId === org.memberId || isAdmin) && (agent.agentConnection !== BUILT_IN_CONNECTION || spaces.isSpaceAgent(agent))
    // Each row's menu: how this member reaches the agent, and for its owner or an admin its settings.
    const menuFor = (agent: spaces.Member) => {
        const home = spaces.isSpaceAgent(agent) ? org.spaces.find((s) => s.agentId === agent.id) ?? null : undefined
        const all: AgentMenuActions = { ...actions, ...(onOpenSpace ? { onOpenSpace } : {}), onOpenSettings: onOpenAgent }
        if (!agentMenuHasItems(agent, org.memberId, home, canOpen(agent), all)) return undefined
        return <AgentMenuItems agent={agent} selfId={org.memberId} home={home} canOpen={canOpen(agent)} actions={all} />
    }
    const box = (pod: Pod) => (
        <PodBox pod={pod} menuFor={menuFor} {...(onAddAgent ? { onAddAgent } : {})} hot={hot} onHot={setHot} offline={(m) => isAgentOffline(m, online)} canOpen={canOpen} onOpenAgent={onOpenAgent}
            {...(onOpenSpace ? { onOpenSpace } : {})} {...(isAdmin && onOpenSpaceSettings ? { onOpenSpaceSettings } : {})} />
    )
    const node = (pod: Pod) => (
        <li key={pod.space.id} className="space-chart-node">
            {box(pod)}
            {pod.children.length > 0 && <ul className="space-chart-children">{pod.children.map(node)}</ul>}
        </li>
    )

    if (chart.trees.length === 0 && chart.alone.length === 0 && chart.elsewhere.length === 0) {
        return <EmptyState title="No agents yet" className="mt-10">Add one with the + above, and it shows here with the spaces it works in.</EmptyState>
    }
    return (
        <div className="space-chart">
            <section aria-label="Reporting lines" className="mt-6">
                <SectionTitle size="label" className="mb-1">Reporting lines</SectionTitle>
                {chart.trees.length > 0 ? (
                    <>
                        <p className="mb-4 text-sm text-muted-foreground">A line is a space that reports to the one above it. Its agent posts updates there and asks the agent named on its box.</p>
                        <div className="-mx-2 overflow-x-auto px-2 pb-3">
                            <ul className="space-chart-forest w-max">{chart.trees.map(node)}</ul>
                        </div>
                    </>
                ) : (
                    <p className="text-sm text-muted-foreground">No space reports to another yet. An admin sets “Reports to” in a space’s settings, and its agent then reports to the agent of the space it names.</p>
                )}
            </section>

            {chart.alone.length > 0 && (
                <section aria-label="Spaces on their own" className="mt-10">
                    <SectionTitle size="label" className="mb-3 flex items-baseline gap-2">Spaces on their own<span className="tabular-nums text-muted-foreground">{chart.alone.length}</span></SectionTitle>
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(264px,1fr))] items-start gap-3">
                        {chart.alone.map((pod) => <li key={pod.space.id}>{box(pod)}</li>)}
                    </ul>
                </section>
            )}

            {chart.elsewhere.length > 0 && (
                <section aria-label="Not in a space you’re in" className="mt-10">
                    <SectionTitle size="label" className="mb-1 flex items-baseline gap-2">Not in a space you’re in<span className="tabular-nums text-muted-foreground">{chart.elsewhere.length}</span></SectionTitle>
                    <p className="mb-3 text-sm text-muted-foreground">These agents are in no space you are in, so where they work and report isn’t yours to see. Add one to a space from that space’s box.</p>
                    <ul className="grid grid-cols-[repeat(auto-fill,minmax(264px,1fr))] gap-1">
                        {chart.elsewhere.map((member) => (
                            <li key={member.id}><AgentRow agent={{ member, hears: [], alsoIn: [] }} menu={menuFor(member)} hot={hot} onHot={setHot} offline={isAgentOffline(member, online)} {...(canOpen(member) ? { onOpen: () => onOpenAgent(member.id) } : {})} /></li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    )
}

/** A space's box: who its reports go to, its name, and its agents. */
/** How many agents a box shows until it is opened; one more than this is shown rather than hidden behind a button. */
const BOX_ROWS = 6

function PodBox({ pod, menuFor, onAddAgent, hot, onHot, offline, canOpen, onOpenAgent, onOpenSpace, onOpenSpaceSettings }: {
    pod: Pod
    menuFor: (agent: spaces.Member) => ReactNode | undefined
    onAddAgent?: (space: spaces.Space) => void
    hot: string | null
    onHot: (agentId: string | null) => void
    offline: (agent: spaces.Member) => boolean
    canOpen: (agent: spaces.Member) => boolean
    onOpenAgent: (agentId: string) => void
    onOpenSpace?: (spaceId: string) => void
    onOpenSpaceSettings?: (spaceId: string) => void
}) {
    const { space, reportsTo } = pod
    const Mark = space.visibility === 'open' ? Hash : Lock
    // One agent runs a space: its DRI when it is autonomous and has one, else its own agent (harbor spec §5 Autonomous spaces).
    const runner = space.autonomous && space.dri ? space.dri : space.agentId
    const [all, setAll] = useState(false)
    // The agents that run the space sort first (lib/spaces-agents-chart.ts), so they are always among the ones shown.
    const shown = all || pod.agents.length <= BOX_ROWS + 1 ? pod.agents : pod.agents.slice(0, BOX_ROWS)
    const hidden = pod.agents.length - shown.length
    return (
        <div data-slot="agents-chart-box" className="w-[264px] overflow-hidden rounded-lg border border-border bg-background text-left">
            {reportsTo && (
                <p className="flex items-center gap-1.5 border-b border-border bg-muted/50 px-3 py-1.5 text-sm text-muted-foreground">
                    <ArrowUp className="size-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate">
                        {reportsTo.hidden ? 'Reports to a space you’re not in' : reportsTo.to ? <>Reports to <span className="font-medium text-foreground">{reportsTo.to.displayName}</span></> : 'Reports up; no agent hears it there'}
                    </span>
                </p>
            )}
            <div className="flex items-center gap-1 px-3 pt-2.5 pb-1">
                <Mark className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {onOpenSpace
                    ? <TextButton onClick={() => onOpenSpace(space.id)} tooltip={`Open ${space.name}`} className="min-w-0 truncate text-base font-semibold">{space.name}</TextButton>
                    : <span className="min-w-0 truncate text-base font-semibold">{space.name}</span>}
                {space.autonomous && <Badge variant="outline" className="ml-1">Autonomous</Badge>}
                {onOpenSpaceSettings && <IconButton size="sm" label={`Settings for ${space.name}`} onClick={() => onOpenSpaceSettings(space.id)} className="ml-auto"><Settings /></IconButton>}
            </div>
            {pod.agents.length > 0 ? (
                <ul className="px-1.5 pb-1.5">
                    {shown.map((agent) => (
                        <li key={agent.member.id}><AgentRow agent={agent} runs={agent.member.id === runner} menu={menuFor(agent.member)} hot={hot} onHot={onHot} offline={offline(agent.member)} {...(canOpen(agent.member) ? { onOpen: () => onOpenAgent(agent.member.id) } : {})} /></li>
                    ))}
                    {(hidden > 0 || all) && (
                        <li className="px-1.5 pt-1">
                            {/* The agent pointed at may be one of those not shown: the button says it is in here. */}
                            <TextButton onClick={() => setAll(!all)} aria-expanded={all} className={cn('text-sm', !all && hot !== null && pod.agents.slice(BOX_ROWS).some((a) => a.member.id === hot) && 'font-semibold')}>
                                {all ? 'Show fewer' : `Show all ${pod.agents.length}`}
                            </TextButton>
                        </li>
                    )}
                </ul>
            ) : (
                <p className="px-3 pb-2 text-sm text-muted-foreground">No agents here.</p>
            )}
            {onAddAgent && !space.archived && (
                // A quiet row, so every box can take an agent without a button shouting in each (2026-12-19).
                <div className="border-t border-border px-1.5 py-1">
                    <RowButton onClick={() => onAddAgent(space)} aria-label={`Add an agent to ${space.name}`} className="flex w-full items-center gap-2 px-1.5 py-1 text-sm text-muted-foreground">
                        <Plus className="size-3.5" aria-hidden /> Add an agent
                    </RowButton>
                </div>
            )}
        </div>
    )
}

/** One agent: its face, its name, what it is here, and whose reports it hears. */
function AgentRow({ agent, runs = false, menu, hot, onHot, offline, onOpen }: { agent: PodAgent; runs?: boolean; menu?: ReactNode | undefined; hot: string | null; onHot: (agentId: string | null) => void; offline: boolean; onOpen?: () => void }) {
    const { member, role, from, hears, alsoIn } = agent
    // Only an agent in several spaces has other rows to find.
    const point = alsoIn.length > 0 ? { onMouseEnter: () => onHot(member.id), onMouseLeave: () => onHot(null), onFocus: () => onHot(member.id), onBlur: () => onHot(null) } : {}
    const same = hot === member.id
    const what = [
        // Where it is from says more than what it runs on, for another space's agent; and a space's own agent runs on Rowboat, which its tag already says.
        from !== undefined ? `From ${from?.name ?? 'another space'}`
            : role === 'own' ? (runs ? 'Runs this space' : 'This space’s own agent')
            : runs ? `Runs this space · ${agentLabel(member.agentKind, member.agentConnection)}` : agentLabel(member.agentKind, member.agentConnection),
        ...(member.personal ? ['personal'] : []),
        ...(offline ? ['offline'] : []),
    ].join(' · ')
    const body = (
        <>
            <MemberAvatar id={member.id} name={member.displayName} size="md" agent agentKind={member.agentKind} {...(member.avatarUrl ? { avatarUrl: member.avatarUrl } : {})} className={cn(offline && 'opacity-60')} />
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                    <span className="min-w-0 truncate text-base font-medium">{member.displayName}</span>
                    {role && <Badge variant={role === 'own' ? 'info' : 'neutral'}>{role === 'own' ? 'Space agent' : 'DRI'}</Badge>}
                </span>
                {/* What it does, in its colour, before what it runs on (2026-12-25, agent roles): a narrow pod keeps the name whole. */}
                <span className="flex min-w-0 items-center gap-1.5">
                    <RoleLabel description={member.title} role={member.agentRole} />
                    <span className="min-w-0 truncate text-sm text-muted-foreground">{what}</span>
                </span>
                {hears.length > 0 && <span className="block truncate text-sm text-foreground">Hears {hears.join(', ')}</span>}
                {/* Two names fit a row; the rest are counted, and all of them are in the tooltip. */}
                {alsoIn.length > 0 && <span className="block truncate text-sm text-muted-foreground" title={`Also in ${alsoIn.join(', ')}`}>Also in {alsoIn.slice(0, 2).join(', ')}{alsoIn.length > 2 ? ` +${alsoIn.length - 2}` : ''}</span>}
            </span>
        </>
    )
    const layout = cn('flex w-full items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left transition-opacity', menu && 'pr-8', same && 'bg-link/10 ring-1 ring-link/40')
    const marks = { 'data-dim': hot !== null && !same ? 'true' : undefined, 'data-same': same ? 'true' : undefined }
    return (
        // The menu sits beside the row, never inside it: a button in a button is no button.
        <div data-reveal-host="" className="relative" {...point}>
            {onOpen
                ? <RowButton onClick={onOpen} aria-label={`Open ${member.displayName}`} className={layout} {...marks}>{body}</RowButton>
                : <div className={layout} {...marks}>{body}</div>}
            {menu && (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Reveal asChild>
                            <IconButton size="sm" label={`${member.displayName} options`} className="absolute top-1/2 right-1 -translate-y-1/2"><MoreHorizontal /></IconButton>
                        </Reveal>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">{menu}</DropdownMenuContent>
                </DropdownMenu>
            )}
        </div>
    )
}
