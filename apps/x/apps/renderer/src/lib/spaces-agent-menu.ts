import { spaces } from '@x/shared'
import { agentReach } from '@x/spaces-client/dist/agents-chart.js'

// What the Agents page's menu offers for an agent (components/spaces/agent-menu.tsx, 2026-12-19),
// decided here so a row with nothing to offer shows no button.

export interface AgentMenuActions {
    onMessage?: (agentId: string) => void
    onOpenSpace?: (spaceId: string) => void
    onOpenSettings?: (agentId: string) => void
    onDelete?: (agent: spaces.Member) => void
}

// How this member reaches an agent is shared with the phone (2026-12-22, @x/spaces-client agents-chart.ts).
export { agentReach }

/** Whether the menu would hold anything: a row with none has no button. */
export function agentMenuHasItems(agent: spaces.Member, selfId: string | undefined, home: spaces.Space | null | undefined, canOpen: boolean, actions: AgentMenuActions): boolean {
    const reach = agentReach(agent, selfId, home)
    return (reach === 'message' && !!actions.onMessage) || (reach === 'space' && !!actions.onOpenSpace) || reach === 'personal'
        || (canOpen && !!actions.onOpenSettings)
}
