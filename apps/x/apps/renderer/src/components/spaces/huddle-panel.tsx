import { useState } from 'react'
import { Plus, X as XIcon } from 'lucide-react'
import type { HuddleLiveTask, HuddleTask } from '@x/shared/dist/huddle.js'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { KindPill } from '@/components/spaces/huddle-parts'
import type { HuddleQuestionThread } from '@/lib/huddle-ask'
import { cn } from '@/lib/utils'

// The call's task list (2026-11-30, the user: "better transparency on agent
// actions and tasks added"), changed by hand as well as by voice. Only tasks
// since 2026-12-01 (the user: the sheet that mixed tasks, checks and answers
// "seems unintuitive"): checks are on the call itself, and answers are in the
// conversation. Nothing here starts work.

/** A question out with the agent. */
/** `agentName`: who it went to, in a call with the manager (exp/huddle-manager). */
export type HuddleCheckView = { id: string; question: string; askedAt: number; doing?: string; thread?: HuddleQuestionThread; agentName?: string }

/** A question that is no longer out: answered, failed, or stopped. */
export type HuddleAnswered = {
    id: string
    question: string
    state: 'answered' | 'failed' | 'stopped'
    /** The answer, or why there is none. */
    text: string
    /** Who answered, in a call with the manager. */
    agentName?: string
    thread?: HuddleQuestionThread
}

export type HuddleTaskPatch = Partial<Pick<HuddleTask, 'kind' | 'title' | 'detail'>>

export type HuddleTaskActions = {
    onEdit: (taskId: string, patch: HuddleTaskPatch) => void
    onRemove: (taskId: string) => void
    onPutBack: (taskId: string) => void
    onAdd: (title: string) => void
}

export function HuddleTaskList({ tasks, dropped, onEdit, onRemove, onPutBack, onAdd, className }: HuddleTaskActions & {
    tasks: readonly HuddleLiveTask[]
    dropped: readonly HuddleLiveTask[]
    className?: string
}) {
    const [newTask, setNewTask] = useState('')
    const add = () => {
        const title = newTask.trim()
        if (!title) return
        onAdd(title)
        setNewTask('')
    }
    return (
        <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {tasks.map((t, i) => <TaskRow key={t.id} n={i + 1} task={t} onEdit={(patch) => onEdit(t.id, patch)} onRemove={() => onRemove(t.id)} />)}
                {dropped.map((t) => (
                    <div key={t.id} className="flex items-center gap-3 border-t text-sm text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate" title={t.title}>Removed “{t.title}”</span>
                        <Button type="button" variant="ghost" size="sm" onClick={() => onPutBack(t.id)} aria-label={`Put back: ${t.title}`} className="shrink-0">
                            Undo
                        </Button>
                    </div>
                ))}
                <label className="flex h-12 shrink-0 cursor-text items-center gap-2.5 border-t text-muted-foreground">
                    <Plus className="size-4 shrink-0" />
                    <Input
                        variant="bare"
                        value={newTask}
                        onChange={(e) => setNewTask(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
                        placeholder="Add a task"
                        aria-label="Add a task"
                        className="min-w-0 flex-1 text-base"
                    />
                </label>
            </div>
            <p className="shrink-0 pb-3.5 pt-2.5 text-sm text-muted-foreground">You approve these after the call.</p>
        </div>
    )
}

function TaskRow({ n, task, onEdit, onRemove }: { n: number; task: HuddleLiveTask; onEdit: (patch: HuddleTaskPatch) => void; onRemove: () => void }) {
    // An emptied title goes back to what it was when the person leaves it.
    const [was, setWas] = useState(task.title)
    return (
        <div data-testid="huddle-live-task" className="flex shrink-0 items-start gap-2 border-t py-3">
            <div className="min-w-0 flex-1">
                <Textarea
                    variant="inline"
                    size="xs"
                    value={task.title}
                    rows={1}
                    onFocus={() => setWas(task.title)}
                    onChange={(e) => onEdit({ title: e.target.value.replace(/\n/g, ' ') })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
                    onBlur={() => { if (!task.title.trim()) onEdit({ title: was }) }}
                    aria-label={`Task ${n} title`}
                    className="field-sizing-content -mx-1.5 w-[calc(100%+0.75rem)] resize-none text-base font-medium leading-5"
                />
                <p className="mt-0.5 line-clamp-2 text-sm leading-[18px] text-muted-foreground">{task.detail || (task.quote ? `“${task.quote}”` : 'Added by you')}</p>
            </div>
            <KindPill n={n} kind={task.kind} onChange={(kind) => onEdit({ kind })} />
            <IconButton
                type="button"
                round
                onClick={onRemove}
                label={`Remove task ${n}`}
                tooltip="Remove"
                className="-mr-1.5"
            >
                <XIcon className="size-3.5" />
            </IconButton>
        </div>
    )
}
