import type { HuddleSummary, HuddleTask, HuddleTeamMember } from '@x/shared/dist/huddle.js'
import { postHuddle as post, type HuddleAgent } from '@x/spaces-client/dist/huddle-post.js'
import { ipcHuddleSpaces } from '@/lib/huddle-spaces'
import { ingestStreamMessage } from '@/hooks/use-space-chat'
import { noteInvocations } from '@/hooks/use-space-invocations'
import { noteThread } from '@/lib/spaces-read-state'
import { refreshMyThreads } from '@/lib/spaces-my-threads'

// Huddles phase 1 (2026-11-24, docs/huddles.md): the hand-off. What is posted
// is spaces-client's huddle-post.ts since 2026-12-12, shared with the phone;
// this posts it through the desktop's IPC and notes it in the window's stores.

export { byAgent, huddleCarryOnBody, huddleMoreBody, huddleRootBody, huddleSessionTitle, huddleTasksBody, type HuddleAgent } from '@x/spaces-client/dist/huddle-post.js'

/** Posts the Session root and, when there are tasks, the reply that hands them to the agent. Returns the root's id. */
export async function postHuddle(input: {
    orgId: string
    spaceId: string
    agent: HuddleAgent
    summary: HuddleSummary
    tasks: HuddleTask[]
    /** With the manager (exp/huddle-manager): each agent gets its own tasks, in its own reply. */
    team?: readonly HuddleTeamMember[]
}): Promise<string> {
    const { orgId, spaceId } = input
    const { root, replies } = await post(ipcHuddleSpaces(orgId), input)
    ingestStreamMessage(orgId, spaceId, root)
    void refreshMyThreads(orgId)
    for (const reply of replies) {
        noteInvocations(orgId, spaceId, reply.invocations)
        noteThread(orgId, spaceId, root.id, { following: true, readOffset: reply.message.offset, lastReplyOffset: reply.message.offset })
    }
    return root.id
}
