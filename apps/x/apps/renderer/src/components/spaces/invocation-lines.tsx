import { useContext, useMemo, useState, useLayoutEffect, useRef, type ReactNode } from 'react'
import { AlertCircle, Ban, ExternalLink, Hand, Square, XCircle } from 'lucide-react'
import type { spaces } from '@x/shared'
import { useMemberNames } from '@/components/spaces/member-text'
import { MemberAvatar } from '@/components/spaces/atoms'
import { InvocationsContext, RUNNING, atWork, plainActivity, sentence, useInvocationAct, type InvocationsContextValue } from '@/hooks/use-message-invocations'
import { cn } from '@/lib/utils'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

// What the space's agents are doing (Harbor spec §8, 2026-09-30), in two places
// since 2026-12-07 ("improve agent activity display" in rowboat):
//
// - At the end of the thread, one row per agent at work there (AgentActivity):
//   its avatar, the typing dots, what it is doing in plain words, and Open and
//   Stop on hover. That is where its reply will land, so that is where people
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
                    <div key={invocation.id} data-invocation={invocation.state} className={cn('flex items-center gap-1.5 text-[12.5px]', tone)}>
                        <Icon className="size-3.5 shrink-0" />
                        {RUNNING.includes(invocation.state)
                            ? <ActivityPopover invocation={invocation} name={name}><span className="min-w-0 truncate">{text}</span></ActivityPopover>
                            : <span className="min-w-0 truncate">{text}</span>}
                        {act && (
                            <button type="button" disabled={act.disabled} onClick={act.run} className="shrink-0 font-medium underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline">
                                {act.label}
                            </button>
                        )}
                    </div>
                )
            })}
        </div>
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
    const text = invocation.state === 'working' ? plainActivity(invocation.activity) : invocation.state === 'pending' ? 'Starting' : 'Up next'
    return (
        <div data-agent-at-work={invocation.state} className="group/agent flex min-h-7 items-center gap-3 text-[13px] text-muted-foreground">
            <span className="flex w-9 shrink-0 justify-center"><MemberAvatar id={invocation.agentId} name={name} size="sm" /></span>
            <span className="shrink-0 font-medium text-foreground/80">{name}</span>
            <TypingDots />
            <ActivityPopover invocation={invocation} name={name}><span className="min-w-0 truncate">{text}</span></ActivityPopover>
            <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/agent:opacity-100 [@media(pointer:coarse)]:opacity-100">
                {invocation.link && (
                    <button type="button" title="Open where it runs" aria-label="Open" onClick={() => window.open(invocation.link)}
                        className="inline-flex size-6 items-center justify-center rounded-md hover:bg-accent hover:text-foreground">
                        <ExternalLink className="size-3.5" />
                    </button>
                )}
                {stop && (
                    <button type="button" title={stop.label} aria-label={stop.label} disabled={stop.disabled} onClick={stop.run}
                        className="inline-flex size-6 items-center justify-center rounded-md hover:bg-destructive/10 hover:text-destructive disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground">
                        <Square className="size-3 fill-current" />
                    </button>
                )}
            </span>
        </div>
    )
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
                <XCircle className="size-3.5 mr-2" /> Cancel request to {names.get(invocation.agentId) ?? 'the agent'}
            </DropdownMenuItem>
        )
    })}</>
}

function ActivityPopover({ invocation, name, children }: { invocation: spaces.Invocation; name: string; children: ReactNode }) {
    const [open, setOpen] = useState(false)
    if (!RUNNING.includes(invocation.state)) return <>{children}</>
    return <HoverCard open={open} onOpenChange={setOpen} openDelay={200} closeDelay={250}>
        <HoverCardTrigger asChild>
            <button type="button" className="flex min-w-0 text-left" aria-label={`${name} activity for this turn`} aria-expanded={open} onClick={() => setOpen(!open)}>
                {children}
            </button>
        </HoverCardTrigger>
        <HoverCardContent align="start" side="top" className="w-[min(32rem,calc(100vw-2rem))] p-3">
            <div className="mb-2 text-xs font-medium">{name} · What it has done so far</div>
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
    return <div ref={scrollRef} role="region" aria-label={`${name} activity history`} tabIndex={0}
        className="max-h-72 overflow-y-auto overscroll-contain [overflow-anchor:none]"
        onScroll={(event) => {
            const viewport = event.currentTarget
            following.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 8
        }}>
        {/* The full detail, commands included, for whoever opens it. */}
        <ol className="space-y-2 text-[12.5px] text-muted-foreground">
            {entries.map((entry) => <li key={entry.id} className="whitespace-pre-wrap break-words">{sentence(entry.activity)}</li>)}
            {entries.length === 0 && <li>{sentence(invocation.activity) || 'Working'}</li>}
        </ol>
    </div>
}

/** The same three pulsing dots as a person typing (TypingIndicator). */
function TypingDots() {
    return (
        <span aria-hidden="true" className="inline-flex w-3.5 shrink-0 items-center justify-center gap-0.5">
            <span className="size-1 rounded-full bg-current opacity-70 animate-pulse" />
            <span className="size-1 rounded-full bg-current opacity-70 animate-pulse [animation-delay:150ms]" />
            <span className="size-1 rounded-full bg-current opacity-70 animate-pulse [animation-delay:300ms]" />
        </span>
    )
}

function attention(invocation: spaces.Invocation, name: string): { Icon: typeof Hand; text: string; tone: string } {
    switch (invocation.state) {
        case 'waiting':
            return { Icon: Hand, text: `${name} is waiting: ${invocation.activity ?? 'needs a reply'}`, tone: 'text-foreground' }
        case 'refused':
            return { Icon: Ban, text: `${name} didn’t take this: ${invocation.refusal?.message ?? 'not allowed'}`, tone: 'text-muted-foreground' }
        default:
            return { Icon: AlertCircle, text: invocation.error ? `${name} couldn’t finish: ${invocation.error}` : `${name} couldn’t finish`, tone: 'text-destructive' }
    }
}
