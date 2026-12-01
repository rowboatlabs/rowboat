import { useContext, useMemo, useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import '@/styles/huddle.css'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { InvocationLines } from '@/components/spaces/invocation-lines'
import { HuddleOrb } from '@/components/spaces/huddle-orb'
import { SpaceMarkdown } from '@/components/spaces/space-markdown'
import { useApprovalDecision } from '@/hooks/use-approval-decision'
import { InvocationsContext, useInvocationAct } from '@/hooks/use-message-invocations'
import { noteInvocations } from '@/hooks/use-space-invocations'
import { huddleAccent } from '@/lib/huddle-orb'
import { huddleProgress, type HuddleProgress } from '@/lib/huddle-progress'
import { huddleCarryOnBody, huddleMoreBody } from '@/lib/huddle-post'
import { huddleTaskStatuses, parseHuddleTasks, withHuddleMore, type HuddleTaskStatus } from '@/lib/huddle-tasks'
import { allDone, doingLine, linkLabel, madeOf } from '@/lib/huddle-words'
import { invokeSpace } from '@/lib/spaces-invoke'
import { useSpaceAccess } from '@/lib/spaces-access'
import { formatFeedTime } from '@/lib/spaces-presentation'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// Huddles phase 3 (2026-11-24, docs/huddles.md): the message that handed a
// huddle's tasks to the agent, as what came of it. Since 2026-12-01 it stands
// in for the message (the user, on the design canvas: "can we make the tasks
// in thread screen better?"): what the agent is doing now, each task, and
// what it needs. All read from the thread and its runs; nothing is stored.
// The message itself is behind ⋯.

export function HuddleTaskCard({ orgId, message, replies, memberNames }: {
    orgId: string
    message: spaces.Message
    replies: readonly spaces.Message[]
    memberNames: Map<string, string>
}) {
    const parsed = useMemo(() => parseHuddleTasks(message.body), [message.body])
    const tasks = useMemo(
        () => (parsed ? huddleTaskStatuses(withHuddleMore(parsed, replies, message.offset), parsed.agentId, replies, message.offset) : []),
        [parsed, replies, message.offset],
    )
    const { byMessage } = useContext(InvocationsContext)
    const [raw, setRaw] = useState(false)
    const [open, setOpen] = useState<number | null>(null)
    const agentId = parsed?.agentId ?? ''
    const progress = useMemo(
        () => huddleProgress({ agentId, message, tasks, replies, invocations: [...byMessage.values()].flat() }),
        [agentId, message, tasks, replies, byMessage],
    )
    const name = memberNames.get(agentId) ?? 'The agent'
    if (!parsed) return null
    const current = progress.kind === 'working' || progress.kind === 'needs' ? progress.current : null

    return (
        <section aria-label="Huddle tasks" style={huddleAccent(agentId)} className="huddle-agent mt-2 max-w-[560px] rounded-[22px] bg-card px-[18px] pb-2 pt-5 text-foreground shadow-[inset_0_0_0_1px_var(--border)]">
            <div className="flex items-start gap-3.5">
                <HuddleOrb
                    id={agentId}
                    name={name}
                    mode={progress.kind === 'working' ? 'thinking' : progress.kind === 'done' || progress.kind === 'needs' ? 'listening' : 'idle'}
                    live={progress.kind === 'working'}
                    className={cn('-my-3 -ml-3 -mr-2 w-[76px] shrink-0 transition-[filter] duration-500', (progress.kind === 'queued' || progress.kind === 'ended') && 'brightness-75 saturate-[.35]')}
                />
                <Heading progress={progress} name={name} tasks={tasks} />
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <button type="button" aria-label="Task options" className="-mr-2 -mt-2 grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground">
                            <MoreHorizontal className="size-4" />
                        </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setRaw(!raw)}>{raw ? 'Hide' : 'Show'} the message {name} got</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
            <Act orgId={orgId} message={message} progress={progress} agent={{ id: agentId, name }} tasks={tasks} />

            <div className="mt-4 flex gap-1" role="img" aria-label={`${tasks.filter((t) => t.done).length} of ${tasks.length} done`}>
                {tasks.map((t) => {
                    const on = t.n === current
                    return (
                        <span key={t.n} className={cn('relative h-1 flex-1 overflow-hidden rounded-full transition-colors duration-500', t.done ? 'bg-[var(--huddle-accent)]' : on && progress.kind === 'needs' ? 'bg-amber-400' : on ? 'bg-[color-mix(in_oklab,var(--huddle-accent)_32%,transparent)]' : 'bg-foreground/10')}>
                            {on && progress.kind === 'working' && !t.done && <span className="huddle-seg absolute inset-y-0 left-0 w-2/5 rounded-full bg-[var(--huddle-accent)]" />}
                        </span>
                    )
                })}
            </div>
            <ul className="mt-2.5">
                {tasks.map((t) => (
                    <Row key={t.n} task={t} on={t.n === current} needs={progress.kind === 'needs'} open={open === t.n} onToggle={() => setOpen(open === t.n ? null : t.n)} />
                ))}
            </ul>
            <AddTask orgId={orgId} message={message} agent={{ id: agentId, name }} next={Math.max(0, ...tasks.map((t) => t.n)) + 1} />
            {raw && <div className="mb-3 mt-1 border-t pt-3 text-[13px] text-muted-foreground"><SpaceMarkdown body={message.body} /></div>}
        </section>
    )
}

/** Who, what and where it is up to. */
function Heading({ progress, name, tasks }: { progress: HuddleProgress; name: string; tasks: readonly HuddleTaskStatus[] }) {
    const done = tasks.filter((t) => t.done).length
    const on = (n: number | null) => (n === null ? null : tasks.find((t) => t.n === n) ?? null)
    const count = `${done} of ${tasks.length} done`
    let small = count
    let title: string
    let sub: ReactNode = null
    switch (progress.kind) {
        case 'working': {
            const task = on(progress.current)
            // On the tasks it goes in order, so the first one left is the one it is on.
            small = task ? `${name} is on ${task.n} of ${tasks.length}` : `${name} is working`
            title = task?.title ?? count
            sub = progress.activity ? doingLine(progress.activity) : 'Working on it'
            break
        }
        case 'needs':
            title = progress.approval ? `${name} needs your OK` : `${name} needs you`
            sub = progress.approval?.title ?? (progress.activity ? doingLine(progress.activity) : 'Reply in the thread')
            break
        case 'queued':
            small = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`
            title = `Waiting for ${name}`
            sub = progress.next ? 'It gets to these next.' : 'It hasn’t picked these up yet.'
            break
        case 'done':
            small = progress.at ? `Finished ${formatFeedTime(progress.at)}` : `Finished by ${name}`
            title = allDone(tasks.length)
            sub = madeOf(tasks)
            break
        case 'failed':
            title = `${name} couldn’t finish`
            sub = progress.error ?? null
            break
        default:
            title = progress.stopped ? 'Stopped' : done > 0 ? `${tasks.length - done} left` : `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} for ${name}`
            small = progress.stopped || done > 0 ? count : 'Not done yet'
    }
    return (
        <div className="min-w-0 flex-1" role="status">
            <p className="text-[13px] leading-[18px] text-muted-foreground">{small}</p>
            <h3 className="mt-px line-clamp-2 break-words text-lg font-semibold leading-[23px] tracking-[-0.02em]">{title}</h3>
            {sub && <p className="mt-0.5 line-clamp-2 break-words text-[13px] leading-[18px] text-muted-foreground">{sub}</p>}
        </div>
    )
}

const PILL = 'flex h-10 items-center justify-center gap-2 rounded-full px-5 text-sm transition-opacity hover:opacity-80 disabled:opacity-50'

/** What there is to do about it: decide, stop, or have it carry on. */
function Act({ orgId, message, progress, agent, tasks }: { orgId: string; message: spaces.Message; progress: HuddleProgress; agent: { id: string; name: string }; tasks: readonly HuddleTaskStatus[] }) {
    const { writable } = useSpaceAccess()
    const invocation = 'invocation' in progress ? progress.invocation : undefined
    const act = useInvocationAct(invocation ? [invocation] : [])(invocation ?? NONE)
    const { shown, busy, decide } = useApprovalDecision(progress.kind === 'needs' ? progress.approval : undefined, orgId)
    const [posting, setPosting] = useState(false)

    const carryOn = async () => {
        setPosting(true)
        try {
            const res = await invokeSpace('spaces:postMessage', {
                orgId, spaceId: message.spaceId, threadRoot: message.threadRoot,
                body: huddleCarryOnBody(agent, tasks.filter((t) => !t.done)),
            })
            noteInvocations(orgId, message.spaceId, res.invocations)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not send it', 'error')
        } finally {
            setPosting(false)
        }
    }

    // A super agent's request is its owner's, and has a card of its own in the thread.
    if (shown && shown.state === 'open' && !shown.action) {
        const allow = shown.choices.find((c) => c !== 'deny')
        return (
            <div className="mt-4">
                {shown.detail.trim() && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-foreground/5 px-3.5 py-3 font-mono text-[13px] leading-[18px]">{shown.detail}</pre>}
                <div className="mt-3 flex gap-2">
                    {allow && (
                        <button type="button" disabled={busy !== null} onClick={() => void decide(allow)} className={cn(PILL, 'flex-1 bg-foreground font-semibold text-background')}>
                            {busy === allow && <Loader2 className="size-3.5 animate-spin" />}{allow === 'allow_once' ? 'Allow once' : 'Allow'}
                        </button>
                    )}
                    {shown.choices.includes('deny') && (
                        <button type="button" disabled={busy !== null} onClick={() => void decide('deny')} className={cn(PILL, 'flex-1 bg-foreground/10 font-medium')}>
                            {busy === 'deny' && <Loader2 className="size-3.5 animate-spin" />}Deny
                        </button>
                    )}
                </div>
            </div>
        )
    }
    if ((progress.kind === 'failed' || progress.kind === 'ended') && writable && message.threadRoot !== undefined) {
        return (
            <div className="mt-4 flex">
                <button type="button" disabled={posting} onClick={() => void carryOn()} className={cn(PILL, 'bg-foreground/10 font-medium')}>
                    {posting && <Loader2 className="size-3.5 animate-spin" />}{progress.kind === 'failed' ? 'Try again' : 'Carry on'}
                </button>
            </div>
        )
    }
    const link = invocation?.link
    if (!act && !link) return null
    return (
        <div className="mt-1 flex items-center gap-4 pl-[70px] text-[13px] font-medium">
            {act && <button type="button" disabled={act.disabled} onClick={act.run} className="h-8 transition-opacity hover:opacity-70 disabled:opacity-50">{act.label}</button>}
            {link && <button type="button" onClick={() => window.open(link)} className="flex h-8 items-center gap-0.5 transition-opacity hover:opacity-70">Open run <ArrowUpRight className="size-3" /></button>}
        </div>
    )
}

function Row({ task, on, needs, open, onToggle }: { task: HuddleTaskStatus; on: boolean; needs: boolean; open: boolean; onToggle: () => void }) {
    const more = [task.detail, task.quote && `“${task.quote}”`].filter(Boolean)
    return (
        <li data-testid="huddle-task-status" data-done={task.done || undefined}>
            <div className="flex min-h-11 items-center gap-3">
                {task.done ? (
                    <span role="img" aria-label="Done" className="grid size-[22px] shrink-0 place-items-center rounded-full bg-[var(--huddle-accent)] text-[var(--huddle-accent-ink)]"><Check className="size-3.5" strokeWidth={3.2} /></span>
                ) : (
                    <span aria-hidden="true" className={cn('grid size-[22px] shrink-0 place-items-center rounded-full text-xs font-semibold', on && needs ? 'bg-amber-400/20 text-amber-600 dark:text-amber-400' : on ? 'bg-[color-mix(in_oklab,var(--huddle-accent)_20%,transparent)] text-[var(--huddle-accent)]' : 'bg-foreground/[.08] text-muted-foreground')}>{task.n}</span>
                )}
                <button
                    type="button"
                    onClick={onToggle}
                    disabled={more.length === 0}
                    aria-expanded={more.length > 0 ? open : undefined}
                    className={cn('min-w-0 flex-1 py-2 text-left text-[15px] leading-5', on && 'font-medium', !task.done && !on && 'text-muted-foreground')}
                >
                    {task.title}
                </button>
                {task.done && task.link
                    ? <a href={task.link} target="_blank" rel="noreferrer" className="flex shrink-0 items-center gap-0.5 text-[13px] font-medium transition-opacity hover:opacity-70">{linkLabel(task.link)}<ArrowUpRight className="size-3" strokeWidth={2.2} /></a>
                    : <span className="shrink-0 text-[13px] text-muted-foreground">{task.kind === 'pr' ? 'PR' : 'Issue'}</span>}
            </div>
            {open && more.length > 0 && <div className="-mt-1 mb-2.5 ml-[34px] flex flex-col gap-1 text-[13px] leading-[18px] text-muted-foreground">{more.map((m) => <p key={m} className="break-words">{m}</p>)}</div>}
        </li>
    )
}

/** One more for the list: posted in the thread for the agent, which takes it after the ones it has. */
function AddTask({ orgId, message, agent, next }: { orgId: string; message: spaces.Message; agent: { id: string; name: string }; next: number }) {
    const { writable } = useSpaceAccess()
    const [title, setTitle] = useState('')
    const [kind, setKind] = useState<'pr' | 'issue'>('pr')
    const [posting, setPosting] = useState(false)
    if (!writable || message.threadRoot === undefined) return null

    const add = async () => {
        if (!title.trim() || posting) return
        setPosting(true)
        try {
            const res = await invokeSpace('spaces:postMessage', {
                orgId, spaceId: message.spaceId, threadRoot: message.threadRoot,
                body: huddleMoreBody(agent, { n: next, kind, title }),
            })
            noteInvocations(orgId, message.spaceId, res.invocations)
            setTitle('')
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not add it', 'error')
        } finally {
            setPosting(false)
        }
    }

    return (
        <form className="mb-1 flex min-h-11 items-center gap-3" onSubmit={(e) => { e.preventDefault(); void add() }}>
            <span className="grid size-[22px] shrink-0 place-items-center text-muted-foreground" aria-hidden="true">
                {posting ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" strokeWidth={2.2} />}
            </span>
            <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                disabled={posting}
                maxLength={200}
                placeholder="Add a task"
                aria-label={`Add a task for ${agent.name}`}
                className="min-w-0 flex-1 bg-transparent py-2 text-[15px] leading-5 outline-none placeholder:text-muted-foreground"
            />
            {title.trim() && (
                <>
                    <button type="button" onClick={() => setKind(kind === 'pr' ? 'issue' : 'pr')} aria-label={`Kind: ${kind === 'pr' ? 'PR' : 'Issue'}`} title={`Switch to ${kind === 'pr' ? 'an issue' : 'a PR'}`} className="h-[26px] shrink-0 rounded-full bg-foreground/10 px-2.5 text-xs transition-opacity hover:opacity-75">
                        {kind === 'pr' ? 'PR' : 'Issue'}
                    </button>
                    <button type="submit" disabled={posting} className="h-9 shrink-0 text-[13px] font-semibold transition-opacity hover:opacity-70">Add</button>
                </>
            )}
        </form>
    )
}

/** A message that added a task, as one quiet line; it opens the message. */
export function HuddleMoreLine({ message, title, name, onOpen }: { message: spaces.Message; title: string; name: string; onOpen: () => void }) {
    return (
        <div data-mid={message.id} className="py-1.5 pl-5 pr-5">
            <button type="button" onClick={onOpen} title="Show the message" className="flex w-full items-center gap-2.5 text-left text-[13px] leading-[18px] text-muted-foreground transition-colors hover:text-foreground">
                <Plus className="mx-[11px] size-3.5 shrink-0" strokeWidth={2.4} />
                <span className="min-w-0 flex-1 truncate">{name} added <span className="text-foreground">{title}</span></span>
                <span className="shrink-0">{formatFeedTime(message.postedAt)}</span>
            </button>
            <div className="pl-12"><InvocationLines messageId={message.id} /></div>
        </div>
    )
}

/** The agent's "Done" reply as one quiet line, so the conversation stands out; it opens the reply. */
export function HuddleDoneLine({ message, titles, name, onOpen }: { message: spaces.Message; titles: readonly string[]; name: string; onOpen: () => void }) {
    return (
        <div data-mid={message.id} className="px-5 py-1.5" style={huddleAccent(message.author.memberId)}>
            <button type="button" onClick={onOpen} title="Show the reply" className="huddle-agent flex w-full items-center gap-2.5 text-left text-[13px] leading-[18px] text-muted-foreground transition-colors hover:text-foreground">
                <Check className="mx-[11px] size-3.5 shrink-0 text-[var(--huddle-accent)]" strokeWidth={3} />
                <span className="min-w-0 flex-1 truncate">{name} finished <span className="text-foreground">{titles.join(', ')}</span></span>
                <span className="shrink-0">{formatFeedTime(message.postedAt)}</span>
            </button>
        </div>
    )
}

/** Stands in where there is no run to act on; nobody can end a finished one. */
const NONE = { id: '', state: 'done', agentId: '', trigger: { messageId: '', authorId: '', body: '' }, conversation: { spaceId: '', threadRootId: '' } } as unknown as spaces.Invocation
