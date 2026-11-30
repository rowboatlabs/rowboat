import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, CircleAlert, CircleSlash, Loader2, Plus, Undo2, X as XIcon } from 'lucide-react'
import type { HuddleLiveTask, HuddleTask } from '@x/shared/dist/huddle.js'
import { Segmented } from '@/components/spaces/atoms'
import type { HuddleQuestionThread } from '@/lib/huddle-ask'
import { cn } from '@/lib/utils'

// The call's panel (2026-11-30, the user: "better transparency on agent
// actions and tasks added"): what the agent is doing now, with a way to stop
// it; the task list, changed by hand as well as by voice; and what it has
// answered, with the thread it answered in. Nothing here starts work.

/** A question out with the agent. */
export type HuddleCheckView = { id: string; question: string; askedAt: number; doing?: string; thread?: HuddleQuestionThread }

/** A question that is no longer out: answered, failed, or stopped. */
export type HuddleAnswered = {
    id: string
    question: string
    state: 'answered' | 'failed' | 'stopped'
    /** The answer, or why there is none. */
    text: string
    /** Said in the call, or handed to the talker to say. */
    told: boolean
    thread?: HuddleQuestionThread
}

type TaskPatch = Partial<Pick<HuddleTask, 'kind' | 'title' | 'detail'>>

export function HuddlePanel({ agentName, checks, tasks, dropped, answered, onStop, onEdit, onRemove, onPutBack, onAdd, onOpenThread }: {
    agentName: string
    checks: readonly HuddleCheckView[]
    tasks: readonly HuddleLiveTask[]
    dropped: readonly HuddleLiveTask[]
    answered: readonly HuddleAnswered[]
    onStop: (questionId: string) => void
    onEdit: (taskId: string, patch: TaskPatch) => void
    onRemove: (taskId: string) => void
    onPutBack: (taskId: string) => void
    onAdd: (title: string) => void
    onOpenThread: (thread: HuddleQuestionThread) => void
}) {
    const [newTask, setNewTask] = useState('')
    const add = () => {
        const title = newTask.trim()
        if (!title) return
        onAdd(title)
        setNewTask('')
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 pb-5 pt-3">
            {checks.length > 0 && (
                <Section title="Doing now">
                    {checks.map((c) => (
                        <div key={c.id} role="status" aria-label={`Checking: ${c.question}`} className="flex items-start gap-2.5 rounded-xl border bg-card p-3">
                            <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[13px] leading-snug">{c.question}</p>
                                <p className="mt-1 flex gap-1.5 text-xs text-muted-foreground">
                                    <span className="truncate" title={c.doing}>{c.doing ?? `Asked ${agentName}`}</span>
                                    <span className="shrink-0 tabular-nums">· <Since at={c.askedAt} /></span>
                                </p>
                                {c.thread && <ThreadLink thread={c.thread} onOpen={onOpenThread} />}
                            </div>
                            <button
                                type="button"
                                onClick={() => onStop(c.id)}
                                aria-label={`Stop checking: ${c.question}`}
                                className="shrink-0 rounded-md border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground"
                            >
                                Stop
                            </button>
                        </div>
                    ))}
                </Section>
            )}

            <Section title="Tasks so far" note={tasks.length > 0 ? 'Nothing starts until you approve them' : undefined}>
                {tasks.length === 0 && <p className="text-[13px] leading-relaxed text-muted-foreground">None yet. Ask {agentName} for something, or add one here.</p>}
                {tasks.map((t, i) => <TaskRow key={t.id} n={i + 1} task={t} onEdit={(patch) => onEdit(t.id, patch)} onRemove={() => onRemove(t.id)} />)}
                <label className="flex items-center gap-2 rounded-xl border border-dashed px-3 transition-colors focus-within:border-foreground/40">
                    <Plus className="size-3.5 shrink-0 text-muted-foreground" />
                    <input
                        value={newTask}
                        onChange={(e) => setNewTask(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
                        placeholder="Add a task"
                        aria-label="Add a task"
                        className="h-9 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
                    />
                </label>
                {dropped.map((t) => (
                    <div key={t.id} className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate line-through" title={t.title}>{t.title}</span>
                        <button type="button" onClick={() => onPutBack(t.id)} aria-label={`Put back: ${t.title}`} className="flex shrink-0 items-center gap-1 transition-colors hover:text-foreground">
                            <Undo2 className="size-3" /> Put back
                        </button>
                    </div>
                ))}
            </Section>

            {answered.length > 0 && (
                <Section title="Answered">
                    {[...answered].reverse().map((a) => <AnswerRow key={a.id} answer={a} onOpenThread={onOpenThread} />)}
                </Section>
            )}
        </div>
    )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
    return (
        <section aria-label={title} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
                <h2 className="shrink-0 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{title}</h2>
                {note && <span className="truncate text-[11px] text-muted-foreground">{note}</span>}
            </div>
            {children}
        </section>
    )
}

function TaskRow({ n, task, onEdit, onRemove }: { n: number; task: HuddleLiveTask; onEdit: (patch: TaskPatch) => void; onRemove: () => void }) {
    // An emptied title goes back to what it was when the person leaves it.
    const [was, setWas] = useState(task.title)
    return (
        <div data-testid="huddle-live-task" className="flex flex-col gap-1 rounded-xl border bg-card p-3">
            <div className="flex items-center gap-1">
                <input
                    value={task.title}
                    title={task.title}
                    onFocus={() => setWas(task.title)}
                    onChange={(e) => onEdit({ title: e.target.value })}
                    onBlur={() => { if (!task.title.trim()) onEdit({ title: was }) }}
                    aria-label={`Task ${n} title`}
                    className="min-w-0 flex-1 text-ellipsis rounded-sm bg-transparent text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                />
                <button
                    type="button"
                    onClick={onRemove}
                    aria-label={`Remove task ${n}`}
                    title="Remove"
                    className="-mr-1 grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <XIcon className="size-3.5" />
                </button>
            </div>
            {task.detail && <p className="text-xs leading-relaxed text-muted-foreground">{task.detail}</p>}
            <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 truncate text-xs italic text-muted-foreground" title={task.quote}>{task.quote ? `“${task.quote}”` : 'Added by you'}</p>
                <div role="group" aria-label={`Task ${n} kind`} className="shrink-0">
                    <Segmented size="sm" value={task.kind} options={[{ value: 'pr', label: 'PR' }, { value: 'issue', label: 'Issue' }]} onChange={(kind) => onEdit({ kind })} />
                </div>
            </div>
        </div>
    )
}

const ANSWER_ICONS = { answered: Check, failed: CircleAlert, stopped: CircleSlash } as const
const LONG_CHARS = 180

function AnswerRow({ answer, onOpenThread }: { answer: HuddleAnswered; onOpenThread: (thread: HuddleQuestionThread) => void }) {
    const [open, setOpen] = useState(false)
    const Icon = ANSWER_ICONS[answer.state]
    const long = answer.text.length > LONG_CHARS || answer.text.includes('\n')
    return (
        <div data-testid="huddle-answer" className="flex items-start gap-2.5 rounded-xl border bg-card p-3">
            <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium leading-snug">{answer.question}</p>
                <p className={cn('mt-1 whitespace-pre-line break-words text-xs leading-relaxed text-muted-foreground', long && !open && 'line-clamp-3')}>{answer.text}</p>
                <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                    {long && <button type="button" onClick={() => setOpen(!open)} className="mt-1 transition-colors hover:text-foreground">{open ? 'Show less' : 'Show more'}</button>}
                    {answer.thread && <ThreadLink thread={answer.thread} onOpen={onOpenThread} />}
                    {!answer.told && <span className="mt-1">Told at the next pause</span>}
                </div>
            </div>
        </div>
    )
}

function ThreadLink({ thread, onOpen }: { thread: HuddleQuestionThread; onOpen: (thread: HuddleQuestionThread) => void }) {
    return (
        <button type="button" onClick={() => onOpen(thread)} title="Opens in the main window; the call goes on" className="mt-1 flex items-center gap-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
            Open thread <ArrowUpRight className="size-3" />
        </button>
    )
}

/** How long ago, counting up. */
function Since({ at }: { at: number }) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    const s = Math.max(0, Math.round((now - at) / 1000))
    return <>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</>
}
