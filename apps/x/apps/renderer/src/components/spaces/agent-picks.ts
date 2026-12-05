import { createContext } from 'react'

// What the composer hands every agent caret inside it (agent-chip.tsx,
// 2026-12-05): the options picked for the message being written, and what
// each agent's latest turn in the thread ran with.

export type AgentOptionValues = Record<string, Record<string, string | boolean>>

export interface AgentPicks {
    /** Picks made for the message being written, per agent: only what differs from the usual settings. */
    values: AgentOptionValues
    onChange: (next: AgentOptionValues) => void
    /** What the agent's latest turn in this thread ran with, which Harbor carries into the next. */
    lastUsed: (agentId: string) => Record<string, string | boolean>
}

/** The composer's picks; absent (the edit box), a mention has no caret. */
export const AgentPicksContext = createContext<AgentPicks | null>(null)
