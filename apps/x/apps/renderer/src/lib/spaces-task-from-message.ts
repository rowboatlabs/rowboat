import { spaces } from '@x/shared'
import type { TaskDraft } from '@/lib/spaces-tasks'
import { isOthersPersonalAgent } from '@/lib/spaces-direct'

// A task made from a message (2026-12-30, "paperclip ai agent roles
// discussion" in rowboat): what the New task dialog opens with. Who it is for
// is read from the mention's member id, never from the name shown, so a
// namesake is never picked; with two agents mentioned, or none, the person
// chooses. The draft takes the message's first line of words and nothing it
// carries: no files, images or links' addresses, and a secret is not in the body.

const TITLE_MAX = 120

export interface TaskFromMessage {
    initial: Partial<TaskDraft>
    /** The agents it mentions who can be given the task: more than one is a choice to make. */
    agents: spaces.Member[]
    /** The names of agents it mentions who are no longer in this space. */
    gone: string[]
}

function titleOf(body: string, names: ReadonlyMap<string, string>, agents: ReadonlySet<string>): string {
    // The agents asked are the assignee, not part of what is asked.
    const words = spaces.mapMentionTokens(body, (ref) => (ref.kind === 'member' && agents.has(ref.id) ? '' : spaces.mentionsAsText(spaces.mentionToken(ref), names)))
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        // A file's link is the file, not words; any other keeps its label.
        .replace(/\[[^\]]*\]\([^)]*\/(?:b|blobs)\/[0-9a-f]{64}[^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    const line = words.split('\n').map((l) => l.replace(/^[\s>#*,:;-]+|[\s,:;]+$/g, '').replace(/[*`]+/g, '').replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
    return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1).replace(/\s+\S*$/, '')}…`
}

export function taskFromMessage(message: Pick<spaces.Message, 'id' | 'body'>, { members, roster, selfMemberId, names }: {
    /** This space's members: who a task here can be given to. */
    members: readonly spaces.Member[]
    /** The org's, which still knows an agent that left the space. */
    roster: readonly spaces.Member[]
    selfMemberId: string | undefined
    names: ReadonlyMap<string, string>
}): TaskFromMessage {
    const mentioned = spaces.parseMentions(message.body).members
    const here = new Map(members.map((m) => [m.id, m]))
    const known = new Map([...roster, ...members].map((m) => [m.id, m]))
    const agentIds = mentioned.filter((id) => { const m = known.get(id); return m?.kind === 'agent' && !spaces.isConnectionMember(m) })
    const agents = agentIds.flatMap((id) => { const m = here.get(id); return m && !m.removedAt && !m.deactivatedAt && !isOthersPersonalAgent(m, selfMemberId) ? [m] : [] })
    const title = titleOf(message.body, names, new Set(agentIds))
    return {
        initial: { source: message.id, ...(title ? { title } : {}), ...(agents.length === 1 ? { assignee: agents[0]!.id } : {}) },
        agents,
        gone: agentIds.filter((id) => { const m = here.get(id); return !m || !!m.removedAt || !!m.deactivatedAt }).map((id) => names.get(id) ?? known.get(id)?.displayName ?? id),
    }
}
