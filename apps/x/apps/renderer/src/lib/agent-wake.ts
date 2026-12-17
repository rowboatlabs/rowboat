import type { spaces } from '@x/shared'

// A Grok Bot's webhook (2026-12-15): whether an agent still needs one, shared by the agents list, its card and its page.

/** The connection whose agents are woken by a webhook (Harbor's WEBHOOK_CONNECTION). */
export const WEBHOOK_CONNECTION = 'webhook'

/** An agent whose setup isn't finished: woken by a webhook its owner hasn't added yet. */
export function needsWakeUrl(listing: { agent: spaces.Member; credential?: spaces.AgentCredential | undefined }): boolean {
    return listing.agent.agentConnection === WEBHOOK_CONNECTION && !listing.credential
}
