import { describe, expect, it } from 'vitest'
import { agentChoices, agentLabel, agentSetup, setupFor } from './agent-kinds'

// Grok Bot as an agent (2026-12-09): the picker offers it, and its setup hands
// Grok Bot the agent's own MCP address and a routine prompt that reads its work from Rowboat.
describe('Grok Bot', () => {
    it('is on the picker, run by its routine', () => {
        const grok = agentChoices({ managedKinds: [], local: false }).find((c) => c.kind === 'grok')
        expect(grok?.places).toEqual([{ id: 'grok', label: 'Its routine' }])
    })

    it('gets the agent’s own MCP address and the work loop', () => {
        const text = JSON.stringify(agentSetup('grok').setup({ orgUrl: 'https://acme.example', agentKey: 'rbk_secret' }))
        expect(text).toContain('https://acme.example/mcp/a/rbk_secret')
        expect(text).toContain('list_my_invocations')
        expect(text).toContain('Add wake URL')
    })

    it('reads back from what Harbor stores', () => {
        expect(setupFor({ agentKind: 'grok', agentConnection: 'webhook' }).id).toBe('grok')
        expect(agentLabel('grok', 'webhook')).toBe('Grok Bot')
    })
})
