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
import { getIntlLocale, t, useI18n } from '@/i18n'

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
    return iso ? new Date(iso).toLocaleDateString(getIntlLocale(), { month: 'short', day: 'numeric', year: 'numeric' }) : t('agentPage.never')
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
    useI18n()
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
    const ownerName = roster.find((m) => m.id === agent.ownerId)?.displayName ?? t('agentPage.itsOwner')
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
            toast.error(err instanceof Error ? err.message : t('agentPage.createKeyFailed'))
        } finally {
            setBusy(false)
        }
    }

    const revoke = async (keyId: string) => {
        if (busy) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:revokeAgentKey', { orgId: org.id, agentId: agent.id, keyId })
            toast.success(t('agentPage.keyRevoked'))
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.revokeKeyFailed'))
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
                title={t('agents.builtIn')}
                note={t('agentPage.builtInNote', { name: agent.displayName })}
            >
                {null}
            </Section>
        )
    }

    const hermes = agent.agentKind === 'hermes'
    const tabs: AgentTab[] = [
        {
            id: 'overview',
            label: t('agentPage.tabOverview'),
            icon: <LayoutDashboard />,
            // One section style, divided by hairlines (2026-11-13): every heading the same size, every gap the same.
            content: (
                <Sections>
                    {/* Not ready is said where it can't be missed (2026-12-15, Harshvardhan's review). */}
                    {wakes && !credential && (
                        <Card role="status" tone="warning" size="sm" className="flex flex-wrap items-center justify-between gap-2 text-sm">
                            <span>{mine ? t('agentPage.setupUnfinishedMine') : t('agentPage.setupUnfinishedOther', { owner: ownerName })}</span>
                            {mine && <Button size="sm" variant="outline" onClick={() => document.getElementById(`wake-${agent.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>{t('agentPage.finishSetup')}</Button>}
                        </Card>
                    )}
                    {hosting && <HostingOverview orgId={org.id} agent={agent} hosting={hosting} canManage={canManage} state={hostingState} onChanged={onChanged} />}
                    {/* Keyed on the saved values: a save elsewhere resets the form to them. */}
                    {agent.ownerId && <PersonalitySection key={`${agent.title ?? ''}|${agent.instructions ?? ''}`} orgId={org.id} agent={agent} canEdit={mine} onSaved={onChanged} />}
                    {isLocal && <LocalAgentSection orgId={org.id} agent={agent} mine={mine} ownerName={ownerName} />}
                    {agent.ownerId && !isLocal && <AccessSection orgId={org.id} agent={agent} canSwitch={mine || isAdmin} onChanged={onChanged} />}
                    {agent.ownerId && <SuperAgentSection orgId={org.id} agent={agent} isAdmin={isAdmin} ownerName={ownerName} onChanged={onChanged} />}
                    {isLocal && (
                        <ScreenHeader title={t('agentAccess.whoCanUse')} note={mine ? t('agentPage.localPersonalMine') : t('agentPage.localPersonalOther', { owner: ownerName })} />
                    )}
                    {/* A Muse's connection (2026-12-17): can it talk to Rowboat, can Rowboat reach it. */}
                    {agent.agentConnection === WATCH_CONNECTION && <MuseConnection orgId={org.id} agentId={agent.id} lastSignedIn={lastUsed} mine={mine} />}
                    {/* A Grok Bot's webhook (2026-12-15): its own section, the one to finish setup in. */}
                    {wakes && (
                        <div id={`wake-${agent.id}`} className="flex flex-col gap-2">
                            <ScreenHeader title={t('agentPage.grokWebhook')} note={t('agentPage.grokWebhookNote')} />
                            <WakeUrlForm orgId={org.id} agentId={agent.id} credential={credential} canEdit={mine} lastAnswered={lastAnswered} onSaved={onChanged} />
                        </div>
                    )}
                    <div className="flex flex-col gap-2">
                        <ScreenHeader
                            title={t('agentPage.keys')}
                            note={
                                hosting
                                    ? t('agentPage.keysNoteHosted')
                                    : isLocal
                                      ? t('agentPage.keysNoteLocal')
                                      : t('agentPage.keysNoteRemote')
                            }
                            action={
                                mine && !isLocal && (
                                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void newKey()}>
                                        {busy ? <Spinner size="sm" /> : <KeyRound className="size-3.5" />} {t('agentPage.newKey')}
                                    </Button>
                                )
                            }
                        />
                        {live.length === 0 ? (
                            <EmptyState size="sm" title={t('agentPage.noActiveKeys')} />
                        ) : (
                            <Rows label={t('agentPage.keys')}>
                                {live.map((k) => (
                                    <Row key={k.id}>
                                        <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                            {t('agentPage.keyRowMeta', { created: when(k.createdAt), lastUsed: when(k.lastUsedAt) })}
                                        </span>
                                        {canManage && <ConfirmButton look="text" label={t('agentPage.revoke')} question={t('agentPage.revokeKeyQuestion')} description={t('agentPage.revokeKeyDesc')} busy={busy} onConfirm={() => void revoke(k.id)} />}
                                    </Row>
                                ))}
                            </Rows>
                        )}
                        {credential && !hosting && !wakes && <CredentialRow orgId={org.id} agent={agent} credential={credential} canReplace={mine} onReplaced={onChanged} />}
                        {agent.agentInstance && !hosting && (
                            <p className="text-xs text-muted-foreground">
                                {t('agentPage.instanceNote', { platform: PLATFORMS[agent.agentConnection ?? '']?.label ?? t('agentPage.platformFallback'), instance: agent.agentInstance ?? '' })}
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
            label: t('agentPage.tabSetup'),
            icon: <ListChecks />,
            content: (
                <>
                    <ScreenHeader
                        title={t('agentPage.tabSetup')}
                        note={
                            secret
                                ? t('agentPage.setupSecretOnce')
                                : mine
                                  ? t('agentPage.setupSecretHintMine', { placeholder: KEY_PLACEHOLDER })
                                  : t('agentPage.setupSecretHintOther', { placeholder: KEY_PLACEHOLDER })
                        }
                        action={
                            mine &&
                            !secret && (
                                <Button size="sm" variant="outline" disabled={busy} onClick={() => void newKey()}>
                                    {busy ? <Spinner size="sm" /> : <KeyRound className="size-3.5" />} {t('agentPage.newKey')}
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
                      toast.success(onPlan ? t('agentPage.chatgptReapplied', { name: agent.displayName }) : t('agentPage.chatgptConnected', { name: agent.displayName }))
                      await onChanged()
                  }
                  return found.signedIn
              }
            : undefined
    if (hosting && ready && canManage) tabs.push(...vmTabs({ orgId: org.id, agent, hermes, state: hostingState, ...(signIn ? { signIn } : {}) }))

    if (setup.alerts) {
        tabs.push({
            id: 'alerts',
            label: t('agentPage.tabAlerts'),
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
            toast.success(next ? t('agentPage.nowPersonal', { name: agent.displayName }) : t('agentPage.nowChannel', { name: agent.displayName }))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.accessChangeFailed'))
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
                note={personal ? t('agentPage.accessPersonalNote') : t('agentAccess.channelExplain')}
            />
        )
    }
    return (
        <div className="flex flex-col gap-0.5">
            <SectionTitle as="h3" size="sm">{t('agentAccess.whoCanUse')}</SectionTitle>
            <p className="text-sm leading-snug text-muted-foreground">
                {personal ? t('agentPage.accessPersonalReadonly') : t('agentPage.accessChannelReadonly')}
            </p>
        </div>
    )
}

/** The VM's tabs on a ready managed agent's page: one per part of the machine, Skills and Automations for Hermes only. */
function vmTabs({ orgId, agent, hermes, state, signIn }: { orgId: string; agent: spaces.Member; hermes: boolean; state: HostingState; signIn?: () => Promise<boolean> }): AgentTab[] {
    const agentId = agent.id
    const tabs: AgentTab[] = [
        { id: 'environment', label: t('agentPage.tabEnvironment'), icon: <SlidersHorizontal />, count: state.env?.length, content: <EnvScreen orgId={orgId} agentId={agentId} state={state} /> },
        { id: 'commands', label: t('agentPage.tabCommands'), icon: <Terminal />, content: <CommandsScreen orgId={orgId} agentId={agentId} /> },
        { id: 'terminal', label: t('agentPage.tabTerminal'), icon: <SquareTerminal />, content: <TerminalScreen orgId={orgId} agentId={agentId} agentName={agent.displayName} {...(signIn ? { signIn } : {})} /> },
        { id: 'logs', label: t('agentPage.tabLogs'), icon: <ScrollText />, content: <LogsScreen orgId={orgId} agentId={agentId} /> },
        { id: 'files', label: t('spaceHeader.tabFiles'), icon: <Folder />, content: <FilesScreen key={state.filesEpoch} orgId={orgId} agentId={agentId} home={HOME[agent.agentKind ?? ''] ?? '/'} /> },
    ]
    if (hermes) {
        tabs.push(
            { id: 'skills', label: t('agentPage.tabSkills'), icon: <Sparkles />, count: state.skills?.length, content: <SkillsScreen orgId={orgId} agentId={agentId} state={state} /> },
            { id: 'automations', label: t('agentPage.tabAutomations'), icon: <Clock />, count: state.triggers?.length, content: <TriggersScreen orgId={orgId} agentId={agentId} state={state} /> },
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
            return t('agentPage.hostingCreating')
        case 'deploying':
            return t('agentPage.hostingDeploying')
        case 'checking':
            return t('agentPage.hostingChecking')
        case 'ready':
            return t('agentPage.hostingReady', { when: when(hosting.updatedAt) })
        case 'failed':
            return t('agentPage.hostingFailed', { reason: hosting.error ?? t('agentPage.hostingNoReason') })
        case 'deleting':
            return t('agentPage.hostingDeleting')
        case 'deleted':
            return t('agentPage.hostingDeleted', { when: when(hosting.updatedAt) })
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
                <ScreenHeader title={t('agentPage.machine')} note={t('agentPage.machineNote')} />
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
    const otherKey = kind === 'codex' ? t('agentPage.otherKeyOpenAI') : t('agentPage.otherKeyOwn')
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
    const machinePays = hosting.billed ? t('agentPage.machinePaysBilled') : t('agentPage.machinePaysRowboat')
    const thisMonth = usage ? t('agentPage.thisMonthCost', { amount: money(usage.machineCents + usage.llmCents) }) : ''

    const save = async () => {
        if (busy || apiKey.trim().length < 8) return
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setHostingLlm', { orgId, agentId: agent.id, provider, apiKey: apiKey.trim(), ...(model.trim() ? { model: model.trim() } : {}) })
            setApiKey('')
            setEditing(false)
            state.setSpend(undefined)
            toast.success(t('agentPage.nowRunsOnKey', { name: agent.displayName, provider: info.label }))
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.saveKeyFailed'))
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
                toast.success(wasOnPlan ? t('agentPage.chatgptReapplied', { name: agent.displayName }) : t('agentPage.chatgptConnected', { name: agent.displayName }))
                await onChanged()
            }}
        />
    )
    const keyVariant = signInKind ? 'outline' : 'default'

    const form = editing && (
        <FormCard title={llm && !plan ? t('agentPage.replaceKeyTitle') : t('agentPage.yourApiKey')} onSubmit={() => void save()}>
            <div className="flex flex-wrap items-center gap-1.5">
                {providers.length > 1 ? (
                    <NativeSelect aria-label={t('agentPage.providerAria')} value={provider} disabled={busy} onChange={(e) => setProvider(e.target.value as spaces.LlmProvider)} size="md">
                        {providers.map((p) => (
                            <option key={p} value={p}>{LLM_PROVIDER_INFO[p].label}</option>
                        ))}
                    </NativeSelect>
                ) : (
                    <span className="text-sm text-foreground">{info.label}</span>
                )}
                <Input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={info.keyPlaceholder} aria-label={t('agentPage.apiKeyAria')} size="md" className="min-w-0 flex-1 basis-48 font-mono" autoComplete="off" autoFocus />
                <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder={t('agentPage.modelPlaceholder', { example: info.modelPlaceholder })} aria-label={t('agentPage.modelAria')} size="md" className="w-52 font-mono" />
                <Button type="submit" size="sm" disabled={apiKey.trim().length < 8 || busy}>
                    {busy && <Spinner size="sm" />}
                    {t('agentPage.useThisKey')}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), setApiKey(''))}>
                    {t('common.cancel')}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">
                {t('agentPage.keyStorageNote', { name: agent.displayName })}{' '}
                {hosting.funding === 'trial' ? t('agentPage.trialEndsOnSave') : hosting.funding === 'credits' ? t('agentPage.creditsSwitchNote') : plan ? t('agentPage.chatgptSignOutFirst', { name: agent.displayName }) : ''}
            </p>
        </FormCard>
    )

    if (hosting.funding === 'own') {
        return (
            <div role="group" aria-label={t('agentPage.modelAccessAria')} className="flex flex-col gap-2">
                <Card size="sm" tone={llm ? 'none' : 'danger'} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-56">
                        <p className="text-base font-semibold text-foreground">
                            {plan ? t('agentPage.runsOnChatgpt') : llm ? t('agentPage.runsOnProviderKey', { provider: LLM_PROVIDER_INFO[llm.provider].label, hint: llm.keyHint ? ` ${llm.keyHint}` : '' }) : t('agentPage.noModelAccess')}
                        </p>
                        <p className="text-xs text-muted-foreground">
                            {plan
                                ? t('agentPage.chatgptPlanDesc', { machinePays, thisMonth })
                                : llm
                                  ? t('agentPage.providerKeyDesc', { modelPrefix: llm.model ? t('agentPage.modelPrefix', { model: llm.model }) : '', machinePays, thisMonth })
                                  : signInKind
                                    ? t('agentPage.needsChatgptOrKey', { name: agent.displayName, otherKey })
                                    : t('agentPage.needsOwnKey', { name: agent.displayName })}
                        </p>
                    </div>
                    {signInButton}
                    {canManage && !editing && (
                        <Button size="sm" variant={llm ? 'outline' : keyVariant} disabled={!ready} onClick={() => setEditing(true)}>
                            {plan ? t('agentPage.useKeyInstead') : llm ? t('agentPage.replaceKeyBtn') : signInKind ? t('agentPage.useApiKey') : t('agentPage.addYourApiKey')}
                        </Button>
                    )}
                    {canManage && !editing && plan && ready && <SignOutButton orgId={orgId} agent={agent} toCredits={kind === 'hermes' && !!hosting.billed} onChanged={onChanged} />}
                    {!canManage && !llm && <Tag tone="warn">{t('agentPage.ownerNeeded')}</Tag>}
                </Card>
                {form}
            </div>
        )
    }

    if (hosting.funding === 'credits') {
        return (
            <div role="group" aria-label={t('agentPage.modelAccessAria')} className="flex flex-col gap-2">
                <Card size="sm" className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="min-w-0 flex-1 basis-56">
                        <p className="text-base font-semibold text-foreground">{t('agentPage.runsOnCredits')}</p>
                        <p className="text-xs text-muted-foreground">
                            {signInKind ? t('agentPage.creditsDescSignIn', { thisMonth }) : t('agentPage.creditsDescKeyOnly', { thisMonth })}
                        </p>
                    </div>
                    {signInButton}
                    {canManage && !editing && (
                        <Button size="sm" variant="outline" disabled={!ready} onClick={() => setEditing(true)}>
                            <KeyRound className="size-3.5" /> {t('agentPage.useYourOwnKey')}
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
        <div role="group" aria-label={t('agentPage.modelAccessAria')} className="flex flex-col gap-2">
            <Card size="sm" tone={closed ? 'danger' : 'none'} className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-56">
                    <p className="text-base font-semibold text-foreground">{closed === 'exhausted' ? t('agentPage.trialUsedUp') : closed === 'expired' ? t('agentPage.trialEnded') : t('agentPage.onTrialCredit')}</p>
                    <p className="text-xs text-muted-foreground">
                        {closed
                            ? signInKind
                              ? t('agentPage.needsChatgptOrKey', { name: agent.displayName, otherKey })
                              : t('agentPage.needsOwnKey', { name: agent.displayName })
                            : signInKind
                              ? t('agentPage.trialActiveSignIn', { spendPrefix: spend ? t('agentPage.trialSpendUsed', { spent: money(spend.spentCents), ofLimit: limit ? t('agentPage.trialOfLimit', { limit: money(limit) }) : '' }) : '', ends: when(hosting.trial?.endsAt), name: agent.displayName })
                              : t('agentPage.trialActiveKeyOnly', { spendPrefix: spend ? t('agentPage.trialSpendUsed', { spent: money(spend.spentCents), ofLimit: limit ? t('agentPage.trialOfLimit', { limit: money(limit) }) : '' }) : '', ends: when(hosting.trial?.endsAt), name: agent.displayName })}
                    </p>
                    {pct !== undefined && !closed && (
                        <div role="progressbar" aria-label={t('agentPage.trialCreditUsedAria')} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1.5 w-full max-w-64 overflow-hidden rounded-xs bg-muted">
                            <div className="h-full rounded-xs bg-foreground" style={{ width: `${pct}%` }} />
                        </div>
                    )}
                </div>
                {signInButton}
                {canManage && !editing && (
                    <Button size="sm" variant={keyVariant} disabled={!ready} onClick={() => setEditing(true)}>
                        <KeyRound className="size-3.5" /> {signInKind ? t('agentPage.useApiKey') : t('agentPage.addYourApiKey')}
                    </Button>
                )}
                {!canManage && closed && <Tag tone="warn">{t('agentPage.ownerNeeded')}</Tag>}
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
            toast.success(toCredits ? t('agentPage.signedOutBackToCredits', { name: agent.displayName }) : t('agentPage.signedOutChatgpt', { name: agent.displayName }))
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.signOutFailed'))
        } finally {
            setBusy(false)
        }
    }
    return <ConfirmButton label={t('account.signOut')} question={t('agentPage.signOutChatgptQ', { name: agent.displayName })} description={toCredits ? t('agentPage.signOutBackToCreditsDesc') : t('agentPage.signOutNoAnswerDesc')} busy={busy} onConfirm={() => void signOut()} />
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
            toast.success(t('agentPage.defaultSaved'))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.defaultSaveFailed'))
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <ScreenHeader
                title={t('agentPage.defaults')}
                note={`${t('agentPage.defaultsNote', { name: agent.displayName })}${canEdit ? '' : t('agentPage.defaultsOnlyOwner')}`}
            />
            <div className="flex flex-col gap-2">
                {state.options.map((option) =>
                    option.type === 'select' ? (
                        <label key={option.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-foreground">{option.label}</span>
                            <NativeSelect
                                aria-label={t('agentPage.defaultOptionAria', { label: option.label })}
                                value={String(state.defaults[option.key] ?? '')}
                                disabled={!canEdit || saving}
                                onChange={(e) => void save(option.key, e.target.value)}
                                size="md"
                                className="max-w-[16rem]"
                            >
                                <option value="">{t('agentPage.noDefaultAsk')}</option>
                                {option.choices.map((choice) => (
                                    <option key={choice.id} value={choice.id}>{choice.label}</option>
                                ))}
                            </NativeSelect>
                        </label>
                    ) : (
                        <label key={option.key} className="flex items-center justify-between gap-3 text-sm">
                            <span className="text-foreground">{option.label}</span>
                            <Checkbox
                                aria-label={t('agentPage.optionByDefaultAria', { label: option.label })}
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
            toast.success(t('agentPage.alertsOff'))
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.alertsOffFailed'))
        } finally {
            setClearing(false)
        }
    }
    const [busy, setBusy] = useState(false)
    const spaceName = (id: string) => org.spaces.find((s) => s.id === id)?.name ?? t('agentPage.aSpace')

    const set = async () => {
        if (!spaceId || busy) return
        setBusy(true)
        try {
            const result = await window.ipc.invoke('spaces:setAgentHook', { orgId: org.id, agentId: agent.id, spaceId })
            onUrl(result.url)
            await onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('agentPage.alertsSetFailed'))
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            <ScreenHeader title={t('agentPage.tabAlerts')} note={url ? t('agentPage.urlShownOnce', { note }) : note} />
            {hook && !url && (
                <p className="text-sm text-muted-foreground">
                    {t('agentPage.alertsPostingSince', { space: spaceName(hook.spaceId), when: when(hook.setAt) })}
                </p>
            )}
            {url && <CopyField value={{ label: 'URL', text: url, secret: true }} />}
            {canSet && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <NativeSelect
                        aria-label={t('agentPage.spaceForAlertsAria')}
                        value={spaceId}
                        disabled={busy}
                        onChange={(e) => setSpaceId(e.target.value)}
                        size="md"
                        className="max-w-[16rem]"
                    >
                        <option value="">{t('agentPage.pickSpaceAgentIn', { name: agent.displayName })}</option>
                        {org.spaces.map((s) => (
                            <option key={s.id} value={s.id}>#{s.name}</option>
                        ))}
                    </NativeSelect>
                    <Button size="sm" disabled={!spaceId || busy} onClick={() => void set()}>
                        {busy && <Spinner size="xs" />}
                        {hook ? t('agentPage.newAddress') : t('agentPage.getAddress')}
                    </Button>
                    {hook && <ConfirmButton label={t('agentPage.turnAlertsOff')} question={t('agentPage.turnAlertsOffQ')} description={t('agentPage.turnAlertsOffDesc')} busy={clearing} onConfirm={() => void clear()} />}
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
    const platform = PLATFORMS[agent.agentConnection ?? '']?.label ?? t('agentPage.platformFallback')
    const save = async () => {
        setSaving(true)
        setError(null)
        try {
            await window.ipc.invoke('spaces:setAgentCredential', { orgId, agentId: agent.id, secret: secret.trim() })
            setEditing(false)
            setSecret('')
            toast.success(t('agentPage.platformKeyReplaced', { platform }))
            await onReplaced()
        } catch (err) {
            setError(err instanceof Error ? err.message : t('agentPage.platformKeyReplaceFailed', { platform }))
        } finally {
            setSaving(false)
        }
    }
    return (
        <div className="mt-1 flex flex-col gap-1 text-xs">
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
                <span className="min-w-0 truncate">
                    {t('agentPage.platformKeyLabel', { platform, hint: credential.hint })}
                    {credential.rejectedAt && <span className="text-destructive">{t('agentPage.keyRejected')}</span>}
                </span>
                {canReplace && !editing && (
                    <Button type="button" variant="ghost" size="xs" onClick={() => setEditing(true)}>
                        {t('filesTab.replace')}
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
                        placeholder={t('agentPage.newPlatformKey', { platform })}
                        aria-label={t('agentPage.newPlatformKey', { platform })}
                        size="sm"
                        autoFocus
                    />
                    <Button type="submit" size="sm" disabled={!secret.trim() || saving}>
                        {saving && <Spinner size="xs" />}
                        {t('common.save')}
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => (setEditing(false), setSecret(''), setError(null))}>
                        {t('common.cancel')}
                    </Button>
                </form>
            )}
            {error && <span className="text-destructive">{error}</span>}
        </div>
    )
}
