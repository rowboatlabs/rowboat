import { ListTodo } from 'lucide-react'
import type { spaces } from '@x/shared'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { useSpaceNav } from '@/components/spaces/space-nav'
import { TASK_STATUS_LABEL, createTask, useSpaceTasks, useTaskRefs, type TaskDraft } from '@/lib/spaces-tasks'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// A task made from the conversation (2026-12-05, spaces-ux plans/message-to-task.md):
// the message's ⋯ menu, its right-click menu and /task all open the Tasks
// tab's own dialog here, filled in, with the thread the task belongs to.
// The task's card then lands in that thread, so whoever asked sees it taken
// and finished where they asked.

/** What the dialog opens with: the fields, and the thread the task joins. */
export type MessageTaskSeed = Partial<TaskDraft> & { threadRoot?: string }

export function MessageTaskDialog({ orgId, space, spaceLabel, members, selfMemberId, seed, onClose }: {
    orgId: string
    space: Pick<spaces.Space, 'id'>
    /** "#launch", or "this conversation" in a DM. */
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    seed: MessageTaskSeed
    onClose: () => void
}) {
    const tasks = useSpaceTasks(orgId, space.id)
    const refs = useTaskRefs(orgId)
    const { threadRoot, ...initial } = seed
    const create = async (draft: TaskDraft) => {
        const written = await createTask(orgId, space.id, { ...draft, ...(threadRoot ? { threadRoot } : {}) })
        // Harbor posts the card only when it tells someone (an assignee or reviewer other than you).
        toast(!written.message ? 'Task created' : threadRoot ? 'Task created · posted in the thread' : `Task created · posted in ${spaceLabel}`, 'success')
    }
    return (
        <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId}
            tasks={tasks} refs={refs} initial={initial} onClose={onClose} onCreate={create} />
    )
}

/**
 * The tasks a thread carries, on its root message: title and where it
 * stands, live from the task store, and a click opens the task. The way
 * back from the conversation to the work it asked for.
 */
export function MessageTaskChips({ tasks }: { tasks: readonly spaces.Task[] }) {
    const nav = useSpaceNav()
    if (tasks.length === 0) return null
    return (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-message-tasks>
            {tasks.map((task) => {
                const finished = task.status === 'done' || task.status === 'cancelled'
                return (
                    <button
                        key={task.id}
                        type="button"
                        title="Open the task"
                        disabled={!nav?.onOpenTask}
                        onClick={() => nav?.onOpenTask?.(task.id)}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-accent/50 disabled:cursor-default"
                    >
                        <ListTodo className="size-3 shrink-0 text-muted-foreground" />
                        <span className={cn('truncate', finished && 'text-muted-foreground line-through')}>{task.title}</span>
                        <span className="shrink-0 text-muted-foreground">· {TASK_STATUS_LABEL[task.status]}</span>
                    </button>
                )
            })}
        </div>
    )
}
