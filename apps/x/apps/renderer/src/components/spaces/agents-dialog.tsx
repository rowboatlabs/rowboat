import { useCallback, useEffect, useEffectEvent, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, Bot, Check, ChevronDown, ChevronRight, Code2, Hash, KeyRound, Loader2, MessageSquare, Plus, Sparkles, UserRound, Zap } from 'lucide-react'
import { ConnectIcon, ThisComputerIcon } from '@/components/spaces/path-icons'
import { ChoiceRow, GettingReady, RowboatMark } from '@/components/spaces/agent-onboarding'
import { readiness, type Funding, type PendingKey, type Purpose } from '@/lib/agent-onboarding'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { AgentPage } from '@/components/spaces/agent-page'
import { InstancePicker, type InstanceChoice } from '@/components/spaces/agent-instance-picker'
import { MaritimeAgentPicker } from '@/components/spaces/agent-maritime-picker'
import { AccessChoice, accessLabel } from '@/components/spaces/agent-access'
import { AgentLogo, ConnectAgent } from '@/components/spaces/agent-setup'
import { EngineCard, LocalAgentFields, useLocalAgents, useLocalEngine } from '@/components/spaces/local-agent'
import { PersonalityFields, saveAgentProfile } from '@/components/spaces/agent-personality'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { MemberAvatar } from '@/components/spaces/atoms'
import { applyProfileUpdate, refreshMembers, refreshOrgRoster, useOrgRoster } from '@/hooks/use-space-members'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { AGENT_SETUPS, KINDS, LLM_PROVIDERS_FOR_KIND, LLM_PROVIDER_INFO, MANAGED_KINDS, PLATFORMS, agentLabel, agentSetup, instanceLabel, isBot, kindInfo, personalAgentName, setupFor, type AgentSetup, type Logo } from '@/lib/agent-kinds'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// Agents (Harbor spec §4 Agent members, 2026-09-29): add an agent you own,
// connect whatever runs it, rotate and revoke keys. A key's secret is shown
// once, right after it is made, and never again — the org keeps only its
// hash. You see the agents you own; an admin sees every one and can revoke,
// never mint.
//
// Four screens, one job each (2026-09-30; the agent's page, 2026-10-01): the
// list, a roster to click into; adding one, which starts with how it connects
// (lib/agent-kinds.ts: Hermes, Replicas with its coding agent and key, Conductor, or
// Custom); connecting it with its new key, by the steps its setup gives; and
// its page (agent-page.tsx): its option defaults, its setup steps any time
// after, its keys, and a platform agent's key (Replicas) with Replace.
//
// Bots (2026-10-03, Arjun): PostHog and Cal.com run a service's commands, as
// Slack bots do, so the list shows them apart and Add bot offers them; Add
// agent offers the rest. To Harbor both are agent members.
//
// Create agent (2026-10-26): when the org's Harbor has Rowboat's own Maritime
// key, the list's primary action creates an agent Rowboat runs: a kind, a
// name, the spaces it joins, and for Claude Code the person's Anthropic key,
// which goes to the agent's VM and nowhere else. There is nothing to connect:
// the new agent's page shows it deploying, then ready, and lets its owner
// delete it from Maritime. Add agent stays for an agent the person runs.
//
// Personal agents (Harbor spec §4 Agent members, 2026-10-26): chosen on Add
// and on Create (2026-10-27), switched later from the agent's page. Only the
// owner can use one; everyone else sees it and its replies. Its name starts
// as "<your first name>'s <kind>".
//
// Local agents (2026-10-28): "On this computer" adds your own Claude Code or
// Codex, which this app runs. Always personal; Add asks where it works and
// how it approves instead of a key, and there is nothing to connect, so it
// goes straight to its page. Desktop only.

//
// The simple flow (2026-12-05, Arjun): New agent opens on two doors, Create a
// new agent and Bring an existing agent. Create asks what it is for, then what
// it runs on, then a name; general work is Hermes without saying so, coding
// asks Codex or Claude Code. Its last screen follows the agent to ready and
// does what is left (the key, or the ChatGPT sign-in). The chooser and forms
// above are unchanged behind Advanced setup. Pieces in agent-onboarding.tsx.

type SimpleStep = 'purpose' | 'kind' | 'funding' | 'name'
type Screen =
    | { name: 'list' }
    | { name: 'start' }
    | { name: 'bring' }
    | { name: 'choose' }
    | { name: 'simple'; step: SimpleStep }
    | { name: 'ready'; agentId: string; funding: Funding; spaceNames: string[] }
    | { name: 'add'; bot: boolean; local?: boolean }
    | { name: 'create' }
    | { name: 'connect'; agentId: string; agentName: string; secret: string; setupId: string; kind: string; instance?: string }
    | { name: 'agent'; agentId: string }

/** Who pays for a managed agent of each kind on a Harbor that bills (2026-11-04): the machine is always the owner's plan, at cost. */
function billingNote(kind: string): string {
    if (kind === 'hermes') return 'Runs on your Rowboat credits: its model calls and its machine (at cost) come from the same plan as the desktop app.'
    if (kind === 'codex') return 'Runs on your ChatGPT plan or OpenAI key, which you add on its page once it is ready. Its machine bills to your Rowboat plan, at cost.'
    return 'Runs on your Anthropic key. Its machine bills to your Rowboat plan, at cost.'
}
function Header({ title, description, icon, onBack, large = false }: { title: string; description: string; icon?: ReactNode; onBack?: () => void; large?: boolean }) {
    return (
        <DialogHeader className={cn('px-5 pt-5 text-left', large ? 'pb-1' : 'border-b border-border pb-4')}>
            {/* Back, then the icon with the title and its line stacked beside it (2026-11-13):
                the line sat under the back arrow, not under the name. */}
            <div className="flex min-w-0 items-center gap-2.5 pr-8">
                {onBack && (
                    <button
                        type="button"
                        aria-label="Back"
                        onClick={onBack}
                        className="-ml-1.5 shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                        <ArrowLeft className="size-4" />
                    </button>
                )}
                {icon}
                <div className="flex min-w-0 flex-col gap-0.5">
                    <DialogTitle className={cn('truncate', large ? 'text-lg font-semibold tracking-[-0.01em]' : 'text-sm font-semibold')}>{title}</DialogTitle>
                    <DialogDescription className={cn('truncate', large ? 'text-[13px]' : 'text-xs')}>{description}</DialogDescription>
                </div>
            </div>
        </DialogHeader>
    )
}

function Body({ children }: { children: ReactNode }) {
    return <div className="max-h-[calc(100vh-13rem)] min-w-0 overflow-y-auto px-5 py-4">{children}</div>
}

function Footer({ children }: { children: ReactNode }) {
    return <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">{children}</div>
}

/**
 * One way to get an agent, on the chooser (2026-10-28): its icon, what it is
 * in a line, and the marks of what it runs.
 */
function PathRow({ icon, title, note, logos = [], more, onClick }: {
    icon: ReactNode
    title: string
    note: string
    logos?: ReadonlyArray<Logo | undefined>
    /** How many more it offers than the marks shown. */
    more?: number
    onClick: () => void
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className="group flex w-full items-center gap-4 rounded-lg border border-black/[0.07] bg-[#f7f7f7] px-4 py-3.5 text-left transition-colors hover:border-black/[0.14] hover:bg-[#f1f1f1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring [.dark_&]:border-white/[0.08] [.dark_&]:bg-white/[0.03] [.dark_&]:hover:bg-white/[0.06]"
        >
            <span className="shrink-0 text-foreground/80">{icon}</span>
            <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium text-foreground">{title}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{note}</span>
            </span>
            {/* Overlapping marks, each whole on its own tile; the ring is the row's own grey, so they read as cut-outs. */}
            <span className="hidden shrink-0 items-center pl-1.5 sm:flex" aria-hidden>
                {logos.map((logo, i) => (
                    <span
                        key={i}
                        className="-ml-1.5 flex size-6 items-center justify-center rounded-md bg-white p-[3px] shadow-[0_0_0_1px_rgba(0,0,0,0.06)] ring-2 ring-[#f7f7f7] transition-colors group-hover:ring-[#f1f1f1] [.dark_&]:bg-neutral-800 [.dark_&]:ring-background [.dark_&]:group-hover:ring-background"
                    >
                        <AgentLogo logo={logo} className="size-full rounded-[3px] object-contain" />
                    </span>
                ))}
                {more ? <span className="ml-1.5 text-[11px] tabular-nums text-muted-foreground">+{more}</span> : null}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground" />
        </button>
    )
}

function SetupTile({ setup, selected, onSelect }: { setup: AgentSetup; selected: boolean; onSelect: () => void }) {
    return (
        <button
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={setup.label}
            onClick={onSelect}
            className={cn(
                'flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                selected ? 'border-foreground/50 bg-accent ring-1 ring-foreground/20' : 'border-border hover:bg-accent/50',
            )}
        >
            <AgentLogo logo={setup.logo} className="size-9" />
            <span className="min-w-0">
                <span className="block text-[13px] font-medium text-foreground">{setup.label}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{setup.description}</span>
            </span>
        </button>
    )
}

/** One of the kinds Rowboat creates, on the Create screen. */
function KindTile({ kind, description, selected, onSelect }: { kind: string; description: string; selected: boolean; onSelect: () => void }) {
    const info = kindInfo(kind)
    return (
        <button
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={info.label}
            onClick={onSelect}
            className={cn(
                'flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition-colors',
                selected ? 'border-foreground/50 bg-accent ring-1 ring-foreground/20' : 'border-border hover:bg-accent/50',
            )}
        >
            <AgentLogo logo={info.logo} className="size-9" />
            <span className="min-w-0">
                <span className="block text-[13px] font-medium text-foreground">{info.label}</span>
                <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{description}</span>
            </span>
        </button>
    )
}

const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/

/** "KEY=value" lines for a managed agent's environment: the variables, or the first line that is not one. */
function parseEnv(text: string): { env: Array<{ key: string; value: string }> } | { bad: string } {
    const env: Array<{ key: string; value: string }> = []
    for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        const at = line.indexOf('=')
        const key = at < 0 ? line : line.slice(0, at).trim()
        if (at < 0 || !ENV_KEY.test(key)) return { bad: line }
        env.push({ key, value: line.slice(at + 1).trim() })
    }
    return { env }
}

/**
 * Where the new agent goes: your DM with it, and which of your spaces it joins,
 * all by default, each one a tick. `direct` null hides the DM row (a setup that
 * opens the DM itself).
 */
function SpacePicker({ spaces: list, skipped, onChange, direct, onDirectChange, personal = false }: {
    spaces: spaces.Space[]
    skipped: ReadonlySet<string>
    onChange: (skipped: ReadonlySet<string>) => void
    direct: boolean | null
    onDirectChange: (on: boolean) => void
    personal?: boolean
}) {
    if (list.length === 0 && direct === null) return null
    const allIn = skipped.size === 0
    const toggle = (id: string) => {
        const next = new Set(skipped)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        onChange(next)
    }
    return (
        <div className="mt-4 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">Add it to</span>
                {list.length > 1 && <button
                    type="button"
                    onClick={() => onChange(allIn ? new Set(list.map((space) => space.id)) : new Set())}
                    className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                    {allIn ? 'None' : 'All spaces'}
                </button>}
            </div>
            <ul aria-label="Add it to" className="flex max-h-40 flex-col overflow-y-auto rounded-md border border-border">
                {direct !== null && (
                    <li className="border-b border-border last:border-b-0">
                        <PickRow on={direct} label="Direct message" icon={<MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />} onClick={() => onDirectChange(!direct)} />
                    </li>
                )}
                {list.map((space) => {
                    const on = !skipped.has(space.id)
                    return (
                        <li key={space.id} className="border-b border-border last:border-b-0">
                            <PickRow on={on} label={`#${space.name}`} text={space.name} icon={<Hash className="size-3.5 shrink-0 text-muted-foreground" />} onClick={() => toggle(space.id)} />
                        </li>
                    )
                })}
            </ul>
            <span className="text-[11px] text-muted-foreground">
                {personal
                    ? 'Everyone in these spaces sees it and its replies; only you can mention it or DM it.'
                    : 'Anyone in these spaces can mention it, or DM it.'}
                {' '}You can add it to more later from its page.
            </span>
        </div>
    )
}

function PickRow({ on, label, text, icon, onClick }: { on: boolean; label: string; text?: string; icon: ReactNode; onClick: () => void }) {
    return (
        <button type="button" role="checkbox" aria-checked={on} aria-label={label} onClick={onClick} className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-accent">
            <span className={cn('flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                {on && <Check className="size-2.5" />}
            </span>
            {icon}
            <span className="min-w-0 flex-1 truncate text-xs text-foreground">{text ?? label}</span>
        </button>
    )
}

/** The agent a platform runs (Replicas's coding agent, Agent37's Hermes or OpenClaw): its kind. */
function KindChoice({ label, kinds, selected, onSelect, first = false }: { label: string; kinds: readonly string[]; selected: string; onSelect: (kind: string) => void; first?: boolean }) {
    return (
        <div className={cn('flex flex-col gap-1.5', !first && 'mt-4')}>
            <span className="text-xs font-medium text-foreground">{label}</span>
            <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
                {kinds.map((k) => (
                    <button
                        key={k}
                        type="button"
                        role="radio"
                        aria-checked={k === selected}
                        aria-label={kindInfo(k).label}
                        onClick={() => onSelect(k)}
                        className={cn(
                            'flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs',
                            k === selected ? 'border-foreground/50 bg-accent font-medium text-foreground' : 'border-border text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                        )}
                    >
                        <AgentLogo logo={kindInfo(k).logo} className="size-4" />
                        {kindInfo(k).label}
                    </button>
                ))}
            </div>
        </div>
    )
}

/** A platform agent's key: its end, whether the platform rejected it, and Replace for the owner. */
/**
 * Where the dialog opens. The Agents page (2026-10-21) lists every agent
 * itself and opens this straight at adding one or at one agent's page; then
 * Back, Cancel and Done close the dialog instead of showing the list.
 */
// `request` (2026-11-02): a super agent's setup card opens the form for what it asked, filled in, and completing it settles the card.
export type AgentsDialogStart = { name: 'choose' } | { name: 'add'; bot: boolean } | { name: 'create' } | { name: 'agent'; agentId: string } | { name: 'request'; approval: spaces.Approval }

export function AgentsDialog({ org, open, onOpenChange, start }: {
    org: OrgWithSpaces
    open: boolean
    onOpenChange: (open: boolean) => void
    start?: AgentsDialogStart
}) {
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])
    const isAdmin = roster.find((m) => m.id === org.memberId)?.role === 'admin'
    const [agents, setAgents] = useState<spaces.AgentListing[] | null>(null)
    // Harbor's listing leaves out space connections' members (harbor spec §8 Space connections, 2026-11-28); a server that listed one would offer keys and settings it refuses.
    const activeAgents = agents?.filter(({ agent, hosting }) => !agent.deactivatedAt && !agent.removedAt && !isConnectionMember(agent) && hosting?.status !== 'deleting' && hosting?.status !== 'deleted') ?? null
    const [screen, setScreen] = useState<Screen>({ name: 'list' })
    const [busy, setBusy] = useState(false)
    const [chosen, setChosen] = useState<string | null>(null)
    const [chosenKind, setChosenKind] = useState<string | null>(null)
    const [name, setName] = useState('')
    const [nameEdited, setNameEdited] = useState(false)
    const [credential, setCredential] = useState('')
    const [instance, setInstance] = useState<InstanceChoice | null>(null)
    const [addError, setAddError] = useState<string | null>(null)
    // The spaces a new agent joins on Add: every one of yours unless unticked (2026-10-08).
    const [skippedSpaces, setSkippedSpaces] = useState<ReadonlySet<string>>(new Set())
    const [withDirect, setWithDirect] = useState(true)
    const [personal, setPersonal] = useState(false)
    const [progress, setProgress] = useState<string | null>(null)
    // The super agent's setup card this completes, when the card opened the form (2026-11-02).
    const [request, setRequest] = useState<{ id: string; connection?: string } | null>(null)
    // Its description and personality (2026-10-29): optional, saved right after it is added.
    const [profileTitle, setProfileTitle] = useState('')
    const [profileInstructions, setProfileInstructions] = useState('')
    // On this computer: where it works (code mode's default project until picked), how it approves, and whether its engine is ready.
    const local = useLocalAgents(open)
    const [localCwd, setLocalCwd] = useState('')
    const [localPolicy, setLocalPolicy] = useState<spaces.SpacesLocalAgent['policy']>('yolo')
    // Create agent: the kinds this org's Harbor creates (none until loaded, or on a Harbor with no Maritime key), and the form.
    const [managedKinds, setManagedKinds] = useState<string[]>([])
    // Billing (2026-11-04): what Harbor creates bills to its creator's Rowboat plan, and where that plan is upgraded.
    const [managedBilling, setManagedBilling] = useState<{ upgradeUrl?: string } | null>(null)
    const [createKind, setCreateKind] = useState<string | null>(null)
    const [anthropicKey, setAnthropicKey] = useState('')
    const [envText, setEnvText] = useState('')
    const [envOpen, setEnvOpen] = useState(false)
    // The simple flow's answers: what it is for, what it runs on, and a key for a kind that takes it once its machine is up.
    const [purpose, setPurpose] = useState<Purpose | null>(null)
    const [funding, setFunding] = useState<Funding | null>(null)
    const [llmProvider, setLlmProvider] = useState<spaces.LlmProvider>('openai')
    const [llmKey, setLlmKey] = useState('')
    const [pendingKey, setPendingKey] = useState<PendingKey | null>(null)
    // Which first screen the forms were reached from, so Back returns there.
    const [advanced, setAdvanced] = useState(false)
    // Add bot offers the bots, Add agent the rest; until the person picks, the first, and its first kind.
    const addingBot = screen.name === 'add' && screen.bot
    // On this computer is its own path from the chooser (2026-10-28); Connect offers everything else you run.
    const addingLocal = screen.name === 'add' && screen.local === true && LOCAL_RUNTIME
    // A setup card asks for one way of reaching it: only that one is offered.
    const offered = AGENT_SETUPS.filter((k) => (request?.connection ? k.connection === request.connection : addingBot ? k.bot === true : addingLocal ? k.local === true : !k.bot && !k.local))
    const setup = offered.find((k) => k.id === chosen) ?? offered[0]!
    // An agent that is one platform instance (Agent37) runs whatever its instance runs.
    const kind = setup.bindsInstance ? instance?.kind ?? setup.kinds[0]! : chosenKind && setup.kinds.includes(chosenKind) ? chosenKind : setup.kinds[0]!
    // The name suggests the setup's own, or the kind's, until the person types
    // one; a personal one's is yours ("Gagan's Claude Code", 2026-10-26).
    const baseName = setup.defaultName || kindInfo(kind).label
    const ownName = roster.find((m) => m.id === org.memberId)?.displayName
    // A local agent is always personal: it runs on your computer.
    const isPersonal = personal || setup.local === true
    const shownName = nameEdited ? name : isPersonal ? personalAgentName(ownName, baseName) : baseName
    const shownCwd = localCwd || local?.defaultCwd || ''
    // Its engine: Add installs it when it isn't on this computer yet (2026-10-28), so nobody leaves for Settings.
    const localEngine = useLocalEngine(kind === 'codex' ? 'codex' : 'claude-code', open && setup.local === true)
    const ready =
        shownName.trim() !== '' &&
        (!setup.local || (shownCwd !== '' && !localEngine.installing)) &&
        (!setup.credential || credential.trim() !== '') &&
        (!setup.bindsInstance || (instance !== null && (instance.type === 'existing' || Number.isFinite(instance.monthlyBudgetUsd))))

    const load = useCallback(async () => {
        try {
            const { agents: listing } = await window.ipc.invoke('spaces:listAgents', { orgId: org.id })
            setAgents(listing)
            for (const { agent } of listing) {
                if (agent.deactivatedAt || agent.removedAt) applyProfileUpdate(org.id, agent)
            }
        } catch (err) {
            setAgents([])
            toast(err instanceof Error ? err.message : 'Could not load agents', 'error')
        }
    }, [org.id])

    const startAdding = useCallback((bot: boolean, local = false) => {
        setChosen(null)
        setChosenKind(null)
        setName('')
        setNameEdited(false)
        setCredential('')
        setInstance(null)
        setAddError(null)
        setSkippedSpaces(new Set())
        setWithDirect(true)
        setPersonal(false)
        setProfileTitle('')
        setProfileInstructions('')
        setLocalCwd('')
        setLocalPolicy('yolo')
        setScreen({ name: 'add', bot, ...(local ? { local: true } : {}) })
    }, [])

    const startCreating = useCallback((simple = false) => {
        setCreateKind(null)
        setName('')
        setNameEdited(false)
        setAnthropicKey('')
        setEnvText('')
        setEnvOpen(false)
        setAddError(null)
        setSkippedSpaces(new Set())
        setWithDirect(true)
        setPersonal(false)
        setProfileTitle('')
        setProfileInstructions('')
        setPurpose(null)
        setFunding(null)
        setLlmProvider('openai')
        setLlmKey('')
        setScreen(simple ? { name: 'simple', step: 'purpose' } : { name: 'create' })
    }, [])

    // What the super agent asked for, filled in: the kind and name, its one space, no DM; the owner gives the rest.
    const startRequest = useCallback((approval: spaces.Approval) => {
        const action = approval.action
        if (action?.kind !== 'create_agent') return
        const setupOf = action.connection ? AGENT_SETUPS.find((k) => k.connection === action.connection) : undefined
        if (setupOf) {
            startAdding(setupOf.bot === true)
            setChosen(setupOf.id)
            setChosenKind(action.agentKind)
        } else startCreating()
        if (!setupOf) setCreateKind(action.agentKind)
        setName(action.displayName)
        setNameEdited(true)
        setSkippedSpaces(new Set(org.spaces.filter((space) => space.id !== approval.conversation.spaceId).map((space) => space.id)))
        setWithDirect(false)
        setRequest({ id: approval.id, ...(action.connection ? { connection: action.connection } : {}) })
    }, [org.spaces, startAdding, startCreating])

    const startName = start?.name
    const startBot = start?.name === 'add' && start.bot
    const startAgentId = start?.name === 'agent' ? start.agentId : undefined
    const startApproval = start?.name === 'request' ? start.approval : undefined
    const startApprovalId = startApproval?.id
    // Opening resets the dialog, so it runs only when the dialog opens or is
    // pointed somewhere new (2026-11-03). It used to run again whenever a
    // callback it used changed identity: startRequest follows org.spaces, a
    // new array on every listing refetch (focus, reconnect), and that blanked
    // the open agent's page, reloaded it and put it back on Overview.
    const opened = useEffectEvent(() => {
        setRequest(null)
        setAdvanced(false)
        setPendingKey(null)
        if (startApproval) startRequest(startApproval)
        else if (startName === 'add') startAdding(startBot)
        else if (startName === 'create') startCreating()
        else if (startName === 'choose') setScreen({ name: 'start' })
        else setScreen(startAgentId ? { name: 'agent', agentId: startAgentId } : { name: 'list' })
        setAgents(null)
        void load()
        // An org whose Harbor creates no agents (no Maritime key, or older) just has no Create button.
        window.ipc
            .invoke('spaces:managedAgentKinds', { orgId: org.id })
            .then(({ kinds, billed, upgradeUrl }) => {
                setManagedKinds(kinds.filter((k) => MANAGED_KINDS.some((m) => m.kind === k)))
                setManagedBilling(billed ? (upgradeUrl ? { upgradeUrl } : {}) : null)
            })
            .catch(() => setManagedKinds([]))
    })
    useEffect(() => {
        if (open) opened()
    }, [open, startName, startBot, startAgentId, startApprovalId, org.id])

    // Back to the chooser from one of its paths, else to the list, or out of the dialog when it was opened past the list.
    const fromChooser = (screen.name === 'add' && !screen.bot) || screen.name === 'create'
    const viaStart = start?.name === 'choose' || !start
    const back = () => {
        // The forms go back to the screen that led to them: the old chooser under Advanced setup, else the simple doors.
        if (fromChooser && viaStart) setScreen(advanced ? { name: 'choose' } : screen.name === 'add' && LOCAL_RUNTIME ? { name: 'bring' } : { name: 'start' })
        else if ((screen.name === 'choose' || screen.name === 'bring') && viaStart) setScreen({ name: 'start' })
        else if (screen.name === 'simple' && viaStart) {
            const step = screen.step
            if (step === 'purpose') setScreen({ name: 'start' })
            else if (step === 'kind') setScreen({ name: 'simple', step: 'purpose' })
            else if (step === 'funding') setScreen({ name: 'simple', step: purpose === 'coding' ? 'kind' : 'purpose' })
            else setScreen({ name: 'simple', step: 'funding' })
        } else if (start) onOpenChange(false)
        else setScreen({ name: 'list' })
    }
    // Cancel leaves the whole flow: out of the dialog when it was opened past the list, else to the list.
    const cancel = () => (start ? onOpenChange(false) : setScreen({ name: 'list' }))

    const offeredKinds = MANAGED_KINDS.filter((m) => managedKinds.includes(m.kind))
    const chosenManaged = createKind && managedKinds.includes(createKind) ? createKind : offeredKinds[0]?.kind ?? 'hermes'
    // The simple flow never names Hermes: a general agent starts as "Assistant".
    const simple = screen.name === 'simple'
    const createLabel = simple && purpose === 'general' ? 'Assistant' : kindInfo(chosenManaged).label
    const createName = nameEdited ? name : personal ? personalAgentName(ownName, createLabel) : createLabel
    // Codex first: it is the one a subscription covers today.
    const codingKinds = offeredKinds.filter((m) => m.kind !== 'hermes').sort((a, b) => Number(b.kind === 'codex') - Number(a.kind === 'codex'))
    const keyProviders = LLM_PROVIDERS_FOR_KIND[chosenManaged] ?? []
    const keyProvider = keyProviders.includes(llmProvider as never) ? llmProvider : (keyProviders[0] ?? 'openai')
    // Claude Code takes its key at creation; Hermes and Codex take one once the machine is up.
    const fundingReady = chosenManaged === 'claude-code' ? anthropicKey.trim().length >= 8 : funding === 'key' ? llmKey.trim().length >= 8 : funding !== null
    const parsedEnv = parseEnv(envText)
    const createReady = createName.trim() !== '' && (chosenManaged !== 'claude-code' || anthropicKey.trim() !== '') && !('bad' in parsedEnv)

    // The new agent into the spaces picked on the form, and your DM with it; one that refuses doesn't undo the agent.
    const settle = async (agent: spaces.Member, homeChannel: boolean) => {
        const into = org.spaces.filter((space) => !skippedSpaces.has(space.id))
        const joined = await Promise.allSettled(
            into.map((space) => window.ipc.invoke('spaces:addMembers', { orgId: org.id, spaceId: space.id, memberIds: [agent.id] })),
        )
        joined.forEach((result, i) => result.status === 'fulfilled' && refreshMembers(org.id, into[i]!.id, { force: true }))
        const missed = into.filter((_, i) => joined[i]!.status === 'rejected').map((space) => `#${space.name}`)
        // Your DM with it, in the sidebar like any DM (Hermes's setup opens it as its home channel anyway).
        // DMs are off while the server is one group chat (2026-10-07): no DM to open then.
        if (withDirect && !homeChannel) {
            await window.ipc.invoke('spaces:openDirect', { orgId: org.id, memberId: agent.id }).catch(() => missed.push('your direct messages'))
        }
        if (missed.length > 0) toast(`Couldn't add ${agent.displayName} to ${missed.join(', ')}`, 'error')
        // A short confirmation (2026-10-28): the screen moves on, so say it worked.
        else toast(`${agent.displayName} added`, 'success', 2000)
        // Your new agent is on your roster (and so in Add people) right away.
        refreshOrgRoster(org.id)
        await load()
    }

    // Maritime's refusal (a plan limit, say) shows under the form: nothing was created.
    const create = async () => {
        if (busy || 'bad' in parsedEnv) return
        setBusy(true)
        setAddError(null)
        try {
            setProgress(`Creating ${createName.trim()} on Maritime…`)
            const { agent } = await window.ipc.invoke('spaces:createManagedAgent', {
                orgId: org.id,
                displayName: createName.trim(),
                kind: chosenManaged,
                ...(chosenManaged === 'claude-code' ? { anthropicApiKey: anthropicKey.trim() } : {}),
                ...(parsedEnv.env.length > 0 ? { env: parsedEnv.env } : {}),
                ...(personal ? { personal: true } : {}),
                ...(request ? { request: request.id } : {}),
            })
            setAnthropicKey('')
            setEnvText('')
            await saveAgentProfile(org.id, agent.id, { title: profileTitle, instructions: profileInstructions })
            await settle(agent, false)
            if (simple) {
                // Its last screen follows it to ready, then adds the key or starts the sign-in.
                const runsOn: Funding = chosenManaged === 'claude-code' ? 'key' : (funding ?? 'default')
                setPendingKey(runsOn === 'key' && chosenManaged !== 'claude-code' ? { provider: keyProvider, apiKey: llmKey.trim() } : null)
                setLlmKey('')
                setScreen({ name: 'ready', agentId: agent.id, funding: runsOn, spaceNames: org.spaces.filter((space) => !skippedSpaces.has(space.id)).map((space) => space.name) })
            } else setScreen({ name: 'agent', agentId: agent.id })
        } catch (err) {
            setAddError(err instanceof Error ? err.message : 'Could not create the agent')
        } finally {
            setBusy(false)
            setProgress(null)
        }
    }

    // A refused platform key shows under its field, not as a toast: nothing was created.
    const add = async () => {
        if (busy) return
        setBusy(true)
        setAddError(null)
        try {
            // On this computer: main adds it and keeps its key; nothing to connect by hand.
            if (setup.local) {
                if (!localEngine.status?.installed) {
                    setProgress(`Enabling ${localEngine.label} on this computer…`)
                    await localEngine.install()
                    setProgress(null)
                }
                const { agent } = await window.ipc.invoke('spaces:addLocalAgent', {
                    orgId: org.id,
                    displayName: shownName.trim(),
                    kind: kind === 'codex' ? 'codex' : 'claude-code',
                    cwd: shownCwd,
                    policy: localPolicy,
                })
                await saveAgentProfile(org.id, agent.id, { title: profileTitle, instructions: profileInstructions })
                await settle(agent, false)
                setScreen({ name: 'agent', agentId: agent.id })
                return
            }
            // A new instance is created first, with the key being pasted; Harbor then checks it like any other.
            let instanceId: string | undefined
            if (setup.id === 'agent37' && instance?.type === 'new') {
                setProgress('Creating the Agent37 instance… this can take a few minutes.')
                const { instance: created } = await window.ipc.invoke('spaces:createSetupInstance', {
                    orgId: org.id,
                    connection: 'agent37',
                    key: credential.trim(),
                    kind: instance.kind,
                    name: `rowboat-${shownName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent'}`,
                    monthlyBudgetUsd: instance.monthlyBudgetUsd,
                    autoSleep: instance.autoSleep,
                })
                // If adding fails after this, the instance exists: keep it picked so a retry doesn't create another.
                setInstance({ type: 'existing', id: created.id, kind: created.kind ?? instance.kind, name: created.name })
                instanceId = created.id
                setProgress(`Created ${instanceLabel(created)}. Adding the agent…`)
            } else if (setup.bindsInstance && instance?.type === 'existing') {
                instanceId = instance.id
            }
            const { agent, key } = await window.ipc.invoke('spaces:addAgent', {
                orgId: org.id,
                displayName: shownName.trim(),
                kind,
                connection: setup.connection,
                ...(setup.credential ? { credential: credential.trim() } : {}),
                ...(instanceId ? { instance: instanceId } : {}),
                ...(personal ? { personal: true } : {}),
                ...(request ? { request: request.id } : {}),
            })
            setCredential('')
            setInstance(null)
            if (!addingBot) await saveAgentProfile(org.id, agent.id, { title: profileTitle, instructions: profileInstructions })
            await settle(agent, setup.wantsHomeChannel === true)
            setScreen({ name: 'connect', agentId: agent.id, agentName: agent.displayName, secret: key.secret, setupId: setup.id, kind, ...(agent.agentInstance ? { instance: agent.agentInstance } : {}) })
        } catch (err) {
            setAddError(err instanceof Error ? err.message : `Could not add the ${addingBot ? 'bot' : 'agent'}`)
        } finally {
            setBusy(false)
            setProgress(null)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* One column that may shrink: long setup lines wrap inside it instead of widening the dialog. */}
            <DialogContent className={cn('grid-cols-[minmax(0,1fr)] gap-0 overflow-hidden p-0', screen.name === 'agent' ? 'sm:max-w-3xl' : screen.name === 'connect' ? 'sm:max-w-2xl' : 'sm:max-w-xl')}>
                {screen.name === 'list' && (
                    <>
                        <Header
                            title={`Agents and bots in ${org.name}`}
                            description="Agents work things out for themselves; bots run a service's commands. Each is a member with its own key: add one, connect it, then add it to spaces."
                        />
                        <Body>
                            {activeAgents === null ? (
                                <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Loading agents…</div>
                            ) : activeAgents.length === 0 ? (
                                <div className="flex flex-col items-center gap-2 py-8 text-center">
                                    <Bot className="size-6 text-muted-foreground" />
                                    <div className="text-sm font-medium">{isAdmin ? 'No agents or bots in this server yet' : 'You have no agents or bots yet'}</div>
                                    <div className="max-w-xs text-xs text-muted-foreground">
                                        {offeredKinds.length > 0 ? 'Create an agent and Rowboat runs it for you, or add one you run: ' : 'Add an agent to connect '}
                                        Hermes, a coding agent in Replicas or Conductor, or anything that speaks the agent contract, or a bot for PostHog or Cal.com.
                                    </div>
                                </div>
                            ) : (
                                <div className="flex flex-col gap-3">
                                    {([['Agents', activeAgents.filter((a) => !isBot(a.agent.agentKind))], ['Bots', activeAgents.filter((a) => isBot(a.agent.agentKind))]] as const).map(([heading, group]) =>
                                        group.length === 0 ? null : (
                                            <section key={heading} aria-label={heading}>
                                                <h3 className="mb-1 text-[11px] font-medium text-muted-foreground">{heading}</h3>
                                                <ul className="-mx-2 flex flex-col">
                                                    {group.map(({ agent, keys, credential, hosting }) => {
                                                        const mine = agent.ownerId === org.memberId
                                                        const live = keys.filter((k) => !k.revokedAt)
                                                        return (
                                                            <li key={agent.id}>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setScreen({ name: 'agent', agentId: agent.id })}
                                                                    className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-accent"
                                                                >
                                                                    <MemberAvatar id={agent.id} name={agent.displayName} size="md" agent agentKind={agent.agentKind} />
                                                                    <div className="min-w-0 flex-1">
                                                                        <div className="truncate text-sm font-medium">{agent.displayName}</div>
                                                                        <div className="truncate text-[11px] text-muted-foreground">
                                                                            {agentLabel(agent.agentKind, agent.agentConnection)}
                                                                            {accessLabel(agent) && ` · ${accessLabel(agent)}`}
                                                                            {' · '}
                                                                            {agent.ownerId ? (mine ? 'Yours' : `Owned by ${names.get(agent.ownerId) ?? 'another member'}`) : 'Managed by admins'}
                                                                            {' · '}
                                                                            {live.length === 0 ? 'no active keys' : live.length === 1 ? '1 key' : `${live.length} keys`}
                                                                            {credential?.rejectedAt && <span className="text-destructive">{' · '}Key rejected</span>}
                                                                            {hosting?.funding === 'trial' && (hosting.trial?.closedAt ? <span className="text-destructive">{' · '}trial over</span> : <span>{' · '}trial credit</span>)}
                                                                        </div>
                                                                    </div>
                                                                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                                                                </button>
                                                            </li>
                                                        )
                                                    })}
                                                </ul>
                                            </section>
                                        ),
                                    )}
                                </div>
                            )}
                        </Body>
                        <Footer>
                            <Button size="sm" variant="outline" onClick={() => startAdding(true)}>
                                <Plus className="size-3.5" /> Add bot
                            </Button>
                            <Button size="sm" onClick={() => (setAdvanced(false), setScreen({ name: 'start' }))}>
                                <Plus className="size-3.5" /> New agent
                            </Button>
                        </Footer>
                    </>
                )}

                {screen.name === 'start' && (
                    <>
                        <Header large title="Add an agent" description="An agent is a teammate you can mention in any space." {...(start?.name === 'choose' ? {} : { onBack: back })} />
                        <Body>
                            <div className="flex flex-col gap-2">
                                {offeredKinds.length > 0 && (
                                    <PathRow
                                        icon={<RowboatMark />}
                                        title="Create a new agent"
                                        note="Rowboat sets it up and runs it in the cloud. Ready in a minute or two, works from any device."
                                        onClick={() => (setAdvanced(false), startCreating(true))}
                                    />
                                )}
                                <PathRow
                                    icon={<ConnectIcon />}
                                    title="Bring an existing agent"
                                    note={LOCAL_RUNTIME ? 'Connect one you already have: Claude Code or Codex on this computer, or one running elsewhere.' : 'Connect one you already run: Hermes, Replicas, Conductor, Agent37, Maritime, or a custom agent.'}
                                    onClick={() => {
                                        setAdvanced(false)
                                        // On the web there is no "this computer", so there is nothing to ask.
                                        if (LOCAL_RUNTIME) setScreen({ name: 'bring' })
                                        else startAdding(false)
                                    }}
                                />
                            </div>
                        </Body>
                        <div className="flex items-center justify-between gap-2 border-t border-border px-5 py-3 text-xs text-muted-foreground">
                            <span>Know exactly what you want?</span>
                            <button type="button" onClick={() => (setAdvanced(true), setScreen({ name: 'choose' }))} className="underline underline-offset-2 hover:text-foreground">
                                Advanced setup
                            </button>
                        </div>
                    </>
                )}

                {screen.name === 'bring' && (
                    <>
                        <Header large title="Bring an existing agent" description="Where does it run?" onBack={back} />
                        <Body>
                            <div className="flex flex-col gap-2">
                                <PathRow
                                    icon={<ThisComputerIcon />}
                                    title="On this computer"
                                    note="Your own Claude Code or Codex, signed in as you. Only you can use it, while this device is on."
                                    logos={[KINDS['claude-code']?.logo, KINDS.codex?.logo]}
                                    onClick={() => startAdding(false, true)}
                                />
                                <PathRow
                                    icon={<ConnectIcon />}
                                    title="Somewhere else"
                                    note="Hermes, Replicas, Conductor, Agent37, Maritime, or a custom agent. The steps to connect it come next."
                                    logos={[KINDS.hermes?.logo, PLATFORMS.replicas?.logo, PLATFORMS.conductor?.logo, PLATFORMS.agent37?.logo]}
                                    more={2}
                                    onClick={() => startAdding(false)}
                                />
                            </div>
                        </Body>
                    </>
                )}

                {screen.name === 'simple' && screen.step === 'purpose' && (
                    <>
                        <Header large title="Create a new agent" description="What should it help with?" onBack={back} />
                        <Body>
                            <div className="flex flex-col gap-2">
                                {managedKinds.includes('hermes') && (
                                    <ChoiceRow
                                        icon={<Sparkles className="size-5" />}
                                        title="General work"
                                        note="Research, writing, summaries, follow-ups, and the apps you connect (email, calendar, docs)."
                                        onClick={() => {
                                            setPurpose('general')
                                            setCreateKind('hermes')
                                            setFunding(null)
                                            setScreen({ name: 'simple', step: 'funding' })
                                        }}
                                    />
                                )}
                                {codingKinds.length > 0 && (
                                    <ChoiceRow
                                        icon={<Code2 className="size-5" />}
                                        title="Coding"
                                        note="Works in your repositories: reads code, makes changes, opens pull requests."
                                        onClick={() => {
                                            setPurpose('coding')
                                            setScreen({ name: 'simple', step: 'kind' })
                                        }}
                                    />
                                )}
                            </div>
                        </Body>
                    </>
                )}

                {screen.name === 'simple' && screen.step === 'kind' && (
                    <>
                        <Header large title="Create a coding agent" description="Which one would you like?" onBack={back} />
                        <Body>
                            <div className="flex flex-col gap-2">
                                {codingKinds.map((m) => (
                                    <ChoiceRow
                                        key={m.kind}
                                        icon={<AgentLogo logo={kindInfo(m.kind).logo} className="size-7" />}
                                        title={kindInfo(m.kind).label}
                                        tag={m.kind === 'codex' ? 'Works with ChatGPT Plus / Pro' : 'API key'}
                                        note={
                                            m.kind === 'codex' ? (
                                                <>
                                                    OpenAI’s coding agent. <span className="font-medium text-foreground">Use your ChatGPT subscription</span>, or an OpenAI API key.
                                                </>
                                            ) : (
                                                'Anthropic’s coding agent. Runs on your Anthropic API key.'
                                            )
                                        }
                                        onClick={() => {
                                            setCreateKind(m.kind)
                                            setFunding(m.kind === 'claude-code' ? 'key' : null)
                                            setLlmKey('')
                                            setScreen({ name: 'simple', step: 'funding' })
                                        }}
                                    />
                                ))}
                            </div>
                        </Body>
                    </>
                )}

                {screen.name === 'simple' && screen.step === 'funding' && (
                    <form
                        className="contents"
                        onSubmit={(e) => {
                            e.preventDefault()
                            if (fundingReady) setScreen({ name: 'simple', step: 'name' })
                        }}
                    >
                        <Header
                            large
                            title={purpose === 'coding' ? 'Create a coding agent' : 'Create a new agent'}
                            description={purpose === 'coding' ? `How should ${kindInfo(chosenManaged).label} run?` : 'What should it run on?'}
                            onBack={back}
                        />
                        <Body>
                            <div role="radiogroup" aria-label="What it runs on" className="flex flex-col gap-2">
                                {chosenManaged === 'codex' && (
                                    <ChoiceRow
                                        icon={<UserRound className="size-5" />}
                                        title="My ChatGPT subscription"
                                        tag="No API key"
                                        note="Sign in with ChatGPT in the last step. Your plan covers the model."
                                        selected={funding === 'chatgpt'}
                                        onClick={() => setFunding('chatgpt')}
                                    />
                                )}
                                {chosenManaged === 'hermes' && (
                                    <ChoiceRow
                                        icon={<Zap className="size-5" />}
                                        title={managedBilling ? 'Rowboat credits' : 'Free trial credit'}
                                        note={
                                            managedBilling
                                                ? 'Nothing to set up. Uses the credits on your Rowboat plan, the same ones as the desktop app.'
                                                : 'Nothing to set up. Rowboat covers it while you try it out; add your own key on its page any time.'
                                        }
                                        selected={funding === 'default'}
                                        onClick={() => setFunding('default')}
                                    />
                                )}
                                {chosenManaged === 'claude-code' ? (
                                    <ChoiceRow icon={<KeyRound className="size-5" />} title="An Anthropic API key" note="You pay Anthropic for what it uses." selected onClick={() => undefined}>
                                        <Input
                                            type="password"
                                            value={anthropicKey}
                                            onChange={(e) => setAnthropicKey(e.target.value)}
                                            placeholder="sk-ant-…"
                                            aria-label="Anthropic API key"
                                            className="h-9 text-sm"
                                            autoComplete="off"
                                            autoFocus
                                        />
                                        <span className="text-[11px] text-muted-foreground">It goes to the agent’s machine and nowhere else; Rowboat keeps no copy.</span>
                                    </ChoiceRow>
                                ) : (
                                    <ChoiceRow
                                        icon={<KeyRound className="size-5" />}
                                        title={chosenManaged === 'codex' ? 'An OpenAI API key' : 'My own API key'}
                                        note={chosenManaged === 'codex' ? 'You pay OpenAI for what it uses.' : 'OpenAI, Anthropic or OpenRouter. You pay the provider directly.'}
                                        selected={funding === 'key'}
                                        onClick={() => setFunding('key')}
                                    >
                                        <div className="flex gap-1.5">
                                            {keyProviders.length > 1 && (
                                                <select aria-label="Provider" value={keyProvider} onChange={(e) => setLlmProvider(e.target.value as spaces.LlmProvider)} className="h-9 rounded-md border border-border bg-background px-2 text-xs">
                                                    {keyProviders.map((p) => (
                                                        <option key={p} value={p}>{LLM_PROVIDER_INFO[p].label}</option>
                                                    ))}
                                                </select>
                                            )}
                                            <Input
                                                type="password"
                                                value={llmKey}
                                                onChange={(e) => setLlmKey(e.target.value)}
                                                placeholder={LLM_PROVIDER_INFO[keyProvider].keyPlaceholder}
                                                aria-label="API key"
                                                className="h-9 min-w-0 flex-1 text-sm"
                                                autoComplete="off"
                                                autoFocus
                                            />
                                        </div>
                                        <span className="text-[11px] text-muted-foreground">Added as soon as its machine is up. It goes to the agent’s machine and nowhere else; Rowboat keeps its last characters.</span>
                                    </ChoiceRow>
                                )}
                                {chosenManaged === 'codex' && !managedBilling && (
                                    <ChoiceRow
                                        icon={<Zap className="size-5" />}
                                        title="Free trial credit"
                                        note="Nothing to set up. Rowboat covers it while you try it out; sign in or add a key on its page later."
                                        selected={funding === 'default'}
                                        onClick={() => setFunding('default')}
                                    />
                                )}
                            </div>
                        </Body>
                        <Footer>
                            <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={!fundingReady}>Continue</Button>
                        </Footer>
                    </form>
                )}

                {screen.name === 'simple' && screen.step === 'name' && (
                    <form
                        className="contents"
                        onSubmit={(e) => {
                            e.preventDefault()
                            if (createReady) void create()
                        }}
                    >
                        <Header large title={purpose === 'coding' ? 'Create a coding agent' : 'Create a new agent'} description="Give it a name and a place to work." onBack={back} />
                        <Body>
                            <label className="flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-foreground">Name</span>
                                <Input
                                    value={createName}
                                    onChange={(e) => {
                                        setNameEdited(true)
                                        setName(e.target.value)
                                    }}
                                    placeholder="e.g. Scout"
                                    aria-label="Agent name"
                                    className="h-9 text-sm"
                                    maxLength={128}
                                    autoFocus
                                />
                                <span className="text-[11px] text-muted-foreground">How it appears in Spaces, and what people type to mention it.</span>
                            </label>
                            <AccessChoice className="mt-4" personal={personal} onChange={setPersonal} note="You can change this later from its page." />
                            <SpacePicker spaces={org.spaces} skipped={skippedSpaces} onChange={setSkippedSpaces} direct={withDirect} onDirectChange={setWithDirect} personal={personal} />
                            {managedBilling && <p className="mt-3 text-[11px] text-muted-foreground">Its machine bills to your Rowboat plan, at cost.</p>}
                            {progress && <div className="mt-3 text-xs text-muted-foreground">{progress}</div>}
                            {addError && <div role="alert" className="mt-3 text-xs text-destructive">{addError}</div>}
                        </Body>
                        <Footer>
                            <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
                            {managedBilling?.upgradeUrl && addError?.startsWith('Your Rowboat plan includes') && (
                                <Button type="button" size="sm" variant="outline" onClick={() => window.open(managedBilling.upgradeUrl)}>
                                    Upgrade
                                </Button>
                            )}
                            <Button type="submit" size="sm" disabled={!createReady || busy}>
                                {busy && <Loader2 className="size-3.5 animate-spin" />}
                                Create agent
                            </Button>
                        </Footer>
                    </form>
                )}

                {screen.name === 'ready' &&
                    (() => {
                        const listing = agents?.find((a) => a.agent.id === screen.agentId)
                        if (!listing) return <Body><div className="flex items-center gap-2 py-6 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Loading…</div></Body>
                        const state = readiness(listing.hosting, screen.funding, pendingKey)
                        const agentName = listing.agent.displayName
                        return (
                            <>
                                <Header
                                    large
                                    title={state === 'ready' ? `${agentName} is ready` : state === 'sign-in' ? `${agentName} is almost ready` : state === 'failed' ? `${agentName} could not be set up` : `${agentName} is getting ready`}
                                    description={
                                        state === 'ready'
                                            ? screen.funding === 'chatgpt' ? 'Signed in with ChatGPT. Your plan covers the model.' : screen.funding === 'key' ? 'Running on your API key.' : managedBilling ? 'Running on your Rowboat credits.' : 'Running on Rowboat’s trial credit.'
                                            : state === 'sign-in' ? 'One step left: sign in with ChatGPT.'
                                            : state === 'failed' ? 'Something went wrong on the way.'
                                            : 'A minute or two. You can close this; it keeps going.'
                                    }
                                />
                                <Body>
                                    <GettingReady
                                        orgId={org.id}
                                        agent={listing.agent}
                                        hosting={listing.hosting}
                                        funding={screen.funding}
                                        pendingKey={pendingKey}
                                        spaceNames={screen.spaceNames}
                                        onKeyApplied={() => setPendingKey(null)}
                                        onChanged={load}
                                        onOpenPage={() => setScreen({ name: 'agent', agentId: screen.agentId })}
                                    />
                                </Body>
                                <Footer>
                                    <Button type="button" size="sm" variant="ghost" onClick={() => setScreen({ name: 'agent', agentId: screen.agentId })}>Open {agentName}’s page</Button>
                                    <Button type="button" size="sm" variant={state === 'ready' ? 'default' : 'outline'} onClick={() => onOpenChange(false)}>{state === 'ready' ? 'Done' : 'Close'}</Button>
                                </Footer>
                            </>
                        )
                    })()}

                {screen.name === 'choose' && (
                    <>
                        <Header large title="New agent" description="Where should it run?" onBack={back} />
                        <Body>
                            <div className="flex flex-col gap-2">
                                {LOCAL_RUNTIME && (
                                    <PathRow
                                        icon={<ThisComputerIcon />}
                                        title="On this computer"
                                        note="Runs locally on your Claude Code or Codex login. Only you can use it, while this device is on."
                                        logos={[KINDS['claude-code']?.logo, KINDS.codex?.logo]}
                                        onClick={() => startAdding(false, true)}
                                    />
                                )}
                                {offeredKinds.length > 0 && (
                                    <PathRow
                                        icon={<RowboatMark />}
                                        title="Rowboat runs it"
                                        note="Set up once, use it anytime from any device. Runs in the cloud."
                                        logos={offeredKinds.map((m) => KINDS[m.kind]?.logo)}
                                        onClick={() => startCreating()}
                                    />
                                )}
                                <PathRow
                                    icon={<ConnectIcon />}
                                    title="Connect one you already run"
                                    note="Hermes, Replicas, Conductor, Agent37, Maritime, or a custom agent."
                                    logos={[KINDS.hermes?.logo, PLATFORMS.replicas?.logo, PLATFORMS.conductor?.logo, PLATFORMS.agent37?.logo]}
                                    more={2}
                                    onClick={() => startAdding(false)}
                                />
                            </div>
                        </Body>
                    </>
                )}

                {screen.name === 'add' && (
                    <form
                        className="contents"
                        onSubmit={(e) => {
                            e.preventDefault()
                            if (ready) void add()
                        }}
                    >
                        <Header
                            title={addingBot ? 'Add a bot' : addingLocal ? 'Run an agent on this computer' : 'Connect an agent you run'}
                            description={
                                addingBot
                                    ? 'Choose the service. It answers commands with your key for it.'
                                    : addingLocal
                                      ? 'Runs locally on your login. Only you can use it.'
                                      : 'Choose where it runs. The steps to connect it come next.'
                            }
                            onBack={back}
                        />
                        <Body>
                            <div role="radiogroup" aria-label={addingBot ? 'Which service' : 'How it connects'} className={cn('grid grid-cols-2 gap-2', offered.length === 1 && 'hidden')}>
                                {offered.map((k) => (
                                    <SetupTile
                                        key={k.id}
                                        setup={k}
                                        selected={k.id === setup.id}
                                        onSelect={() => {
                                            setChosen(k.id)
                                            setAddError(null)
                                        }}
                                    />
                                ))}
                            </div>
                            {setup.kinds.length > 1 && !setup.bindsInstance && <KindChoice label={setup.kindChoice ?? 'Agent'} kinds={setup.kinds} selected={kind} onSelect={setChosenKind} first={offered.length === 1} />}
                            {setup.local && (
                                <div className="mt-4">
                                    <EngineCard engine={localEngine} />
                                </div>
                            )}
                            {setup.local ? (
                                <p className="mt-4 text-[11px] leading-snug text-muted-foreground">
                                    Personal: it runs on your computer, so only you can mention it or DM it. Others see it and its replies. It answers while Rowboat is open here.
                                </p>
                            ) : (
                                <AccessChoice className="mt-4" personal={personal} onChange={setPersonal} note="You can change this later from its page." />
                            )}
                            <label className="mt-4 flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-foreground">Name</span>
                                <Input
                                    value={shownName}
                                    onChange={(e) => {
                                        setNameEdited(true)
                                        setName(e.target.value)
                                    }}
                                    placeholder="e.g. Scout"
                                    aria-label={addingBot ? 'Bot name' : 'Agent name'}
                                    className="h-9 text-sm"
                                    maxLength={128}
                                    autoFocus
                                />
                                <span className="text-[11px] text-muted-foreground">How it appears in Spaces, and what people type to mention it.</span>
                            </label>
                            {!addingBot && (
                                <div className="mt-4">
                                    <PersonalityFields name={shownName} kind={kindInfo(kind).label} title={profileTitle} onTitle={setProfileTitle} instructions={profileInstructions} onInstructions={setProfileInstructions} />
                                </div>
                            )}
                            {setup.credential && (
                                <label className="mt-4 flex flex-col gap-1.5">
                                    <span className="text-xs font-medium text-foreground">{setup.credential.label}</span>
                                    <Input
                                        type="password"
                                        value={credential}
                                        onChange={(e) => {
                                            setCredential(e.target.value)
                                            setAddError(null)
                                        }}
                                        placeholder={setup.credential.placeholder}
                                        aria-label={setup.credential.label}
                                        className="h-9 text-sm"
                                        autoComplete="off"
                                    />
                                    <span className="text-[11px] text-muted-foreground">{setup.credential.note}</span>
                                </label>
                            )}
                            {setup.local && <LocalAgentFields cwd={shownCwd} onCwd={setLocalCwd} policy={localPolicy} onPolicy={setLocalPolicy} />}
                            {setup.id === 'agent37' && <InstancePicker orgId={org.id} credential={credential} choice={instance} onChoice={setInstance} />}
                            {setup.id === 'maritime' && <MaritimeAgentPicker orgId={org.id} credential={credential} choice={instance} onChoice={setInstance} />}
                            <SpacePicker
                                spaces={org.spaces}
                                skipped={skippedSpaces}
                                onChange={setSkippedSpaces}
                                direct={setup.wantsHomeChannel ? null : withDirect}
                                onDirectChange={setWithDirect}
                                personal={isPersonal}
                            />
                            {progress && <div className="mt-3 text-xs text-muted-foreground">{progress}</div>}
                            {addError && <div role="alert" className="mt-3 text-xs text-destructive">{addError}</div>}
                        </Body>
                        <Footer>
                            <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={!ready || busy}>
                                {busy && <Loader2 className="size-3.5 animate-spin" />}
                                {addingBot ? 'Add bot' : setup.local && localEngine.status && !localEngine.status.installed ? `Enable ${localEngine.label} and add` : 'Add agent'}
                            </Button>
                        </Footer>
                    </form>
                )}

                {screen.name === 'create' && (
                    <form
                        className="contents"
                        onSubmit={(e) => {
                            e.preventDefault()
                            if (createReady) void create()
                        }}
                    >
                        <Header
                            title="Create an agent"
                            description={
                                managedBilling
                                    ? "Rowboat runs it for you, on Maritime. Pick what it runs and a name; it's ready in a minute or two, with nothing to connect. It bills to your Rowboat plan."
                                    : "Rowboat runs it for you, on Maritime. Pick what it runs and a name; it's ready in a minute or two, with nothing to connect. Hermes and Codex start on Rowboat's trial credit; add your own key on the agent's page any time, and the trial ends then."
                            }
                            onBack={back}
                        />
                        <Body>
                            <div role="radiogroup" aria-label="Agent" className="grid grid-cols-2 gap-2">
                                {offeredKinds.map((m) => (
                                    <KindTile
                                        key={m.kind}
                                        kind={m.kind}
                                        description={managedBilling ? m.billedDescription : m.description}
                                        selected={m.kind === chosenManaged}
                                        onSelect={() => {
                                            setCreateKind(m.kind)
                                            setAddError(null)
                                        }}
                                    />
                                ))}
                            </div>
                            {managedBilling && <p className="mt-2 text-[11px] text-muted-foreground">{billingNote(chosenManaged)}</p>}
                            <AccessChoice className="mt-4" personal={personal} onChange={setPersonal} note="You can change this later from its page." />
                            <label className="mt-4 flex flex-col gap-1.5">
                                <span className="text-xs font-medium text-foreground">Name</span>
                                <Input
                                    value={createName}
                                    onChange={(e) => {
                                        setNameEdited(true)
                                        setName(e.target.value)
                                    }}
                                    placeholder="e.g. Scout"
                                    aria-label="Agent name"
                                    className="h-9 text-sm"
                                    maxLength={128}
                                    autoFocus
                                />
                                <span className="text-[11px] text-muted-foreground">How it appears in Spaces, and what people type to mention it.</span>
                            </label>
                            <div className="mt-4">
                                <PersonalityFields name={createName} kind={kindInfo(chosenManaged).label} title={profileTitle} onTitle={setProfileTitle} instructions={profileInstructions} onInstructions={setProfileInstructions} />
                            </div>
                            {chosenManaged === 'claude-code' && (
                                <label className="mt-4 flex flex-col gap-1.5">
                                    <span className="text-xs font-medium text-foreground">Anthropic API key</span>
                                    <Input
                                        type="password"
                                        value={anthropicKey}
                                        onChange={(e) => {
                                            setAnthropicKey(e.target.value)
                                            setAddError(null)
                                        }}
                                        placeholder="sk-ant-…"
                                        aria-label="Anthropic API key"
                                        className="h-9 text-sm"
                                        autoComplete="off"
                                    />
                                    <span className="text-[11px] text-muted-foreground">Claude Code runs on it. It goes to the agent's environment on Maritime and nowhere else; Rowboat keeps no copy.</span>
                                </label>
                            )}
                            <div className="mt-4 flex flex-col gap-1.5">
                                <button
                                    type="button"
                                    aria-expanded={envOpen}
                                    onClick={() => setEnvOpen((v) => !v)}
                                    className="flex items-center gap-1 self-start text-xs font-medium text-foreground"
                                >
                                    <ChevronDown className={cn('size-3.5 text-muted-foreground transition-transform', !envOpen && '-rotate-90')} />
                                    Environment variables
                                </button>
                                {envOpen && (
                                    <>
                                        <Textarea
                                            value={envText}
                                            onChange={(e) => {
                                                setEnvText(e.target.value)
                                                setAddError(null)
                                            }}
                                            placeholder={'GH_TOKEN=ghp_…\nONE_PER_LINE=value'}
                                            aria-label="Environment variables"
                                            className="min-h-20 font-mono text-xs"
                                            spellCheck={false}
                                        />
                                        <span className="text-[11px] text-muted-foreground">
                                            {'bad' in parsedEnv
                                                ? `Not a KEY=value line: ${parsedEnv.bad}`
                                                : 'Tokens the agent needs in its VM, one KEY=value per line. Maritime keeps them as secrets; Rowboat keeps no copy.'}
                                        </span>
                                    </>
                                )}
                            </div>
                            <SpacePicker
                                spaces={org.spaces}
                                skipped={skippedSpaces}
                                onChange={setSkippedSpaces}
                                direct={withDirect}
                                onDirectChange={setWithDirect}
                                personal={personal}
                            />
                            {progress && <div className="mt-3 text-xs text-muted-foreground">{progress}</div>}
                            {addError && <div role="alert" className="mt-3 text-xs text-destructive">{addError}</div>}
                        </Body>
                        <Footer>
                            <Button type="button" size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
                            {/* Past the plan's agents (2026-11-04): Harbor says so, and the way out is the upgrade. */}
                            {managedBilling?.upgradeUrl && addError?.startsWith('Your Rowboat plan includes') && (
                                <Button type="button" size="sm" variant="outline" onClick={() => window.open(managedBilling.upgradeUrl)}>
                                    Upgrade
                                </Button>
                            )}
                            <Button type="submit" size="sm" disabled={!createReady || busy}>
                                {busy && <Loader2 className="size-3.5 animate-spin" />}
                                Create agent
                            </Button>
                        </Footer>
                    </form>
                )}

                {screen.name === 'connect' && (
                    <>
                        <Header
                            title={`Connect ${screen.agentName}`}
                            description="This is the only time its key is shown. Finish these steps before you close this."
                            icon={<AgentLogo logo={kindInfo(screen.kind).logo ?? agentSetup(screen.setupId).logo} className="size-5" />}
                        />
                        <Body>
                            <ConnectAgent
                                org={org}
                                setup={agentSetup(screen.setupId)}
                                agentKind={screen.kind}
                                {...(screen.instance ? { agentInstance: screen.instance } : {})}
                                agentId={screen.agentId}
                                agentName={screen.agentName}
                                agentKey={screen.secret}
                            />
                        </Body>
                        <Footer>
                            <Button size="sm" onClick={back}>Done</Button>
                        </Footer>
                    </>
                )}

                {screen.name === 'agent' && (() => {
                    const listing = agents?.find((a) => a.agent.id === screen.agentId)
                    if (!listing) return null
                    const { agent } = listing
                    const owner = agent.ownerId === org.memberId ? 'Yours' : agent.ownerId ? `Owned by ${names.get(agent.ownerId) ?? 'another member'}` : 'Managed by admins'
                    return (
                        <>
                            <Header
                                title={agent.displayName}
                                description={`${agentLabel(agent.agentKind, agent.agentConnection)}${accessLabel(agent) ? ` · ${accessLabel(agent)}` : ''} · ${owner}`}
                                icon={<AgentLogo logo={kindInfo(agent.agentKind ?? 'custom').logo ?? setupFor(agent).logo} className="size-5" />}
                                onBack={back}
                            />
                            <Body>
                                <AgentPage org={org} listing={listing} isAdmin={isAdmin} onChanged={load} />
                            </Body>
                            <Footer>
                                <Button size="sm" onClick={back}>Done</Button>
                            </Footer>
                        </>
                    )
                })()}
            </DialogContent>
        </Dialog>
    )
}
