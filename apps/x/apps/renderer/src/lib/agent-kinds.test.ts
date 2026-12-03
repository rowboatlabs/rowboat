import { describe, expect, it } from 'vitest'
import { agentLabel, agentSetup, setupFor } from './agent-kinds'

// Chat apps as agents (2026-12-03): each setup hands its app the agent's own
// MCP address, with the key in its path, and the work loop the run follows.
describe('chat app setups', () => {
    const ctx = { orgUrl: 'https://acme.example', agentKey: 'rbk_secret' }
    const text = (id: string) => JSON.stringify(agentSetup(id).setup(ctx))

    it.each(['chatgpt', 'claude', 'grok', 'muse'])('%s gets the agent’s own MCP address and the work loop', (id) => {
        expect(text(id)).toContain('https://acme.example/mcp/a/rbk_secret')
        expect(text(id)).toContain('list_my_invocations')
        expect(text(id)).toContain('update_invocation')
    })

    it('ChatGPT subscribes to the event; Claude and Grok are told where their wake URL goes', () => {
        expect(text('chatgpt')).toContain('invocation.created')
        expect(text('claude')).toContain('Fire URL')
        expect(text('grok')).toContain('webhook URL')
    })

    it('reads each kind back from what Harbor stores', () => {
        expect(setupFor({ agentKind: 'chatgpt', agentConnection: 'mcp-events' }).id).toBe('chatgpt')
        expect(setupFor({ agentKind: 'grok', agentConnection: 'webhook' }).id).toBe('grok')
        expect(setupFor({ agentKind: 'muse', agentConnection: 'contract' }).id).toBe('muse')
        expect(agentLabel('claude', 'webhook')).toBe('Claude')
    })
})
