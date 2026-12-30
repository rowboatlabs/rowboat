import { useEffect, useMemo, useState } from 'react'
import type { spaces } from '@x/shared'
import { TextButton } from '@/components/kit/button'
import { toast } from '@/components/kit/toast'
import { NewTaskDialog } from '@/components/spaces/task-dialog'
import { taskFromMessage } from '@/lib/spaces-task-from-message'
import { createTask, loadSpaceTasks, useSpaceTasks, useTaskRefs, type TaskDraft } from '@/lib/spaces-tasks'

// Create task, from a message's menu (2026-12-30, "paperclip ai agent roles
// discussion" in rowboat): the New task dialog, opened with what the message
// says and linked back to it. A mention alone stays a conversation; only this
// makes work of it. A message that already has a task says so, and another is
// still allowed: one message can ask for two things.

const list = (names: readonly string[]) => new Intl.ListFormat(undefined, { type: 'conjunction' }).format(names)

export function MessageTaskDialog({ orgId, spaceId, spaceLabel, message, members, roster, names, selfMemberId, onOpenTask, onClose }: {
    orgId: string
    spaceId: string
    spaceLabel: string
    message: spaces.Message
    members: readonly spaces.Member[]
    roster: readonly spaces.Member[]
    names: ReadonlyMap<string, string>
    selfMemberId: string | undefined
    onOpenTask: (taskId: string) => void
    onClose: () => void
}) {
    const tasks = useSpaceTasks(orgId, spaceId)
    const refs = useTaskRefs(orgId)
    // Read as it stood when the dialog opened: someone leaving meanwhile is Harbor's to refuse, never a silent change of who it is for.
    const [from] = useState(() => taskFromMessage(message, { members, roster, selfMemberId, names }))
    // The pickers and "already has a task" need the space's tasks; without them the dialog still works.
    useEffect(() => { loadSpaceTasks(orgId, spaceId).catch(() => undefined) }, [orgId, spaceId])
    const already = useMemo(() => tasks.filter((t) => t.source === message.id), [tasks, message.id])

    const create = async (draft: TaskDraft) => {
        const { task } = await createTask(orgId, spaceId, draft)
        toast.success('Task created', { action: { label: 'Open', onClick: () => onOpenTask(task.id) } })
    }
    const choose = from.agents.length > 1
    return (
        <NewTaskDialog orgId={orgId} spaceLabel={spaceLabel} members={members} selfMemberId={selfMemberId} tasks={tasks} refs={refs}
            initial={from.initial} needsAssignee={choose || (from.gone.length > 0 && from.agents.length === 0)} onClose={onClose} onCreate={create}
            notice={<>
                {already.length > 0 && (
                    <p>This message already has {already.length === 1 ? 'a task' : `${already.length} tasks`}:{' '}
                        {already.map((task, i) => <span key={task.id}>{i > 0 && ', '}<TextButton type="button" variant="link" onClick={() => { onClose(); onOpenTask(task.id) }}>{task.title}</TextButton></span>)}
                    </p>
                )}
                {from.gone.length > 0 && <p>{list(from.gone)} {from.gone.length === 1 ? 'is' : 'are'} no longer in this space.{from.agents.length === 0 && ' Choose someone else.'}</p>}
                {choose && <p>This message mentions {list(from.agents.map((a) => a.displayName))}. Choose who the task is for.</p>}
            </>} />
    )
}
