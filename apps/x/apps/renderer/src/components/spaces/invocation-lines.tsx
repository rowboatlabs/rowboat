import { useContext, useMemo, useState, useLayoutEffect, useRef, type ReactNode } from 'react'
import { AlertCircle, Ban, ExternalLink, Hand, Square, XCircle } from 'lucide-react'
import type { spaces } from '@x/shared'
import { useMemberNames } from '@/components/spaces/member-text'
import { InvocationsContext, RUNNING, atWork, plainActivity, sentence, useInvocationAct, type InvocationsContextValue } from '@/hooks/use-message-invocations'
import { cn } from '@/lib/utils'
import { IconButton, TextButton } from '@/components/kit/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/kit/hover-card'
import { DropdownMenuItem } from '@/components/kit/dropdown-menu'
import { Reveal } from '@/components/kit/reveal'
import { OrbFace } from '@/components/spaces/huddle-orb'
import { t, useI18n } from '@/i18n'

// What the space's agents are doing (Harbor spec §8, 2026-09-30), in two places
// since 2026-12-07 ("improve agent activity display" in rowboat):
//
// - At the end of the thread, one row per agent at work there (AgentActivity):
//   a status line, "Claude Code is reading flat-space.png", with Open and Stop
//   on hover. That is where its reply will land, so that is where people
//   look. Before, the line hung under the message that asked, and a thread
//   with a follow-up showed two lines mid-thread.
// - Under a message, only what needs a person or went wrong (InvocationLines):
//   the agent waits on someone, couldn't finish, or didn't take the request.
//
// Queued, picked up, and folded into the running turn (`steers`, 2026-11-05)
// are the agent's bookkeeping: a message is always answered, by this turn or
// the next, so nothing under it says which. Cancelling one that hasn't been
// picked up yet is in the message's menu (CancelRequestItems).

export function SpaceInvocationsProvider({ children, ...value }: InvocationsContextValue & { children: ReactNode }) {
    const memo = useMemo(() => value, [value.byMessage, value.orgId, value.selfId, value.isAdmin]) // eslint-disable-line react-hooks/exhaustive-deps
    return <InvocationsContext.Provider value={memo}>{children}</InvocationsContext.Provider>
}

const UNDER_MESSAGE: readonly spaces.InvocationState[] = ['waiting', 'failed', 'refused']

/** Under a message: only an agent waiting on someone, or one that couldn't finish or didn't take it. */
export function InvocationLines({ messageId }: { messageId: string }) {
    const { byMessage } = useContext(InvocationsContext)
    const names = useMemberNames()
    const list = (byMessage.get(messageId) ?? []).filter((i) => UNDER_MESSAGE.includes(i.state))
    const actOn = useInvocationAct(list)
    if (list.length === 0) return null

    return (
        <div className="mt-1 flex flex-col gap-0.5">
            {list.map((invocation) => {
                const name = names.get(invocation.agentId) ?? 'The agent'
                const act = actOn(invocation)
                const { Icon, text, tone } = attention(invocation, name)
                return (
                    <div key={invocation.id} data-invocation={invocation.state} className={cn('flex items-center gap-1.5 text-sm', tone)}>
                        <Icon className="size-3.5 shrink-0" />
                        {RUNNING.includes(invocation.state)
                            ? <ActivityPopover invocation={invocation} name={name}><span className="min-w-0 truncate">{text}</span></ActivityPopover>
                            : <span className="min-w-0 truncate">{text}</span>}
                        {act && (
                            <TextButton type="button" variant="inherit" disabled={act.disabled} onClick={act.run} className="shrink-0 font-medium">
                                {act.label}
                            </TextButton>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

/**
 * What an agent at work is doing, as one quiet clause (2026-12-12, option C2a in rowboat):
 * its orb, "mimi is reading the thread", and three dots. The same on a message's replies
 * line and on its own row, so it reads alike wherever it shows.
 */
export function AgentStatus({ invocation, name, more = 0 }: { invocation: spaces.Invocation; name: string; more?: number }) {
    return (
        <span className="spaces-agent-status">
            <OrbFace id={invocation.agentId} name={name} className="size-3.5" />
            <span className="spaces-agent-said flex min-w-0 items-baseline gap-[0.3em]"><span className="shrink-0 font-medium text-ink-secondary">{name}</span>{' '}<RollingWords text={`${doing(invocation)}${more > 0 ? ` +${more}` : ''}`} /></span>
            <span aria-hidden="true" className="spaces-agent-dots"><i /><i /><i /></span>
        </span>
    )
}

/**
 * Words that roll up when they change (2026-12-12, Gagan in rowboat: "a cool, subtle roll up"): the old
 * line slides up and out as the new one rises in, in one cell. Still on first paint, so a list of
 * messages doesn't animate as it loads, and under reduced motion (spaces.css).
 */
function RollingWords({ text }: { text: string }) {
    const [shown, setShown] = useState({ text, previous: null as string | null, turn: 0 })
    if (shown.text !== text) setShown({ text, previous: shown.text, turn: shown.turn + 1 })
    return (
        <span className="spaces-roll">
            {shown.previous !== null && (
                <span key={`out-${shown.turn}`} aria-hidden="true" className="spaces-roll-out"
                    onAnimationEnd={() => setShown((s) => (s.turn === shown.turn ? { ...s, previous: null } : s))}>{shown.previous}</span>
            )}
            <span key={`in-${shown.turn}`} className={shown.turn > 0 ? 'spaces-roll-in' : undefined}>{shown.text}</span>
        </span>
    )
}

/** At the end of a thread: one row per agent at work in it. */
export function AgentActivity({ threadRootId }: { threadRootId: string }) {
    const { byMessage } = useContext(InvocationsContext)
    const list = useMemo(() => atWork(byMessage, threadRootId), [byMessage, threadRootId])
    if (list.length === 0) return null
    return <div className="spaces-agent-activity flex flex-col gap-1">{list.map((invocation) => <AgentRow key={invocation.agentId} invocation={invocation} />)}</div>
}

function AgentRow({ invocation }: { invocation: spaces.Invocation }) {
    const names = useMemberNames()
    const name = names.get(invocation.agentId) ?? 'The agent'
    const act = useInvocationAct([invocation])(invocation)
    const stop = act?.stops ? act : null
    // A status line, not a message (2026-12-07, option A in rowboat): no avatar or name block, which made it
    // read as the agent's next message; one quiet line at the text's edge. Since 2026-12-12 it is the replies
    // line's clause (AgentStatus), for a thread whose message shows no replies line.
    return (
        <div data-reveal-host="" data-agent-at-work={invocation.state} className="flex min-h-6 items-center gap-2 pl-12 text-sm text-muted-foreground">
            <ActivityPopover invocation={invocation} name={name}><AgentStatus invocation={invocation} name={name} /></ActivityPopover>
            <Reveal asChild>
                <span className="flex shrink-0 items-center gap-0.5">
                    {invocation.link && (
                        <IconButton type="button" size="sm" tooltip={t('invocation.openWhereRuns')} label={t('files.open')} onClick={() => window.open(invocation.link)}>
                            <ExternalLink />
                        </IconButton>
                    )}
                    {stop && (
                        <IconButton type="button" variant="destructive-ghost" size="sm" tooltip={stop.label} label={stop.label} disabled={stop.disabled} onClick={stop.run}>
                            <Square className="size-3 fill-current" />
                        </IconButton>
                    )}
                </span>
            </Reveal>
        </div>
    )
}

/** "is reading flat-space.png": what the agent is doing, to follow its name. */
function doing(invocation: spaces.Invocation): string {
    if (invocation.state === 'pending') return t('invocation.starting')
    if (invocation.state === 'queued') return t('invocation.upNext')
    if (!invocation.activity) return t('invocation.working')
    const said = plainActivity(invocation.activity)
    return /^\w+ing\b/.test(said) ? `is ${said.charAt(0).toLowerCase()}${said.slice(1)}` : `· ${said}`
}

/** In a message's ⋯ menu: cancel what it asked an agent for, while the agent hasn't picked it up. */
export function CancelRequestItems({ messageId }: { messageId: string }) {
    const { byMessage } = useContext(InvocationsContext)
    const names = useMemberNames()
    const list = (byMessage.get(messageId) ?? []).filter((i) => i.state === 'queued' || i.state === 'pending')
    const actOn = useInvocationAct(list)
    return <>{list.map((invocation) => {
        const act = actOn(invocation)
        if (!act || act.stops) return null
        return (
            <DropdownMenuItem key={invocation.id} disabled={act.disabled} onClick={act.run}>
                <XCircle className="size-3.5 mr-2" /> {t('invocation.cancelRequestTo', { name: names.get(invocation.agentId) ?? t('invocation.theAgentLower') })}
            </DropdownMenuItem>
        )
    })}</>
}

function ActivityPopover({ invocation, name, children }: { invocation: spaces.Invocation; name: string; children: ReactNode }) {
    const [open, setOpen] = useState(false)
    if (!RUNNING.includes(invocation.state)) return <>{children}</>
    return <HoverCard open={open} onOpenChange={setOpen} openDelay={200} closeDelay={250}>
        <HoverCardTrigger asChild>
            <TextButton type="button" variant="inherit" className="flex min-w-0" aria-label={t('invocation.activityForTurn', { name })} aria-expanded={open} onClick={() => setOpen(!open)}>
                {children}
            </TextButton>
        </HoverCardTrigger>
        <HoverCardContent align="start" side="top" className="w-[min(32rem,calc(100vw-2rem))] p-3">
            <div className="mb-2 text-sm font-medium">{t('invocation.doneSoFar', { name })}</div>
            <ActivityHistory invocation={invocation} name={name} />
        </HoverCardContent>
    </HoverCard>
}

function ActivityHistory({ invocation, name }: { invocation: spaces.Invocation; name: string }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const following = useRef(true)
    const entries = invocation.activityHistory ?? []
    useLayoutEffect(() => {
        const viewport = scrollRef.current
        if (viewport && following.current) viewport.scrollTop = viewport.scrollHeight
    }, [entries])
    return <div ref={scrollRef} role="region" aria-label={t('invocation.activityHistory', { name })} tabIndex={0}
        className="max-h-72 overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={(event) => {
            const viewport = event.currentTarget
            following.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8
        }}>
        {/* The full detail, commands included, for whoever opens it. */}
        <ol className="space-y-2 text-sm text-muted-foreground">
            {entries.map((entry) => <li key={entry.id} className="whitespace-pre-wrap break-words">{sentence(entry.activity)}</li>)}
            {entries.length === 0 && <li>{sentence(invocation.activity) || t('invocation.workingTitle')}</li>}
        </ol>
    </div>
}

function attention(invocation: spaces.Invocation, name: string): { Icon: typeof Hand; text: string; tone: string } {
    switch (invocation.state) {
        case 'waiting':
            return { Icon: Hand, text: t('invocation.waiting', { name, activity: invocation.activity ?? t('invocation.needsReply') }), tone: 'text-foreground' }
        case 'refused':
            return { Icon: Ban, text: t('invocation.refused', { name, reason: invocation.refusal?.message ?? t('invocation.notAllowed') }), tone: 'text-muted-foreground' }
        default:
            return { Icon: AlertCircle, text: invocation.error ? t('invocation.failedWithError', { name, error: invocation.error }) : t('invocation.failed', { name }), tone: 'text-destructive' }
    }
}
