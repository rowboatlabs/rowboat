import type { spaces } from '@x/shared'

// What the simple create flow asks and where a new agent stands (2026-12-05); the screens are components/spaces/agent-onboarding.tsx.

export type Purpose = 'general' | 'coding'
/** What the new agent runs on: Rowboat's credits or trial, the owner's ChatGPT plan, or the owner's key. */
export type Funding = 'default' | 'chatgpt' | 'key'
/** A key for a kind that takes it only once its machine is up (Hermes, Codex): held by the dialog until then. */
export type PendingKey = { provider: spaces.LlmProvider; apiKey: string }

export type Readiness = 'setting-up' | 'failed' | 'adding-key' | 'sign-in' | 'ready'

/** Where a just-created agent stands on the way to answering: its machine, then what it was asked to run on. */
export function readiness(hosting: spaces.AgentHosting | undefined, funding: Funding, pendingKey: PendingKey | null): Readiness {
    if (hosting?.status === 'failed') return 'failed'
    if (hosting?.status !== 'ready') return 'setting-up'
    if (funding === 'key' && pendingKey) return 'adding-key'
    if (funding === 'chatgpt' && hosting.llm?.provider !== 'chatgpt') return 'sign-in'
    return 'ready'
}
