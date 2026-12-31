import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bot, Hash, MoreHorizontal, Pencil, Plus } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Input } from '@/components/kit/input'
import { Segmented } from '@/components/kit/segmented'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { DeleteAgentDialog } from '@/components/spaces/delete-agent-dialog'
import { AccessBadge } from '@/components/spaces/agent-access'
import { needsWakeUrl } from '@/lib/agent-wake'
import { AgentsDialog, type AgentsDialogStart } from '@/components/spaces/agents-dialog'
import { AgentsChart } from '@/components/spaces/agents-chart'
import { AgentMenuItems } from '@/components/spaces/agent-menu'
import type { AgentMenuActions } from '@/lib/spaces-agent-menu'
import { AddMembersDialog } from '@/components/spaces/add-members-dialog'
import { NewSpaceDialog } from '@/components/spaces/new-space-dialog'
import { MemberAvatar } from '@/components/spaces/atoms'
import { OrbFace } from '@/components/spaces/huddle-orb'
import { isAgentOffline, refreshOrgRoster, useAgentsOnline, useOrgRoster, useSpaceRosters } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { BUILT_IN_CONNECTION, agentLabel, kindInfo } from '@/lib/agent-kinds'
import { isRetiredAgent } from '@/lib/spaces-direct'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { IconButton, Pressable } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { SectionTitle, Page } from '@/components/kit/page'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { Reveal } from '@/components/kit/reveal'
import { getIntlLocale, t, useI18n } from '@/i18n'

// Agents (2026-10-21): every agent in the org on one page — how many there
// are, what each one is, who added it, and which of your spaces it is in.
// Everyone sees every agent (the org roster already lists them); its owner
// renames it and opens its keys and setup; an admin can also open its keys
// (to revoke) and remove it from the server. Adding one, connecting it and
// its keys reuse the Agents dialog's screens.

type Filter = 'all' | 'mine'
// The same agents two ways (2026-12-19): the cards, or the chart of the spaces they work in and who reports to whom (agents-chart.tsx).
type Layout = 'list' | 'chart'
// The chart is where the page opens (2026-12-19, Arjun: "make the chart view the default view"); whichever was picked last is kept, per device.
const LAYOUT_KEY = 'spaces.agents.layout'
const storedLayout = (): Layout => {
    try { return window.localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'chart' } catch { return 'chart' }
}

// Light (2026-10-21): a white page with grey-filled cards, so the cards read
// as objects, not outlines; since 2026-12-08 ("standardised components") they
// are the kit's soft Card, and CARD_BG matches its fill.
const CARD_BG = 'ring-fill-soft'

export function AgentsView({ org, onOpenSpace, onOpenSpaceSettings, onMessageAgent }: {
    org: OrgWithSpaces
    /** Open this member's DM with an agent (2026-12-19). */
    onMessageAgent?: (agentId: string) => void
    /** The chart's boxes open their spaces, and for an admin their settings, where "Reports to" is set. */
    onOpenSpace?: (spaceId: string) => void
    onOpenSpaceSettings?: (spaceId: string) => void
}) {
    const { t: tr } = useI18n()
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const rosters = useSpaceRosters(org.id, spaceIds)
    const [filter, setFilter] = useState<Filter>('all')
    const [layout, setLayoutState] = useState<Layout>(storedLayout)
    const setLayout = (next: Layout) => {
        setLayoutState(next)
        try { window.localStorage.setItem(LAYOUT_KEY, next) } catch { /* the choice lasts the visit */ }
    }
    // A new autonomous space being made; an agent being put into a space; an agent being deleted.
    const [newSpace, setNewSpace] = useState(false)
    const [addingTo, setAddingTo] = useState<spaces.Space | null>(null)
    const [deleting, setDeleting] = useState<spaces.Member | null>(null)
    const [dialog, setDialog] = useState<AgentsDialogStart | null>(null)
    // Rowboat runs it (2026-10-26): offered when the org's Harbor creates agents on Rowboat's own Maritime account; the card names it then.
    const [creates, setCreates] = useState(false)
    useEffect(() => {
        let gone = false
        window.ipc.invoke('spaces:managedAgentKinds', { orgId: org.id }).then(({ kinds }) => { if (!gone) setCreates(kinds.length > 0) }).catch(() => { if (!gone) setCreates(false) })
        return () => { gone = true }
    }, [org.id])
    // Agents whose setup isn't finished (2026-12-15, Harshvardhan: nothing in the list said so): a Grok Bot with no webhook yet.
    // The listing has credentials only for agents you manage, which are the ones you can finish.
    const [unfinished, setUnfinished] = useState<ReadonlySet<string>>(new Set())
    useEffect(() => {
        let gone = false
        window.ipc.invoke('spaces:listAgents', { orgId: org.id })
            .then(({ agents: listing }) => { if (!gone) setUnfinished(new Set(listing.filter(needsWakeUrl).map((l) => l.agent.id))) })
            .catch(() => undefined)
        return () => { gone = true }
    }, [org.id, dialog])

    const isAdmin = roster.find((m) => m.id === org.memberId)?.role === 'admin'
    const names = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])
    const agents = useMemo(
        // A space connection's member is not an agent anyone runs or asks (harbor spec §8 Space connections, 2026-11-28): it is managed in its space's settings.
        () => roster.filter((m) => m.kind === 'agent' && !m.removedAt && !m.deactivatedAt && !isRetiredAgent(m) && !isConnectionMember(m))
            .sort((a, b) => a.displayName.localeCompare(b.displayName)),
        [roster],
    )
    const mine = agents.filter((a) => a.ownerId === org.memberId)
    const others = agents.filter((a) => a.ownerId !== org.memberId)
    // Which of your spaces each agent is in: the only spaces you can see the rosters of.
    const spacesOf = useMemo(() => {
        const out = new Map<string, string[]>()
        for (const space of org.spaces) {
            for (const member of rosters.get(space.id) ?? []) {
                if (member.kind !== 'agent') continue
                const list = out.get(member.id) ?? []
                list.push(space.name)
                out.set(member.id, list)
            }
        }
        return out
    }, [org.spaces, rosters])

    const self = roster.find((m) => m.id === org.memberId)
    const actions: AgentMenuActions = {
        ...(onMessageAgent ? { onMessage: onMessageAgent } : {}),
        ...(onOpenSpace ? { onOpenSpace } : {}),
        onDelete: setDeleting,
    }
    const card = (agent: spaces.Member) => (
        <AgentCard
            key={agent.id}
            orgId={org.id}
            selfId={org.memberId}
            home={org.spaces.find((s) => s.agentId === agent.id) ?? null}
            actions={actions}
            agent={agent}
            owner={agent.ownerId === org.memberId ? 'you' : agent.ownerId ? { id: agent.ownerId, name: names.get(agent.ownerId) ?? tr('team.someone') } : 'built-in'}
            spaceNames={spacesOf.get(agent.id) ?? []}
            unfinished={unfinished.has(agent.id)}
            isAdmin={isAdmin}
            onOpenSettings={() => setDialog({ name: 'agent', agentId: agent.id })}
        />
    )

    return (
        <Page
            label={tr('sidebar.agents')}
            title={tr('sidebar.agents')}
            count={agents.length}
            description={tr('agents.pageDesc', { org: org.name })}
            actions={
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {/* One "+" for what the page can make (Arjun, 2026-12-19: "just add a plus sign … to reduce clutter"): the chart had no way to add an agent, and a box on it is a space. */}
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <IconButton variant="outline" label={tr('files.new')} tooltip={tr('agents.newTooltip')}><Plus /></IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                            <DropdownMenuItem onSelect={() => setDialog({ name: 'choose' })}><Bot className="size-3.5" /> {creates ? tr('agents.createAgent') : tr('agents.newAgent')}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setNewSpace(true)}><Hash className="size-3.5" /> {tr('agents.newAutonomousSpace')}</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {layout === 'list' && (
                        <Segmented
                            label={tr('agents.show')}
                            value={filter}
                            onChange={setFilter}
                            options={[{ value: 'all', label: tr('files.filterAll') }, { value: 'mine', label: tr('agents.mine') }]}
                        />
                    )}
                    <Segmented
                        label={tr('agents.viewAs')}
                        value={layout}
                        onChange={setLayout}
                        options={[{ value: 'chart', label: tr('agents.chart') }, { value: 'list', label: tr('files.list') }]}
                    />
                </div>
            }
        >
            {layout === 'chart' ? (
                <AgentsChart org={org} roster={roster} rosters={rosters} isAdmin={isAdmin} onOpenAgent={(agentId) => setDialog({ name: 'agent', agentId })} actions={actions}
                    {...(self && !self.guest ? { onAddAgent: setAddingTo } : {})}
                    {...(onOpenSpace ? { onOpenSpace } : {})} {...(onOpenSpaceSettings ? { onOpenSpaceSettings } : {})} />
            ) : (
                <>
                    <Group title={tr('agents.yours')} count={mine.length}>
                        {mine.map(card)}
                        <NewAgentCard creates={creates} onNew={() => setDialog({ name: 'choose' })} />
                    </Group>

                    {filter === 'all' && others.length > 0 && (
                        <Group title={tr('agents.everyoneElses')} count={others.length}>
                            {others.map(card)}
                        </Group>
                    )}
                </>
            )}

            <NewSpaceDialog org={org} open={newSpace} onOpenChange={setNewSpace} selfIsAdmin={isAdmin} initial={{ kind: 'autonomous' }}
                onCreated={(space) => { setNewSpace(false); void refreshSpacesOrgs(); onOpenSpace?.(space.id) }} />
            {addingTo && <AddMembersDialog kind="agents" org={org} space={addingTo} members={rosters.get(addingTo.id) ?? []} open onOpenChange={(open) => { if (!open) setAddingTo(null) }} />}
            {deleting && <DeleteAgentDialog orgId={org.id} agent={deleting} open onOpenChange={(open) => { if (!open) setDeleting(null) }} />}
            <AgentsDialog
                org={org}
                open={dialog !== null}
                onOpenChange={(open) => { if (!open) setDialog(null) }}
                {...(dialog ? { start: dialog } : {})}
            />
        </Page>
    )
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
    return (
        // The first group stays 40px under the title (2026-12-08): the Page's body starts mt-4 below it, and the two add up.
        <section aria-label={title} className="mt-10 first:mt-6">
            <SectionTitle size="label" className="mb-3 flex items-baseline gap-2">
                {title}
                {count > 0 && <span className="tabular-nums text-muted-foreground">{count}</span>}
            </SectionTitle>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-3">{children}</ul>
        </section>
    )
}

/** The agent's face: its orb (2026-12-10, Gagan in rowboat: orbs everywhere), with what it runs on in the corner. */
function AgentFace({ agent }: { agent: spaces.Member }) {
    const logo = kindInfo(agent.agentKind).logo
    return (
        <span className="relative inline-flex">
            <OrbFace id={agent.id} name={agent.displayName} className="size-12" />
            <span aria-hidden className={cn('absolute -right-1 -bottom-1 flex size-5 items-center justify-center overflow-hidden rounded-md bg-background ring-2', CARD_BG)}>
                {logo ? (
                    <>
                        <img src={logo.light} alt="" className="size-full dark:hidden" />
                        <img src={logo.dark} alt="" className="hidden size-full dark:block" />
                    </>
                ) : (
                    <Bot className="size-3.5 text-muted-foreground" />
                )}
            </span>
        </span>
    )
}

function AgentCard({ orgId, selfId, home, actions, agent, owner, spaceNames, unfinished = false, isAdmin, onOpenSettings }: {
    orgId: string
    selfId: string | undefined
    /** For a space's own agent, its space when this member is in it. */
    home: spaces.Space | null
    actions: AgentMenuActions
    agent: spaces.Member
    owner: 'you' | 'built-in' | { id: string; name: string }
    spaceNames: string[]
    /** Setup not finished: a Grok Bot with no webhook yet (2026-12-15). */
    unfinished?: boolean
    isAdmin: boolean
    onOpenSettings: () => void
}) {
    const yours = owner === 'you'
    const builtIn = agent.agentConnection === BUILT_IN_CONNECTION
    // The owner's settings, or an admin's off switch (revoking keys); Ro has no keys.
    const canOpen = !builtIn && (yours || isAdmin)
    // A local agent whose owner's computer isn't running it (2026-10-28).
    const offline = isAgentOffline(agent, useAgentsOnline(orgId))
    const [renaming, setRenamingState] = useState(false)
    const renamingRef = useRef(false)
    const setRenaming = (on: boolean) => {
        renamingRef.current = on
        setRenamingState(on)
    }
    const [draft, setDraft] = useState('')
    const [pendingName, setPendingName] = useState<string | null>(null)

    const startRename = () => {
        setDraft(agent.displayName)
        setRenaming(true)
    }
    const saveRename = async () => {
        if (!renamingRef.current) return
        setRenaming(false)
        const name = draft.replace(/\s+/g, ' ').trim()
        if (!name || name === agent.displayName) return
        setPendingName(name)
        try {
            await window.ipc.invoke('spaces:renameAgent', { orgId, agentId: agent.id, displayName: name })
            refreshOrgRoster(orgId)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agents.renameFailed'))
        } finally {
            setPendingName(null)
        }
    }
    const shownName = pendingName ?? agent.displayName

    return (
        <Card asChild variant="soft" interactive={canOpen}>
            <li data-reveal-host=""
                className={cn(
                    'group relative flex min-h-[188px] flex-col transition-transform duration-150',
                    canOpen && 'hover:-translate-y-px',
                )}
            >
                {canOpen && !renaming && (
                    // The whole card opens the agent; the menu and rename sit above it.
                    // Exception (kit/button): a transparent hit area over a card in a grid, the card is the surface.
                    <Pressable type="button" aria-label={t('files.openItemAria', { title: shownName })} onClick={onOpenSettings} className="absolute inset-0 rounded-lg" />
                )}
                <div className="flex items-start justify-between gap-2">
                    <AgentFace agent={{ ...agent, displayName: shownName }} />
                    <div className="flex items-center gap-1">
                    {/* Channel or personal, on every agent with an owner (2026-10-27). */}
                    <AccessBadge agent={agent} {...(typeof owner === 'object' ? { ownerName: owner.name } : {})} />
                    {/* On every card since 2026-12-19: the menu is how an agent is messaged, which anyone may do. */}
                    {(
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Reveal asChild>
                                    <IconButton
                                        type="button"
                                        label={t('agents.optionsAria', { name: shownName })}
                                        className="relative z-10 -mr-1.5 -mt-1.5"
                                    >
                                        <MoreHorizontal />
                                    </IconButton>
                                </Reveal>
                            </DropdownMenuTrigger>
                            {/* Rename focuses its field: the menu must not pull focus back to its trigger as it closes. */}
                            <DropdownMenuContent align="end" className="w-48" onCloseAutoFocus={(e) => { if (renamingRef.current) e.preventDefault() }}>
                                {yours && (
                                    <DropdownMenuItem onSelect={() => window.setTimeout(startRename, 0)}>
                                        <Pencil className="size-3.5" /> {t('common.rename')}
                                    </DropdownMenuItem>
                                )}
                                {/* The chart's rows carry the same items (agent-menu.tsx). */}
                                <AgentMenuItems agent={agent} selfId={selfId} home={home} canOpen={canOpen} actions={{ ...actions, onOpenSettings }} />
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    </div>
                </div>

                <div className="mt-5 min-w-0">
                    {renaming ? (
                        <Input
                            variant="inline"
                            size="sm"
                            value={draft}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => void saveRename()}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void saveRename()
                                if (e.key === 'Escape') setRenaming(false)
                            }}
                            aria-label={t('agents.agentName')}
                            maxLength={128}
                            autoFocus
                            className="relative z-10 -mx-2 text-base font-medium"
                        />
                    ) : (
                        <div className="truncate text-base font-medium" title={shownName}>{shownName}</div>
                    )}
                    <div className="mt-0.5 truncate text-sm text-ink-secondary">
                        {agentLabel(agent.agentKind, agent.agentConnection)}
                        {offline && <span className="text-muted-foreground">{t('agents.offlineSuffix')}</span>}
                        {unfinished && <span className="text-warning">{t('agents.setupNotFinishedSuffix')}</span>}
                    </div>
                    {/* Its description, from its owner (2026-10-29). */}
                    {agent.title && <p className="mt-1.5 line-clamp-2 text-sm leading-snug text-muted-foreground" title={agent.title}>{agent.title}</p>}
                </div>

                <div className="mt-auto flex items-center justify-between gap-2 pt-4 text-sm text-muted-foreground">
                    <span className="flex min-w-0 items-center gap-1.5">
                        {owner === 'you' ? (
                            <span>{t('agents.yours')}</span>
                        ) : owner === 'built-in' ? (
                            <span>{t('agents.builtIn')}</span>
                        ) : (
                            <>
                                <MemberAvatar id={owner.id} name={owner.name} size="sm" agent={false} />
                                <span className="truncate">{owner.name}</span>
                            </>
                        )}
                    </span>
                    <SpacesBadge names={spaceNames} />
                </div>
            </li>
        </Card>
    )
}

function SpacesBadge({ names }: { names: string[] }) {
    if (names.length === 0) return <span className="shrink-0 text-muted-foreground">{t('agents.noSharedSpaces')}</span>
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <span className="relative z-10 flex shrink-0 cursor-default items-center gap-1 tabular-nums">
                    <Hash className="size-3" />
                    {names.length === 1 ? t('agents.spaceOne', { count: names.length }) : t('agents.spacesCount', { count: names.length })}
                </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-60">
                {names.map((n) => `#${n}`).join(', ')}
            </TooltipContent>
        </Tooltip>
    )
}

/**
 * The card that adds one: New agent opens the dialog on its list of agents,
 * each with the places it runs (2026-12-07, Arjun); the hint names those
 * places. No way to add a bot from here (2026-11-09, Arjun: remove bots).
 */
function NewAgentCard({ creates, onNew }: { creates: boolean; onNew: () => void }) {
    // The places the agent list offers, in its order: this computer on the desktop, Rowboat's only when the org has it.
    const ways = [LOCAL_RUNTIME && t('agents.wayLocal'), creates && t('agents.wayManaged'), t('agents.wayExisting')].filter(Boolean) as string[]
    const hint = ways.length === 1 ? t('agents.connectExistingHint') : new Intl.ListFormat(getIntlLocale(), { type: 'disjunction' }).format(ways)
    return (
        <li className="flex min-h-[188px] flex-col rounded-xl border border-dashed border-foreground/20 transition-colors hover:border-foreground/35 hover:bg-accent dark:border-border dark:hover:border-foreground/25">
            {/* Exception (kit/button): the dashed card in the agents grid, the card is the surface. */}
            <Pressable
                type="button"
                onClick={onNew}
                className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl text-base text-muted-foreground transition-colors hover:text-foreground"
            >
                <span className="flex size-9 items-center justify-center rounded-full border border-foreground/15 bg-fill-soft dark:border-border dark:bg-transparent">
                    <Plus className="size-4" />
                </span>
                {t('agents.newAgent')}
                <span className="max-w-[16rem] px-4 text-center text-xs leading-snug text-muted-foreground">{hint.charAt(0).toUpperCase() + hint.slice(1)}</span>
            </Pressable>
        </li>
    )
}
