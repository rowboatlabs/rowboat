import { spaces } from '@x/shared'
import { isOthersPersonalAgent } from '@/lib/spaces-direct'

// What the Agents page's menu offers for an agent (components/spaces/agent-menu.tsx, 2026-12-19),
// decided here so a row with nothing to offer shows no button.

export interface AgentMenuActions {
    onMessage?: (agentId: string) => void
    onOpenSpace?: (spaceId: string) => void
    onOpenSettings?: (agentId: string) => void
    /** Start an autonomous space with this agent as its DRI. */
    onStartSpace?: (agentId: string) => void
    onDelete?: (agent: spaces.Member) => void
}

/** How this member reaches an agent: a DM, or its own space, or not at all. */
export function agentReach(agent: spaces.Member, selfId: string | undefined, home: spaces.Space | null | undefined): 'message' | 'space' | 'personal' | 'none' {
    if (spaces.isSpaceAgent(agent)) return home ? 'space' : 'none'
    if (isOthersPersonalAgent(agent, selfId)) return 'personal'
    return 'message'
}

/** Whether the menu would hold anything: a row with none has no button. */
export function agentMenuHasItems(agent: spaces.Member, selfId: string | undefined, home: spaces.Space | null | undefined, canOpen: boolean, actions: AgentMenuActions): boolean {
    const reach = agentReach(agent, selfId, home)
    return (reach === 'message' && !!actions.onMessage) || (reach === 'space' && !!actions.onOpenSpace) || reach === 'personal'
        || (agent.personal !== true && !spaces.isSpaceAgent(agent) && !!actions.onStartSpace) || (canOpen && !!actions.onOpenSettings)
}
