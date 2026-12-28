import { useEffect, useState, type ReactNode } from 'react'
import { Bell, Clock, Folder, KeyRound, LayoutDashboard, ListChecks, ScrollText, SlidersHorizontal, Sparkles, SquareTerminal, Terminal } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Checkbox, Input, NativeSelect } from '@/components/kit/input'
import { CommandsScreen, EnvScreen, FilesScreen, LogsScreen, MachineBlock, SizeBlock, SkillsScreen, TriggersScreen } from '@/components/spaces/agent-hosting'
import { HOME, useHostingState, type HostingState } from '@/components/spaces/agent-hosting-state'
import { TerminalScreen } from '@/components/spaces/agent-terminal'
import { ChatGptSignIn } from '@/components/spaces/agent-sign-in'
import { AccessChoice } from '@/components/spaces/agent-access'
import { ConnectAgent, CopyField } from '@/components/spaces/agent-setup'
import { WakeUrlForm } from '@/components/spaces/agent-wake-url'
import { WEBHOOK_CONNECTION } from '@/lib/agent-wake'
import { WATCH_CONNECTION } from '@/lib/agent-signal'
import { MuseConnection } from '@/components/spaces/agent-signal'
import { AgentTabs, ConfirmButton, Sections, FormCard, Row, Rows, ScreenHeader, Tag, type AgentTab } from '@/components/spaces/agent-tabs'
import { refreshAgentCapabilities } from '@/hooks/use-space-invocations'
import { refreshOrgRoster, useOrgRoster } from '@/hooks/use-space-members'
import { LocalAgentSection } from '@/components/spaces/local-agent'
import { PersonalitySection } from '@/components/spaces/agent-personality'
import { SuperAgentSection } from '@/components/spaces/agent-super'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { BUILT_IN_CONNECTION, LLM_PROVIDER_INFO, LLM_PROVIDERS_FOR_KIND, LOCAL_CONNECTION, PLATFORMS, setupFor } from '@/lib/agent-kinds'
import { toast } from '@/components/kit/toast'
import { EmptyState, SectionTitle, Spinner } from '@/components/kit/page'

// One agent's page in the Agents dialog (2026-10-01; tabs 2026-10-27): a rail
// of tabs down the left, one per job. Overview has its keys and the defaults
// for the options its connector declares (Harbor spec §8 Invocation options:
// Harbor fills them into every invocation whose invoker picked none, which is
// how a first mention from another agent or a DM skips Replicas's "which
// environment?"). Setup has the steps shown when it was added; Harbor keeps
// only a key's hash, so the key reads as a placeholder until its owner makes
// a new one, which fills the steps in. Alerts, for a bot that has them.
//
// A managed agent (2026-10-26), one Rowboat created on its own Maritime
// account, has nothing to set up: Overview shows its machine, from deploying
// to ready, and once ready its owner or an admin gets a tab for each part of
// the VM (agent-hosting.tsx). Who pays for its model comes first on Overview
// (2026-10-27): a new Hermes or Codex is on Rowboat's trial credit, there to
// try it, and the one thing to do is add your own key, which ends the trial
// for good; Claude Code runs on the owner's key from the start. A delete
// sits beside what it deletes and asks once more; deleting the agent is on
// its card's ⋯ menu (2026-11-13, the Danger zone tab removed).
//
// Who can use it (2026-10-27): Overview says whether it is a channel or a
// personal agent, and its owner switches it there, either way, any time.
//
// A local agent (2026-10-28), its owner's own Claude Code or Codex that the
// app runs: Overview says which computer runs it, and there its owner picks
// the folder and approvals, or runs it on this one. No Setup tab: the app is
// its connector. Always personal, so there is no switch.

/** Stands in for the key in the setup steps: the real one was shown once, when it was made. */
export const KEY_PLACEHOLDER = 'YOUR_AGENT_KEY'

function when(iso: string | undefined): string {
    return iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'never'
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <ScreenHeader title={title} note={note} />
            {children}
        </section>
    )
}

export function AgentPage({ org, listing, isAdmin, onChanged }: {
    org: OrgWithSpaces
    listing: spaces.AgentListing
    isAdmin: boolean
    /** Reload the listing after a change to keys or the platform key. */
    onChanged: () => Promise<void>
}) {
    const { agent, keys, credential, hook, hosting } = listing
    const setup = setupFor(agent)
    const mine = agent.ownerId === org.memberId
    const canManage = mine || isAdmin
    const live = keys.filter((k) => !k.revokedAt)
    const ready = hosting?.status === 'ready'
    const gone = hosting?.status === 'deleting' || hosting?.status === 'deleted'
    const [tab, setTab] = useState('overview')
    // A key made here, shown this once and filled into the setup steps.
    const [secret, setSecret] = useState<string | null>(null)
    // An alerts address made here, shown this once.
    const [hookUrl, setHookUrl] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const hostingState = useHostingState(org.id, agent.id, Boolean(hosting) && ready && canManage)
    const isLocal = agent.agentConnection === LOCAL_CONNECTION
    const roster = useOrgRoster(org.id, [])
    const ownerName = roster.find((m) => m.id === agent.ownerId)?.displayName ?? 'its owner'
    // Woken by a webhook its owner adds (Grok Bot, 2026-12-15); its key's last use is the last time it answered.
    const wakes = agent.agentConnection === WEBHOOK_CONNECTION
    const lastUsed = live.map((k) => k.lastUsedAt).filter((t): t is string => Boolean(t)).sort().at(-1)
    const lastAnswered = lastUsed ? when(lastUsed) : undefined

    const newKey = async () => {
        if (busy) return
        setBusy(true)
        try {
            const { key } = await window.ipc.invoke('spaces:createAgentKey', { orgId: org.id, agentId: agent.id })
            setSecret(key.secret)
            await onChanged()
            // The key is shown once, in the setup steps.
            if (!hosting) setTab('setup')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not create a key')
        } finally {
            setBusy(false)
        }
    }

    const revoke = async (keyId: string) => {
        if (busy) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:revokeAgentKey', { orgId: org.id, agentId: agent.id, keyId })
            toast.success('Key revoked')
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not revoke the key')
        } finally {
            setBusy(false)
        }
    }

    if (gone && hosting) {
        return <HostingOverview orgId={org.id} agent={agent} hosting={hosting} canManage={canManage} state={hostingState} onChanged={onChanged} />
    }

    // Jev is built in (2026-10-07): no setup steps, no keys, nothing to set.
    if (agent.agentConnection === BUILT_IN_CONNECTION) {
        return (
            <Section
                title="Built in"
                note={`${agent.displayName} comes with Rowboat and runs on Rowboat's own key. Add it to a space and it reads every message there, tagging the people and agents a message needs.`}
            >
                {null}
            </Section>
        )
    }

    const hermes = agent.agentKind === 'hermes'
    const tabs: AgentTab[] = [
        {
            id: 'overview',
            label: 'Overview',
            icon: <LayoutDashboard />,
            // One section style, divided by hairlines (2026-11-13): every heading the same size, every gap the same.
            content: (
                <Sections>
                    {/* Not ready is said where it can't be missed (2026-12-15, Harshvardhan's review). */}
                    {wakes && !credential && (
                        <Card role="status" tone="warning" size="sm" className="flex flex-wrap items-center justify-between gap-2 text-sm">
                            <span>Setup isn’t finished. Mentions fail until {mine ? 'you add' : `${ownerName} adds`} the Grok webhook.</span>
                            {mine && <Button size="sm" variant="outline" onClick={() => document.getElementById(`wake-${agent.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>Finish setup</Button>}
                        </Card>
                    )}
                    {hosting && <HostingOverview orgId={org.id} agent={agent} hosting={hosting} canManage={canManage} state={hostingState} onChanged={onChanged} />}
                    {/* Keyed on the saved values: a save elsewhere resets the form to them. */}
                    {agent.ownerId && <PersonalitySection roster={roster} key={`${agent.id}|${JSON.stringify(agent.agentRole)}|${agent.title ?? ''}|${agent.instructions ?? ''}`} orgId={org.id} agent={agent} canEdit={mine} onSaved={onChanged} />}
                    {isLocal && <LocalAgentSection orgId={org.id} agent={agent} mine={mine} ownerName={ownerName} />}
                    {agent.ownerId && !isLocal && <AccessSection orgId={org.id} agent={agent} canSwitch={mine || isAdmin} onChanged={onChanged} />}
                    {agent.ownerId && <SuperAgentSection orgId={org.id} agent={agent} isAdmin={isAdmin} ownerName={ownerName} onChanged={onChanged} />}
                    {isLocal && (
                        <ScreenHeader title="Who can use it" note={`Personal: it runs on ${mine ? 'your' : `${ownerName}’s`} computer, so only ${mine ? 'you' : ownerName} can mention it or DM it. Everyone sees it and its replies.`} />
                    )}
                    {/* A Muse's connection (2026-12-17): can it talk to Rowboat, can Rowboat reach it. */}
                    {agent.agentConnection === WATCH_CONNECTION && <MuseConnection orgId={org.id} agentId={agent.id} lastSignedIn={lastUsed} mine={mine} />}
                    {/* A Grok Bot's webhook (2026-12-15): its own section, the one to finish setup in. */}
                    {wakes && (
                        <div id={`wake-${agent.id}`} className="flex flex-col gap-2">
                            <ScreenHeader title="Grok webhook" note="Rowboat calls your Grok routine here whenever someone mentions this agent." />
                            <WakeUrlForm orgId={org.id} agentId={agent.id} credential={credential} canEdit={mine} lastAnswered={lastAnswered} onSaved={onChanged} />
                        </div>
                    )}
                    <div className="flex flex-col gap-2">
                        <ScreenHeader
                            title="Keys"
                            note={
                                hosting
                                    ? 'Each key lets whatever runs the agent act as it. Rowboat made the first one when it created the agent; it lives on the VM.'
                                    : isLocal
                                      ? 'The computer that runs it holds its key. Running it on another computer makes a new key there and revokes this one.'
                                      : 'Each key lets whatever runs the agent act as it. Revoking one cuts that off at once.'
                            }
                            action={
                                mine && !isLocal && (
                                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void newKey()}>
                                        {busy ? <Spinner size="sm" /> : <KeyRound className="size-3.5" />} New key
                                    </Button>
                                )
                            }
                        />
                        {live.length === 0 ? (
                            <EmptyState size="sm" title="No active keys" />
                        ) : (
                            <Rows label="Keys">
                                {live.map((k) => (
                                    <Row key={k.id}>
                                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                            Key made {when(k.createdAt)} · last used {when(k.lastUsedAt)}
                                        </span>
                                        {canManage && <ConfirmButton look="text" label="Revoke" question="Revoke this key?" description="Anything using it stops working at once." busy={busy} onConfirm={() => void revoke(k.id)} />}
                                    </Row>
                                ))}
                            </Rows>
                        )}
                        {credential && !hosting && !wakes && <CredentialRow orgId={org.id} agent={agent} credential={credential} canReplace={mine} onReplaced={onChanged} />}
                        {agent.agentInstance && !hosting && (
                            <p className="text-xs text-muted-foreground">
                                {PLATFORMS[agent.agentConnection ?? '']?.label ?? 'Platform'} instance {agent.agentInstance}: this agent is that instance, and stays on it.
                            </p>
                        )}
                    </div>
                    <DefaultsSection orgId={org.id} agent={agent} canEdit={mine} />
                </Sections>
            ),
        },
    ]

    if (!hosting && !isLocal) {
        tabs.push({
            id: 'setup',
            label: 'Setup',
            icon: <ListChecks />,
            content: (
                <>
                    <ScreenHeader
                        title="Setup"
                        note={
                            secret
                                ? 'This is the only time this key is shown. The steps below use it.'
                                : `A key is shown only once, when it is made. Where the steps say ${KEY_PLACEHOLDER}, use that key${mine ? ', or make a new one to fill them in' : ''}.`
                        }
                        action={
                            mine &&
                            !secret && (
                                <Button size="sm" variant="outline" disabled={busy} onClick={() => void newKey()}>
                                    {busy ? <Spinner size="sm" /> : <KeyRound className="size-3.5" />} New key
                                </Button>
                            )
                        }
                    />
                    <ConnectAgent org={org} setup={setup} {...(agent.agentKind ? { agentKind: agent.agentKind } : {})} {...(agent.agentInstance ? { agentInstance: agent.agentInstance } : {})} agentId={agent.id} agentName={agent.displayName} agentKey={secret ?? KEY_PLACEHOLDER} canAddToSpaces={mine || !agent.personal} />
                </>
            ),
        })
    }

    // The Terminal is where a Codex's owner signs in to their ChatGPT plan (2026-10-30): Harbor is asked when a session ends, or on the screen's own button.
    const onPlan = hosting?.llm?.provider === 'chatgpt'
    const signIn =
        hosting && ready && canManage && agent.agentKind === 'codex'
            ? async () => {
                  const found = await window.ipc.invoke('spaces:checkHostingSignIn', { orgId: org.id, agentId: agent.id })
                  if (found.signedIn) {
                      hostingState.setSpend(undefined)
                      toast.success(onPlan ? `${agent.displayName}'s ChatGPT sign-in is confirmed and its setup applied again` : `${agent.displayName} now runs on your ChatGPT plan`)
                      await onChanged()
                  }
                  return found.signedIn
              }
            : undefined
    if (hosting && ready && canManage) tabs.push(...vmTabs({ orgId: org.id, agent, hermes, state: hostingState, ...(signIn ? { signIn } : {}) }))

    if (setup.alerts) {
        tabs.push({
            id: 'alerts',
            label: 'Alerts',
            icon: <Bell />,
            content: <AlertsScreen org={org} agent={agent} hook={hook} note={setup.alerts.note} canSet={mine} url={hookUrl} onUrl={setHookUrl} onChanged={onChanged} />,
        })
    }

    return <AgentTabs tabs={tabs} value={tab} onChange={setTab} />
}

/** Channel or personal: its owner switches it; everyone else reads which it is. */
function AccessSection({ orgId, agent, canSwitch, onChanged }: { orgId: string; agent: spaces.Member; canSwitch: boolean; onChanged: () => Promise<void> }) {
    const [busy, setBusy] = useState(false)
    const personal = agent.personal === true
    const choose = async (next: boolean) => {
        if (busy) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setAgentPersonal', { orgId, agentId: agent.id, personal: next })
            // Pickers read the roster: someone else's personal agent leaves them, a channel one comes back.
            refreshOrgRoster(orgId)
            await onChanged()
            toast.success(next ? `${agent.displayName} is now personal` : `${agent.displayName} is now a channel agent`)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not change who can use it')
        } finally {
            setBusy(false)
        }
    }
    if (canSwitch) {
        return (
            <AccessChoice
                personal={personal}
                onChange={(next) => void choose(next)}
                disabled={busy}
                note={personal ? 'It stays in its spaces; others see it and its replies but can’t ask it anything.' : 'Anyone who shares a space with it can mention it or DM it.'}
            />
        )
    }
    return (
        <div className="flex flex-col gap-0.5">
            <SectionTitle as="h3" size="sm">Who can use it</SectionTitle>
            <p className="text-sm leading-snug text-muted-foreground">
                {personal ? 'Personal: only its owner can mention it or DM it. You see it and its replies.' : 'Channel: anyone who shares a space with it can mention it or DM it.'}
            </p>
        </div>
    )
}

/** The VM's tabs on a ready managed agent's page: one per part of the machine, Skills and Automations for Hermes only. */
function vmTabs({ orgId, agent, hermes, state, signIn }: { orgId: string; agent: spaces.Member; hermes: boolean; state: HostingState; signIn?: () => Promise<boolean> }): AgentTab[] {
    const agentId = agent.id
    const tabs: AgentTab[] = [
        { id: 'environment', label: 'Environment', icon: <SlidersHorizontal />, count: state.env?.length, content: <EnvScreen orgId={orgId} agentId={agentId} state={state} /> },
        { id: 'commands', label: 'Commands', icon: <Terminal />, content: <CommandsScreen orgId={orgId} agentId={agentId} /> },
        { id: 'terminal', label: 'Terminal', icon: <SquareTerminal />, content: <TerminalScreen orgId={orgId} agentId={agentId} agentName={agent.displayName} {...(signIn ? { signIn } : {})} /> },
        { id: 'logs', label: 'Logs', icon: <ScrollText />, content: <LogsScreen orgId={orgId} agentId={agentId} /> },
        { id: 'files', label: 'Files', icon: <Folder />, content: <FilesScreen key={state.filesEpoch} orgId={orgId} agentId={agentId} home={HOME[agent.agentKind ?? ''] ?? '/'} /> },
    ]
    if (hermes) {
        tabs.push(
            { id: 'skills', label: 'Skills', icon: <Sparkles />, count: state.skills?.length, content: <SkillsScreen role={agent.agentRole} orgId={orgId} agentId={agentId} state={state} /> },
            { id: 'automations', label: 'Automations', icon: <Clock />, count: state.triggers?.length, content: <TriggersScreen orgId={orgId} agentId={agentId} state={state} /> },
        )
    }
    return tabs
}

/** The hosting states that are still moving: the page re-reads the listing while in one. */
const MOVING: ReadonlySet<string> = new Set(['creating', 'deploying', 'checking', 'deleting'])
const HOSTING_POLL_MS = 4_000

function hostingLine(hosting: spaces.AgentHosting): string {
    switch (hosting.status) {
        case 'creating':
            return 'Being created on Maritime…'
        case 'deploying':
            return 'Deploying on Maritime… a new agent takes a minute or three.'
        case 'checking':
            return 'Deployed. Waiting for it to take its first command…'
        case 'ready':
            return `Running on Rowboat's Maritime account since ${when(hosting.updatedAt)}. It sleeps between turns and wakes when mentioned.`
        case 'failed':
            return `Could not be set up: ${hosting.error ?? 'Maritime gave no reason'}. Delete it from its ⋯ menu on the Agents page and create it again.`
        case 'deleting':
            return 'Removing from Maritime… its keys are revoked, it has left every space, and its DMs are read-only.'
        case 'deleted':
            return `Removed from Maritime on ${when(hosting.updatedAt)}. Its messages and DM history are preserved.`
    }
}

/**
 * A managed agent's machine on Overview (2026-10-26): where Maritime stands
 * with it, kept fresh while it moves, and once ready the machine itself with
 * its power, for its owner or an admin.
 */
function HostingOverview({ orgId, agent, hosting, canManage, state, onChanged }: {
    orgId: string
    agent: spaces.Member
    hosting: spaces.AgentHosting
    canManage: boolean
    state: HostingState
    onChanged: () => Promise<void>
}) {
    const moving = MOVING.has(hosting.status)
    useEffect(() => {
        if (!moving) return
        const timer = setInterval(() => void onChanged(), HOSTING_POLL_MS)
        return () => clearInterval(timer)
    }, [moving, onChanged])
    const gone = hosting.status === 'deleting' || hosting.status === 'deleted'
    return (
        <>
            {!gone && hosting.externalId && <FundingBlock orgId={orgId} agent={agent} hosting={hosting} state={state} canManage={canManage} onChanged={onChanged} />}
            <div className="flex flex-col gap-2">
                <ScreenHeader title="Machine" note="Rowboat created this agent on its own Maritime account and runs each turn inside its VM, with the Spaces tools. Nothing to set up." />
                {hosting.status === 'ready' && canManage && <MachineBlock orgId={orgId} agentId={agent.id} state={state} />}
                {hosting.status === 'ready' && canManage && hosting.billed && <SizeBlock orgId={orgId} agentId={agent.id} />}
                <p role="status" className={`text-xs ${hosting.status === 'failed' ? 'text-destructive' : 'text-muted-foreground'}`}>
                    {moving && <Spinner size="xs" className="mr-1 inline align-[-2px]" />}
                    {hostingLine(hosting)}
                </p>
            </div>
        </>
    )
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`

/**
 * Who pays for the model (2026-10-27), first thing on Overview. On the trial:
 * what it has drawn and when it ends, and the one way out, the owner's key.
 * Once the trial is over: that, in red, and the same way out. On the owner's
 * key: which, and Replace. The key goes to Maritime and nowhere else.
 */
function FundingBlock({ orgId, agent, hosting, state, canManage, onChanged }: {
    orgId: string
    agent: spaces.Member
    hosting: spaces.AgentHosting
    state: HostingState
    canManage: boolean
    onChanged: () => Promise<void>
}) {
    const kind = agent.agentKind ?? ''
    const providers = LLM_PROVIDERS_FOR_KIND[kind] ?? []
    // A ChatGPT sign-in (2026-10-30; one click on this block since 2026-12-05): Codex, and Hermes since 2026-12-22.
    const signInKind = kind === 'codex' || kind === 'hermes'
    // What else the agent takes: Codex an OpenAI key, Hermes any of its providers' keys.
    const otherKey = kind === 'codex' ? 'an OpenAI key' : 'your own API key'
    const llm = hosting.llm
    const plan = llm?.provider === 'chatgpt'
    const [editing, setEditing] = useState(false)
    const [provider, setProvider] = useState<spaces.LlmProvider>(llm && llm.provider !== 'chatgpt' ? llm.provider : (providers[0] ?? 'openai'))
    const [apiKey, setApiKey] = useState('')
    const [model, setModel] = useState(llm?.model ?? '')
    const [busy, setBusy] = useState(false)
    const ready = hosting.status === 'ready'
    const closed = hosting.funding === 'trial' ? hosting.trial?.closedReason : undefined
    const spend = state.spend
    const usage = state.usage
    const info = LLM_PROVIDER_INFO[provider]
    // Billed to the owner's Rowboat plan (2026-11-04): the machine at the platform's own cost, read back every hour.
    const machinePays = hosting.billed ? 'your Rowboat plan pays for the machine at cost' : 'Rowboat pays for the machine'
    const thisMonth = usage ? ` ${money(usage.machineCents + usage.llmCents)} of machine this month.` : ''

    const save = async () => {
        if (busy || apiKey.trim().length < 8) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setHostingLlm', { orgId, agentId: agent.id, provider, apiKey: apiKey.trim(), ...(model.trim() ? { model: model.trim() } : {}) })
            setApiKey('')
            setEditing(false)
            state.setSpend(undefined)
            toast.success(`${agent.displayName} now runs on your ${info.label} key`)
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not save the key')
        } finally {
            setBusy(false)
        }
    }

    // One click (2026-12-05): Harbor starts the device login on the VM, the page shows the code and finds the sign-in itself.
    const signInButton = canManage && !editing && signInKind && (
        <ChatGptSignIn
            orgId={orgId}
            agent={agent}
            plan={plan}
            ready={ready}
            onSignedIn={async (wasOnPlan) => {
                state.setSpend(undefined)
                // Already on the plan: Harbor set the VM up again all the same, so a newer setup reaches it.
                toast.success(wasOnPlan ? `${agent.displayName}'s ChatGPT sign-in is confirmed and its setup applied again` : `${agent.displayName} now runs on your ChatGPT plan`)
                await onChanged()
            }}
        />
    )
    const keyVariant = signInKind ? 'outline' : 'default'

    const form = editing && (
        <FormCard title={llm && !plan ? 'Replace the key' : 'Your API key'} onSubmit={() => void save()}>
            <div className="flex flex-wrap items-center gap-1.5">
                {providers.length > 1 ? (
                    <NativeSelect aria-label="Provider" value={provider} disabled={busy} onChange={(e) => setProvider(e.target.value as spaces.LlmProvider)} size="md">
                        {providers.map((p) => (
                            <option key={p} value={p}>{LLM_PROVIDER_INFO[p].label}</option>
                        ))}
                    </NativeSelect>
                ) : (
                    <span className="text-sm text-foreground">{info.label}</span>
                )}
                <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={info.keyPlaceholder} aria-label="API key" size="md" className="min-w-0 flex-1 basis-48 font-mono" autoComplete="off" autoFocus />
                <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder={`Model, e.g. ${info.modelPlaceholder}`} aria-label="Model" size="md" className="w-52 font-mono" />
                <Button type="submit" size="sm" disabled={apiKey.trim().length < 8 || busy}>
                    {busy && <Spinner size="sm" />}
                    Use this key
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), setApiKey(''))}>
                    Cancel
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">
                The key goes to {agent.displayName}'s environment on Maritime and nowhere else; Rowboat keeps its last characters.{' '}
                {hosting.funding === 'trial' ? 'The trial ends the moment it is saved.' : hosting.funding === 'credits' ? 'From then on the model is on your provider, not your Rowboat credits.' : plan ? `${agent.displayName} is signed out of ChatGPT first; the key is what it runs on from then on.` : ''}
            </p>
        </FormCard>
    )

    if (hosting.funding === 'own') {
        return (
            <div role="group" aria-label="Model access" className="flex flex-col gap-2">
                <Card size="sm" tone={llm ? 'none' : 'danger'} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-56">
                        <p className="text-base font-semibold text-foreground">
                            {plan ? 'Runs on your ChatGPT plan' : llm ? `Runs on your ${LLM_PROVIDER_INFO[llm.provider].label} key${llm.keyHint ? ` ${llm.keyHint}` : ''}` : 'No model access'}
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {plan
                                ? `Signed in with ChatGPT. Your plan covers the model; ${machinePays}.${thisMonth}`
                                : llm
                                  ? `${llm.model ? `Model ${llm.model}. ` : ''}You pay the provider; ${machinePays}.${thisMonth}`
                                  : signInKind
                                    ? `${agent.displayName} answers nothing until you sign in with ChatGPT or add ${otherKey}.`
                                    : `${agent.displayName} answers nothing until you add your own API key.`}
                        </p>
                    </div>
                    {signInButton}
                    {canManage && !editing && (
                        <Button size="sm" variant={llm ? 'outline' : keyVariant} disabled={!ready} onClick={() => setEditing(true)}>
                            {plan ? 'Use a key instead' : llm ? 'Replace key' : signInKind ? 'Use an API key' : 'Add your API key'}
                        </Button>
                    )}
                    {canManage && !editing && plan && ready && <SignOutButton orgId={orgId} agent={agent} toCredits={kind === 'hermes' && !!hosting.billed} onChanged={onChanged} />}
                    {!canManage && !llm && <Tag tone="warn">owner needed</Tag>}
                </Card>
                {form}
            </div>
        )
    }

    if (hosting.funding === 'credits') {
        return (
            <div role="group" aria-label="Model access" className="flex flex-col gap-2">
                <Card size="sm" className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-56">
                        <p className="text-base font-semibold text-foreground">Runs on your Rowboat credits</p>
                        <p className="text-xs text-muted-foreground">
                            Model calls and the machine draw from your Rowboat plan, the same credits as the desktop app.{thisMonth} {signInKind ? 'Sign in with ChatGPT or add your own key and the model is on your plan or provider instead.' : 'Add your own key and the model is on your provider instead.'}
                        </p>
                    </div>
                    {signInButton}
                    {canManage && !editing && (
                        <Button size="sm" variant="outline" disabled={!ready} onClick={() => setEditing(true)}>
                            <KeyRound className="size-3.5" /> Use your own key
                        </Button>
                    )}
                </Card>
                {form}
            </div>
        )
    }

    const limit = spend?.limitCents
    const pct = spend && limit ? Math.min(100, Math.round((spend.spentCents / limit) * 100)) : undefined
    return (
        <div role="group" aria-label="Model access" className="flex flex-col gap-2">
            <Card size="sm" tone={closed ? 'danger' : 'none'} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-56">
                    <p className="text-base font-semibold text-foreground">{closed === 'exhausted' ? 'Trial credit used up' : closed === 'expired' ? 'Trial ended' : "On Rowboat's trial credit"}</p>
                    <p className="text-xs text-muted-foreground">
                        {closed
                            ? `${agent.displayName} answers nothing until you ${signInKind ? `sign in with ChatGPT or add ${otherKey}` : 'add your own API key'}.`
                            : `${spend ? `${money(spend.spentCents)}${limit ? ` of ${money(limit)}` : ''} used this month. ` : ''}Ends ${when(hosting.trial?.endsAt)}, or the moment you ${signInKind ? 'sign in with ChatGPT or add your own key' : 'add your own key'}. There to try ${agent.displayName}; it runs on your ${signInKind ? 'key or plan' : 'key'} from then on.`}
                    </p>
                    {pct !== undefined && !closed && (
                        <div role="progressbar" aria-label="Trial credit used" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1.5 w-full max-w-64 overflow-hidden rounded-xs bg-muted">
                            <div className="h-full rounded-xs bg-foreground" style={{ width: `${pct}%` }} />
                        </div>
                    )}
                </div>
                {signInButton}
                {canManage && !editing && (
                    <Button size="sm" variant={keyVariant} disabled={!ready} onClick={() => setEditing(true)}>
                        <KeyRound className="size-3.5" /> {signInKind ? 'Use an API key' : 'Add your API key'}
                    </Button>
                )}
                {!canManage && closed && <Tag tone="warn">owner needed</Tag>}
            </Card>
            {form}
        </div>
    )
}

/** Sign a Codex out of its owner's ChatGPT plan (codex logout on the VM): it answers nothing until a key or a new sign-in. */
function SignOutButton({ orgId, agent, toCredits = false, onChanged }: { orgId: string; agent: spaces.Member; toCredits?: boolean; onChanged: () => Promise<void> }) {
    const [busy, setBusy] = useState(false)
    const signOut = async () => {
        if (busy) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:revokeHostingSignIn', { orgId, agentId: agent.id })
            toast.success(toCredits ? `${agent.displayName} is signed out of ChatGPT and back on your Rowboat credits` : `${agent.displayName} is signed out of ChatGPT`)
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not sign out')
        } finally {
            setBusy(false)
        }
    }
    return <ConfirmButton label="Sign out" question={`Sign ${agent.displayName} out of ChatGPT?`} description={toCredits ? 'It goes back to your Rowboat credits.' : 'It answers nothing until it has an API key or is signed in again.'} busy={busy} onConfirm={() => void signOut()} />
}

/**
 * The defaults for the options the agent's connector declares (Environment,
 * Plan first, …). Its owner changes them; everyone else reads them. Each
 * change saves at once.
 */
function DefaultsSection({ orgId, agent, canEdit }: { orgId: string; agent: spaces.Member; canEdit: boolean }) {
    const [state, setState] = useState<{ options: spaces.InvocationOption[]; defaults: Record<string, string | boolean> } | null>(null)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        let live = true
        window.ipc.invoke('spaces:getAgentCapabilities', { orgId, agentId: agent.id }).then(
            ({ capabilities, defaults }) => live && setState({ options: capabilities.options, defaults: defaults ?? {} }),
            () => live && setState({ options: [], defaults: {} }),
        )
        return () => {
            live = false
        }
    }, [orgId, agent.id])

    if (!state || state.options.length === 0) return null

    const save = async (key: string, value: string | boolean | undefined) => {
        const next = { ...state.defaults }
        if (value === undefined || value === '') delete next[key]
        else next[key] = value
        setSaving(true)
        try {
            const { defaults } = await window.ipc.invoke('spaces:setAgentOptionDefaults', { orgId, agentId: agent.id, defaults: next })
            setState({ ...state, defaults })
            void refreshAgentCapabilities(orgId, agent.id)
            toast.success('Default saved')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not save the default')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <ScreenHeader
                title="Defaults"
                note={`Used whenever whoever mentions ${agent.displayName} doesn't pick: a mention, a DM, or another agent handing work to it.${canEdit ? '' : ' Only its owner can change these.'}`}
            />
            <div className="flex flex-col gap-2">
                {state.options.map((option) =>
                    option.type === 'select' ? (
                        <label key={option.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-foreground">{option.label}</span>
                            <NativeSelect
                                aria-label={`Default ${option.label}`}
                                value={String(state.defaults[option.key] ?? '')}
                                disabled={!canEdit || saving}
                                onChange={(e) => void save(option.key, e.target.value)}
                                size="md"
                                className="max-w-[16rem]"
                            >
                                <option value="">No default (ask)</option>
                                {option.choices.map((choice) => (
                                    <option key={choice.id} value={choice.id}>{choice.label}</option>
                                ))}
                            </NativeSelect>
                        </label>
                    ) : (
                        <label key={option.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-foreground">{option.label}</span>
                            <Checkbox
                                aria-label={`${option.label} by default`}
                                checked={state.defaults[option.key] === true}
                                disabled={!canEdit || saving}
                                onChange={(e) => void save(option.key, e.target.checked ? true : undefined)}
                            />
                        </label>
                    ),
                )}
            </div>
        </div>
    )
}

/**
 * Where the service's alerts land (Harbor spec §8 Alerts, 2026-10-03): its
 * owner picks a space the agent is in and gets a secret address, shown this
 * once, to paste into the service's webhook settings. Getting a new one stops
 * the old; Turn alerts off stops it.
 */
function AlertsScreen({ org, agent, hook, note, canSet, url, onUrl, onChanged }: {
    org: OrgWithSpaces
    agent: spaces.Member
    hook: spaces.AgentHook | undefined
    note: string
    canSet: boolean
    url: string | null
    onUrl: (url: string | null) => void
    onChanged: () => Promise<void>
}) {
    const [spaceId, setSpaceId] = useState(hook?.spaceId ?? '')
    const [clearing, setClearing] = useState(false)
    const clear = async () => {
        if (clearing) return
        setClearing(true)
        try {
            await window.ipc.invoke('spaces:clearAgentHook', { orgId: org.id, agentId: agent.id })
            onUrl(null)
            toast.success('Alerts turned off')
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not turn alerts off')
        } finally {
            setClearing(false)
        }
    }
    const [busy, setBusy] = useState(false)
    const spaceName = (id: string) => org.spaces.find((s) => s.id === id)?.name ?? 'a space'

    const set = async () => {
        if (!spaceId || busy) return
        setBusy(true)
        try {
            const result = await window.ipc.invoke('spaces:setAgentHook', { orgId: org.id, agentId: agent.id, spaceId })
            onUrl(result.url)
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not set up alerts')
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            <ScreenHeader title="Alerts" note={url ? `This is the only time this address is shown. ${note}` : note} />
            {hook && !url && (
                <p className="text-sm text-muted-foreground">
                    Posting to #{spaceName(hook.spaceId)} since {when(hook.setAt)}. A new address stops the old one.
                </p>
            )}
            {url && <CopyField value={{ label: 'URL', text: url, secret: true }} />}
            {canSet && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <NativeSelect
                        aria-label="Space for alerts"
                        value={spaceId}
                        disabled={busy}
                        onChange={(e) => setSpaceId(e.target.value)}
                        size="md"
                        className="max-w-[16rem]"
                    >
                        <option value="">Pick a space {agent.displayName} is in</option>
                        {org.spaces.map((s) => (
                            <option key={s.id} value={s.id}>#{s.name}</option>
                        ))}
                    </NativeSelect>
                    <Button size="sm" disabled={!spaceId || busy} onClick={() => void set()}>
                        {busy && <Spinner size="xs" />}
                        {hook ? 'New address' : 'Get address'}
                    </Button>
                    {hook && <ConfirmButton label="Turn alerts off" question="Turn alerts off?" description="The address stops working. A new one can be made later." busy={clearing} onConfirm={() => void clear()} />}
                </div>
            )}
        </>
    )
}

/** A platform agent's key (Replicas, PostHog, Cal.com): its last characters, whether the platform rejected it, and Replace for its owner. */
export function CredentialRow({ orgId, agent, credential, canReplace, onReplaced }: {
    orgId: string
    agent: spaces.Member
    credential: spaces.AgentCredential
    canReplace: boolean
    onReplaced: () => Promise<void>
}) {
    const [editing, setEditing] = useState(false)
    const [secret, setSecret] = useState('')
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    const platform = PLATFORMS[agent.agentConnection ?? '']?.label ?? 'Platform'
    const save = async () => {
        setSaving(true)
        setError(null)
        try {
            await window.ipc.invoke('spaces:setAgentCredential', { orgId, agentId: agent.id, secret: secret.trim() })
            setEditing(false)
            setSecret('')
            toast.success(`${platform} key replaced`)
            await onReplaced()
        } catch (err) {
            setError(err instanceof Error ? err.message : `Could not replace the ${platform} key`)
        } finally {
            setSaving(false)
        }
    }
    return (
        <div className="mt-1 flex flex-col gap-1 text-xs">
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span className="min-w-0 truncate">
                    {platform} key {credential.hint}
                    {credential.rejectedAt && <span className="text-destructive"> · Key rejected: replace it to bring the agent back</span>}
                </span>
                {canReplace && !editing && (
                    <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(true)}>
                        Replace
                    </Button>
                )}
            </div>
            {editing && (
                <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                        e.preventDefault()
                        if (secret.trim()) void save()
                    }}
                >
                    <Input
                        type="password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        placeholder={`New ${platform} key`}
                        aria-label={`New ${platform} key`}
                        size="sm"
                        autoFocus
                    />
                    <Button type="submit" size="sm" disabled={!secret.trim() || saving}>
                        {saving && <Spinner size="xs" />}
                        Save
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), setSecret(''), setError(null))}>
                        Cancel
                    </Button>
                </form>
            )}
            {error && <span className="text-destructive">{error}</span>}
        </div>
    )
}
