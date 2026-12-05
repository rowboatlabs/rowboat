import { useCallback, useEffect, useMemo, useState } from 'react'
import type { spaces } from '@x/shared'
import { messageUrl } from '@x/shared/dist/spaces.js'
import { MessageTaskDialog, type MessageTaskSeed } from '@/components/spaces/message-task'
import { useSpaceMembers } from '@/hooks/use-space-members'
import { taskDraftFromMessage, taskSeedFromCommand, tasksByThread, tasksOnRoot } from '@/lib/spaces-message-task'
import { loadSpaceTasks, useSpaceTasks } from '@/lib/spaces-tasks'

/**
 * Everything a pane (the stream, a thread) needs to make tasks from its
 * messages: the menu handler, the /task command, the dialog to render, and
 * the chips each root carries. One place, so the stream and the thread pane
 * cannot drift apart the way their other slash commands have.
 */
export function useMessageTasks({ orgId, orgAddress, space, selfMemberId, memberNames, spaceNames, writable, threadRoot }: {
    orgId: string
    orgAddress: string
    space: Pick<spaces.Space, 'id' | 'name' | 'kind'>
    selfMemberId: string | undefined
    memberNames: ReadonlyMap<string, string>
    spaceNames?: ReadonlyMap<string, string>
    writable: boolean
    /** In a thread pane: the thread /task adds to. */
    threadRoot?: string
}) {
    const members = useSpaceMembers(orgId, space.id)
    const tasks = useSpaceTasks(orgId, space.id)
    const [seed, setSeed] = useState<MessageTaskSeed | null>(null)
    // The stream's chips need the space's tasks without the Tasks tab having
    // been opened; live task events keep them current after this one read.
    useEffect(() => {
        loadSpaceTasks(orgId, space.id).catch(() => { /* chips are a convenience: no tasks, no chips */ })
    }, [orgId, space.id])
    const byThread = useMemo(() => tasksByThread(tasks), [tasks])
    const memberIds = useMemo(() => new Set(members.map((m) => m.id)), [members])
    const spaceLabel = space.kind === 'direct' ? 'this conversation' : `#${space.name}`

    const makeTaskFrom = useCallback((message: spaces.Message) => {
        setSeed(taskDraftFromMessage(message, {
            memberNames, spaceNames, selfMemberId,
            isMember: (id) => memberIds.has(id),
            link: messageUrl(orgAddress, space.id, message.id),
        }))
    }, [memberNames, spaceNames, selfMemberId, memberIds, orgAddress, space.id])

    const taskCommand = {
        name: 'task',
        args: '[title]',
        argsOptional: true,
        hint: threadRoot ? 'Make a task in this thread' : 'Make a task in this space',
        run: (args: string) => setSeed(taskSeedFromCommand(args, threadRoot)),
    }

    const dialog = writable && seed ? (
        <MessageTaskDialog orgId={orgId} space={space} spaceLabel={spaceLabel} members={members}
            selfMemberId={selfMemberId} seed={seed} onClose={() => setSeed(null)} />
    ) : null

    const tasksFor = (root: Pick<spaces.Message, 'id' | 'task' | 'threadRoot'>): readonly spaces.Task[] | undefined => {
        if (root.threadRoot) return undefined
        const list = byThread.get(root.id)
        if (!list) return undefined
        if (!root.task) return list
        // A task's own card already shows it; a fresh empty list each render would also defeat the row's memo.
        const others = tasksOnRoot(list, root)
        return others.length > 0 ? others : undefined
    }

    return { makeTaskFrom: writable ? makeTaskFrom : undefined, taskCommand, dialog, tasksFor }
}
