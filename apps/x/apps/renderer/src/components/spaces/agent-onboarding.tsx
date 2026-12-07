import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Loader2 } from 'lucide-react'
import type { spaces } from '@x/shared'
import { ChatGptSignIn } from '@/components/spaces/agent-sign-in'
import { readiness, type Funding, type PendingKey } from '@/lib/agent-onboarding'
import { cn } from '@/lib/utils'

// The simple way to add an agent (2026-12-05, Arjun: "the user doesn't need to
// know about Hermes"). Create a new agent asks what it is for and what it runs
// on, and Rowboat picks the rest: general work is Hermes, unnamed; coding asks
// Codex or Claude Code, since people have a preference there, and says which
// can use a ChatGPT subscription. Nothing is recommended or preselected. The
// screens before it stay as they were behind Advanced setup. Since 2026-12-07
// New agent opens on a list of agents instead, and Rowboat cloud there leads to
// the last two steps (agents-dialog.tsx, Agent first). This file holds the
// pieces; agents-dialog.tsx holds the screens.

/** The Rowboat mark, for what Rowboat itself runs. `BASE_URL` is `./` on the desktop and `/` on the web. */
export function RowboatMark({ className }: { className?: string }) {
    return <img src={`${import.meta.env.BASE_URL}logo-only.png`} alt="" aria-hidden className={cn('size-7 rounded-md', className)} />
}

/** A fact about a choice, beside its name ("Works with ChatGPT Plus / Pro"). Never a recommendation. */
export function ChoiceTag({ children }: { children: ReactNode }) {
    return <span className="ml-1.5 rounded-full border border-border px-1.5 py-px align-[1px] text-2xs font-medium text-muted-foreground">{children}</span>
}

/**
 * One answer to a question in the simple flow. With `selected` given it is a
 * radio that stays on the screen (what it runs on, which may need a key typed
 * under it); without, it is a button that moves on.
 */
export function ChoiceRow({ icon, title, tag, note, selected, onClick, children }: {
    icon: ReactNode
    title: string
    tag?: string
    note: ReactNode
    selected?: boolean
    onClick: () => void
    children?: ReactNode
}) {
    const radio = selected !== undefined
    return (
        <div className={cn('rounded-lg border transition-colors', selected ? 'border-foreground/50 bg-accent ring-1 ring-foreground/20' : 'border-border hover:bg-accent/50')}>
            <button
                type="button"
                {...(radio ? { role: 'radio', 'aria-checked': selected } : {})}
                aria-label={title}
                onClick={onClick}
                className="group flex w-full items-center gap-3.5 px-4 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
                <span className="flex size-7 shrink-0 items-center justify-center text-foreground/80">{icon}</span>
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">
                        {title}
                        {tag && <ChoiceTag>{tag}</ChoiceTag>}
                    </span>
                    <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{note}</span>
                </span>
                {radio ? (
                    <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border', selected ? 'border-foreground bg-foreground text-background' : 'border-border')}>
                        {selected && <Check className="size-2.5" />}
                    </span>
                ) : (
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-colors group-hover:text-foreground" />
                )}
            </button>
            {selected && children && <div className="flex flex-col gap-1.5 px-4 pb-3 pl-[3.625rem]">{children}</div>}
        </div>
    )
}

const POLL_MS = 4_000

/**
 * The last screen of the simple flow: the machine coming up, then the one
 * thing left for what it runs on (the key typed earlier, or the ChatGPT
 * sign-in, started without a click), then ready. Closing the dialog is safe:
 * the agent carries on, and its page offers the key or the sign-in again.
 */
export function GettingReady({ orgId, agent, hosting, funding, pendingKey, spaceNames, onKeyApplied, onChanged, onOpenPage }: {
    orgId: string
    agent: spaces.Member
    hosting: spaces.AgentHosting | undefined
    funding: Funding
    pendingKey: PendingKey | null
    /** The spaces it was added to, for the ready line. */
    spaceNames: readonly string[]
    onKeyApplied: () => void
    onChanged: () => Promise<void>
    onOpenPage: () => void
}) {
    const state = readiness(hosting, funding, pendingKey)
    const [keyError, setKeyError] = useState<string | null>(null)
    const applying = useRef(false)

    useEffect(() => {
        if (state !== 'setting-up') return
        const timer = setInterval(() => void onChanged(), POLL_MS)
        return () => clearInterval(timer)
    }, [state, onChanged])

    // The key typed before the machine existed goes to it now, once.
    useEffect(() => {
        if (state !== 'adding-key' || !pendingKey || applying.current) return
        applying.current = true
        window.ipc
            .invoke('spaces:setHostingLlm', { orgId, agentId: agent.id, provider: pendingKey.provider, apiKey: pendingKey.apiKey })
            .then(
                () => onChanged(),
                (err: unknown) => setKeyError(err instanceof Error ? err.message : 'Could not save the key'),
            )
            // Applied or refused, the dialog stops holding it: a refused key is typed again on the agent's page.
            .finally(() => onKeyApplied())
        // Runs once per agent: the ref guards it, and the key leaves the props right after.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state])

    const where = spaceNames.length === 0 ? '' : spaceNames.length <= 2 ? ` in ${spaceNames.map((n) => `#${n}`).join(' and ')}` : ` in ${spaceNames.length} spaces`
    const pageLink = (label: string) => (
        <button type="button" onClick={onOpenPage} className="underline underline-offset-2 hover:text-foreground">
            {label}
        </button>
    )

    if (keyError) {
        return (
            <p role="alert" className="text-sm text-destructive">
                {agent.displayName} is up, but its key was not saved: {keyError}. Add it again on {pageLink(`${agent.displayName}'s page`)}.
            </p>
        )
    }
    if (state === 'failed') {
        return (
            <p role="alert" className="text-sm text-destructive">
                {agent.displayName} could not be set up: {hosting?.error ?? 'no reason was given'}. Delete it from the Agents page and create it again.
            </p>
        )
    }
    if (state === 'setting-up' || state === 'adding-key') {
        return (
            <div role="status" className="flex flex-col gap-2">
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full w-1/3 animate-pulse rounded-full bg-foreground/70" />
                </div>
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Loader2 className="size-3 animate-spin" />
                    {state === 'adding-key' ? 'Adding your key…' : 'Setting up its machine…'}
                </p>
                {pendingKey && state === 'setting-up' && <p className="text-xs text-muted-foreground">Keep this open: your key is added as soon as the machine is up.</p>}
                {funding === 'chatgpt' && <p className="text-xs text-muted-foreground">The ChatGPT sign-in comes next, right here.</p>}
            </div>
        )
    }
    if (state === 'sign-in') {
        return (
            <div className="flex flex-col gap-2.5">
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                    <Check className="size-3.5 text-success" /> Its machine is set up
                </p>
                <div className="flex flex-wrap items-center gap-2">
                    <ChatGptSignIn orgId={orgId} agent={agent} plan={false} ready autoStart onSignedIn={onChanged} />
                </div>
                <p className="text-xs text-muted-foreground">Rather use an OpenAI API key? Add it on {pageLink(`${agent.displayName}'s page`)}.</p>
            </div>
        )
    }
    return (
        <div role="status" className="flex items-start gap-3 rounded-lg border border-border bg-accent/40 px-4 py-3">
            <Check className="mt-0.5 size-4 shrink-0 text-success" />
            <div className="min-w-0">
                <p className="text-sm font-medium text-foreground">
                    Ready. {agent.displayName} is{where || ' set up'}
                </p>
                <p className="mt-0.5 text-sm leading-snug text-muted-foreground">Mention @{agent.displayName} in a message, or send it a direct message.</p>
            </div>
        </div>
    )
}
