import { Fragment, useState, type ReactNode } from 'react'
import { Ban, Check, Clock, ShieldAlert, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Input } from '@/components/kit/input'
import { AgentsDialog } from '@/components/spaces/agents-dialog'
import { useApprovalDecision } from '@/hooks/use-approval-decision'
import { useOrgRoster } from '@/hooks/use-space-members'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { cn } from '@/lib/utils'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { argumentText, toolRunStalled } from '@/lib/spaces-connections'
import { Spinner } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// An agent's approval card (spec §8 part 4, 2026-10-01): what it asks to do,
// why, and one button per choice it offers. Any person who can see the card
// may decide, and the first decision wins. Once settled, the card says who
// decided, as Hermes's Slack card does. Renders INSTEAD of the message body,
// which carries the text rendering for card-blind clients. Live changes reach
// it through the thread's refetch on every space event. A super agent's
// request (2026-11-02) is Harbor's own: only the agent's owner decides it,
// and once allowed the card says what Harbor did. An agent's change through a
// space connection (spec §8 Space connections, tools, 2026-12-01) is Harbor's
// own too, but the account it runs on is the space's, so any person here
// decides it, and the card shows the action's arguments exactly as they will run.

type ConnectionToolAction = Extract<spaces.ApprovalAction, { kind: 'connection_tool' }>
type AgentAction = Exclude<spaces.ApprovalAction, ConnectionToolAction>

function approvalLabel(choice: spaces.ApprovalChoice): string {
    switch (choice) {
        case 'allow_once': return t('approval.allowOnce')
        case 'allow_session': return t('approval.allowSession')
        case 'allow_always': return t('approval.allowAlways')
        case 'deny': return t('approval.deny')
    }
}

function approvalDecided(choice: spaces.ApprovalChoice): string {
    switch (choice) {
        case 'allow_once': return t('approval.allowedOnce')
        case 'allow_session': return t('approval.allowedSession')
        case 'allow_always': return t('approval.allowedAlways')
        case 'deny': return t('approval.denied')
    }
}

export function ApprovalCard({ approval, orgId, selfMemberId, memberNames }: {
    approval: spaces.Approval
    orgId?: string
    selfMemberId?: string
    memberNames: Map<string, string>
}) {
    const [denying, setDenying] = useState(false)
    const [note, setNote] = useState('')
    const { t: tr } = useI18n()
    const decision = useApprovalDecision(approval, orgId, () => setDenying(false))
    const { busy, decide } = decision
    const shown = decision.shown ?? approval
    const agentName = memberNames.get(shown.agentId) ?? 'The agent'
    const nameOf = (id?: string) => (!id ? tr('approval.someoneLower') : id === selfMemberId ? tr('approval.youLower') : memberNames.get(id) ?? tr('approval.someoneLower'))

    // A super agent's setup card (2026-11-02): completed by setting the agent up, not by allowing it.
    const setup = shown.action ? spaces.ownerSetsUp(shown.action) : false
    // A connection's action is not the agent's owner's to decide (2026-12-01): the buttons are everyone's here.
    const tool = shown.action?.kind === 'connection_tool' ? shown.action : undefined
    const agentAction = shown.action && shown.action.kind !== 'connection_tool' ? shown.action : undefined
    const allows = shown.choices.filter((c) => c !== 'deny')
    const canDeny = shown.choices.includes('deny')

    const choices = (
        <>
            {allows.map((choice, i) => (
                <Button key={choice} size="sm" variant={i === 0 ? 'default' : 'outline'} disabled={busy !== null || !orgId} onClick={() => void decide(choice)}>
                    {busy === choice && <Spinner size="sm" />}
                    {approvalLabel(choice)}
                </Button>
            ))}
            {canDeny && (
                <Button size="sm" variant="destructive-ghost" disabled={busy !== null || !orgId} onClick={() => setDenying(true)}>
                    {approvalLabel('deny')}
                </Button>
            )}
        </>
    )
    const choiceButtons = <div className="mt-3 flex flex-wrap items-center gap-2">{choices}</div>

    return (
        <Card variant="soft" size="sm" className="mt-0.5 max-w-xl text-base">
            <div className="flex items-center gap-2 font-medium text-foreground">
                <ShieldAlert className="size-4 shrink-0 text-warning" />
                <span className="min-w-0 flex-1">{shown.title}</span>
            </div>
            {/* An agent's detail is the exact action (a command, a diff); a super agent's request is Harbor's own sentence (2026-11-02). */}
            {shown.detail.trim() && (shown.action ? (
                <p className="mt-2 text-sm leading-snug text-foreground">{shown.detail}</p>
            ) : (
                // Exception (kit/card): the exact action as a code block (a command, a diff).
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-background px-2.5 py-2 font-mono text-sm leading-relaxed text-foreground">
                    {shown.detail}
                </pre>
            ))}
            {tool && <ToolArguments args={tool.arguments} />}
            {shown.reason && <p className="mt-2 text-sm leading-snug text-muted-foreground">{tr('approval.whyPrefix', { reason: shown.reason })}</p>}

            {shown.state === 'open' ? (
                denying ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <Input
                            autoFocus
                            size="md"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void decide('deny', note.trim() || undefined)
                                if (e.key === 'Escape') setDenying(false)
                            }}
                            maxLength={1000}
                            placeholder={tr('approval.tellWhyPlaceholder', { agent: agentName })}
                            className="min-w-48 flex-1"
                        />
                        <Button size="sm" variant="destructive-ghost" disabled={busy !== null} onClick={() => void decide('deny', note.trim() || undefined)}>
                            {busy === 'deny' && <Spinner size="sm" />}
                            {approvalLabel('deny')}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setDenying(false)}>{tr('common.cancel')}</Button>
                    </div>
                ) : agentAction && orgId ? (
                    <OwnerOnly orgId={orgId} agentId={shown.agentId} selfMemberId={selfMemberId} memberNames={memberNames} setup={setup}>
                        {setup ? (
                            <>
                                <div className="mt-3 flex flex-wrap items-center gap-2">
                                    <SetUpButton orgId={orgId} approval={shown} disabled={busy !== null} />
                                    {choices}
                                </div>
                                {/* Or in the chat (2026-12-02): the key as a secret for the agent, which finishes the card with it. */}
                                {spaces.setupTakesKeyInChat(agentAction) && (
                                    <p className="mt-2 text-sm text-muted-foreground">{tr('approval.replySecretHint', { agent: agentName })}</p>
                                )}
                            </>
                        ) : (
                            choiceButtons
                        )}
                    </OwnerOnly>
                ) : (
                    choiceButtons
                )
            ) : (
                <>
                    <Outcome approval={shown} agentName={agentName} nameOf={nameOf} setup={setup} />
                    {shown.state === 'allowed' && tool && <ToolOutcome approval={shown} action={tool} />}
                    {shown.state === 'allowed' && agentAction && <ActionOutcome approval={shown} action={agentAction} memberNames={memberNames} />}
                </>
            )}
        </Card>
    )
}

/**
 * A super agent's request (2026-11-02) is its owner's to decide: anyone else
 * sees who it waits for. Before the roster loads, the buttons show, and
 * Harbor refuses anyone but the owner.
 */
function OwnerOnly({ orgId, agentId, selfMemberId, memberNames, setup, children }: { orgId: string; agentId: string; selfMemberId?: string; memberNames: Map<string, string>; setup: boolean; children: ReactNode }) {
    const ownerId = useOrgRoster(orgId, []).find((m) => m.id === agentId)?.ownerId
    if (!ownerId || ownerId === selfMemberId) return <>{children}</>
    return <p className="mt-3 text-sm text-muted-foreground">{setup ? t('approval.waitingOwnerSetup', { owner: memberNames.get(ownerId) ?? t('approval.itsOwner') }) : t('approval.waitingOwnerDecide', { owner: memberNames.get(ownerId) ?? t('approval.itsOwner') })}</p>
}

/** Opens the Agents form for what the super agent asked, filled in; adding the agent there completes the card. */
function SetUpButton({ orgId, approval, disabled }: { orgId: string; approval: spaces.Approval; disabled: boolean }) {
    const [open, setOpen] = useState(false)
    const org = useSpacesOrgs().orgs.find((o) => o.id === orgId)
    if (!org) return null
    return (
        <>
            <Button size="sm" disabled={disabled} onClick={() => setOpen(true)}>{t('approval.setItUp')}</Button>
            <AgentsDialog org={org} open={open} onOpenChange={setOpen} start={{ name: 'request', approval }} />
        </>
    )
}

/** What Harbor did once a super agent's request was allowed: the agent it made or removed, or why it could not. */
function ActionOutcome({ approval, action, memberNames }: { approval: spaces.Approval; action: AgentAction; memberNames: Map<string, string> }) {
    const name = action.kind === 'create_agent' ? action.displayName : memberNames.get(action.agentId) ?? 'the agent'
    const verb = action.kind === 'create_agent' ? (spaces.ownerSetsUp(action) ? 'add' : 'create') : 'delete'
    if (!approval.appliedAt) return <p className="mt-1.5 flex items-center gap-1.5 text-sm text-muted-foreground"><Spinner size="sm" />{t('approval.workingOnIt')}</p>
    if (approval.outcome?.error) return <p className="mt-1.5 text-sm text-destructive">{t('approval.actionFailed', { verb, name, error: approval.outcome.error })}</p>
    if (action.kind === 'delete_agent') return <p className="mt-1.5 text-sm text-muted-foreground">{t('approval.deletedAgent', { name })}</p>
    return <p className="mt-1.5 text-sm text-muted-foreground">{spaces.ownerSetsUp(action) ? t('approval.addedAgentToSpace', { name }) : t('approval.createdAgent', { name })}</p>
}

/** How many of an action's arguments, and how much of each value, a card shows before it is asked for the rest. */
const ARGUMENTS_SHOWN = 8
const VALUE_SHOWN = 160

/**
 * What a connection's action will run with (2026-12-01): every argument by
 * name, so the person allowing it reads the change itself and not a summary
 * of it. Long values and long lists are cut to keep the card a card, and one
 * button brings back everything.
 */
function ToolArguments({ args }: { args: Record<string, unknown> }) {
    const [all, setAll] = useState(false)
    const entries = Object.entries(args).map(([key, value]) => [key, argumentText(value)] as const)
    if (entries.length === 0) return <p className="mt-2 text-sm text-muted-foreground">{t('approval.noArgs')}</p>
    const more = entries.length - ARGUMENTS_SHOWN
    const cut = entries.slice(0, ARGUMENTS_SHOWN).some(([, text]) => text.length > VALUE_SHOWN)
    return (
        <Card size="sm" className="mt-2">
            <dl aria-label={t('approval.argsAria')} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-sm leading-relaxed">
                {(all ? entries : entries.slice(0, ARGUMENTS_SHOWN)).map(([key, text]) => (
                    <Fragment key={key}>
                        <dt className="text-muted-foreground">{key}</dt>
                        <dd className="whitespace-pre-wrap break-words text-foreground">{all || text.length <= VALUE_SHOWN ? text : `${text.slice(0, VALUE_SHOWN)}…`}</dd>
                    </Fragment>
                ))}
            </dl>
            {(more > 0 || cut) && (
                <TextButton type="button" variant="link" aria-expanded={all} className="mt-1.5 block text-sm" onClick={() => setAll((v) => !v)}>
                    {all ? t('message.showLess') : more > 0 ? t('approval.showAllArgs', { count: entries.length }) : t('approval.showFullValues')}
                </TextButton>
            )}
        </Card>
    )
}

/** What came of a connection's action once a person allowed it: Harbor runs it and records the app's answer (2026-12-01). */
function ToolOutcome({ approval, action }: { approval: spaces.Approval; action: ConnectionToolAction }) {
    // No outcome yet: allowed, and Harbor is running it, unless that was so long ago that Harbor has given up on it.
    if (!approval.outcome) {
        if (toolRunStalled(approval)) return <p className="mt-1.5 text-sm text-destructive">{t('approval.allowedDidNotRun')}</p>
        return <p className="mt-1.5 flex items-center gap-1.5 text-sm text-muted-foreground"><Spinner size="sm" />{t('approval.running')}</p>
    }
    if (approval.outcome.error) return <p className="mt-1.5 text-sm text-destructive">{t('approval.appRefused', { app: action.appName, error: approval.outcome.error })}</p>
    return <p className="mt-1.5 text-sm text-muted-foreground">{t('approval.ranOn', { conn: action.connectionName })}</p>
}

function Outcome({ approval, agentName, nameOf, setup = false }: { approval: spaces.Approval; agentName: string; nameOf: (id?: string) => string; setup?: boolean }) {
    const at = approval.decidedAt ?? approval.updatedAt
    const when = (
        <span title={formatFullTimestamp(at)} className="text-muted-foreground">
            {' · '}
            {formatFeedTime(at)}
        </span>
    )
    if (approval.state === 'allowed' || approval.state === 'denied') {
        const denied = approval.state === 'denied'
        const Icon = denied ? X : Check
        return (
            <div className={cn('mt-3 flex items-start gap-1.5 text-sm', denied ? 'text-destructive' : 'text-foreground')}>
                <Icon className="mt-px size-3.5 shrink-0" />
                <span>
                    {t('approval.decidedBy', { status: setup && !denied ? t('approval.setUp') : approvalDecided(approval.decision ?? (denied ? 'deny' : 'allow_once')), name: nameOf(approval.decidedBy) })}
                    {approval.note && <span className="text-muted-foreground">: “{approval.note}”</span>}
                    {when}
                </span>
            </div>
        )
    }
    const expired = approval.state === 'expired'
    const Icon = expired ? Clock : Ban
    return (
        <div className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
            <Icon className="size-3.5 shrink-0" />
            <span>
                {expired ? t('approval.expired', { agent: agentName }) : t('tasks.statusCancelled')}
                {when}
            </span>
        </div>
    )
}
