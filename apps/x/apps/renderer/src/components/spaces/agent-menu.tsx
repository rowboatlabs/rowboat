import { Hash, KeyRound, MessageSquare, Sparkles, Trash2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/kit/dropdown-menu'
import { agentReach, type AgentMenuActions } from '@/lib/spaces-agent-menu'

// What you can do with an agent from the Agents page (2026-12-19, Arjun in
// "channel agents joining other channels": "there is no way for me to DM an
// agent from there"): the same items on a row of the chart and on a card of
// the list, so the two views do the same things.
//
// Messaging follows Harbor's rules, so the menu never offers a DM it would
// refuse: a space's own agent takes none (it is asked in a space it is in),
// and someone else's personal agent answers only its owner.

export function AgentMenuItems({ agent, selfId, home, canOpen, yours, actions }: {
    agent: spaces.Member
    selfId: string | undefined
    /** For a space's own agent: its space, when this member is in it. */
    home?: spaces.Space | null
    /** Its owner, or an admin: who opens its settings and deletes it. */
    canOpen: boolean
    yours: boolean
    actions: AgentMenuActions
}) {
    const reach = agentReach(agent, selfId, home)
    // A team agent can run a space: not a personal one, and not a space's own, which runs its own only.
    const canRun = agent.personal !== true && !spaces.isSpaceAgent(agent)
    return (
        <>
            {reach === 'message' && actions.onMessage && (
                <DropdownMenuItem onSelect={() => actions.onMessage?.(agent.id)}>
                    <MessageSquare className="size-3.5" /> Message
                </DropdownMenuItem>
            )}
            {reach === 'space' && home && actions.onOpenSpace && (
                <DropdownMenuItem onSelect={() => actions.onOpenSpace?.(home.id)}>
                    <Hash className="size-3.5" /> Ask it in {home.name}
                </DropdownMenuItem>
            )}
            {reach === 'personal' && (
                <DropdownMenuItem disabled>
                    <MessageSquare className="size-3.5" /> Only its owner can message it
                </DropdownMenuItem>
            )}
            {canRun && actions.onStartSpace && (
                <DropdownMenuItem onSelect={() => actions.onStartSpace?.(agent.id)}>
                    <Sparkles className="size-3.5" /> Start a space it runs
                </DropdownMenuItem>
            )}
            {canOpen && actions.onOpenSettings && (
                <DropdownMenuItem onSelect={() => actions.onOpenSettings?.(agent.id)}>
                    <KeyRound className="size-3.5" /> {spaces.isSpaceAgent(agent) ? 'Agent settings' : yours ? 'Keys and setup' : 'Keys'}
                </DropdownMenuItem>
            )}
            {/* A space's own agent is turned off in its space's settings, never deleted here. */}
            {canOpen && actions.onDelete && !spaces.isSpaceAgent(agent) && (
                <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => actions.onDelete?.(agent)}>
                        <Trash2 className="size-3.5" /> Delete agent
                    </DropdownMenuItem>
                </>
            )}
        </>
    )
}
