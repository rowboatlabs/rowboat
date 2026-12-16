import { describe, expect, it } from 'vitest'
import { agentChoices, agentLabel, agentSetup, setupFor } from './agent-kinds'

// Muse as an agent (2026-12-16): the picker offers it, and its setup hands Muse
// the agent's own MCP address and a recurring task that reads its work from Rowboat.
describe('Muse', () => {
    it('is on the picker', () => {
        const muse = agentChoices({ managedKinds: [], local: false }).find((c) => c.kind === 'muse')
        expect(muse?.places).toEqual([{ id: 'muse', label: 'Your Muse' }])
    })

    it('gets the agent’s own MCP address and a scheduled work loop', () => {
        const text = JSON.stringify(agentSetup('muse').setup({ orgUrl: 'https://acme.example', agentKey: 'rbk_secret' }))
        expect(text).toContain('https://acme.example/mcp/a/rbk_secret')
        expect(text).toContain('list_my_invocations')
        expect(text).toContain('Every 15 minutes')
    })

    it('reads back from what Harbor stores', () => {
        expect(setupFor({ agentKind: 'muse', agentConnection: 'schedule' }).id).toBe('muse')
        expect(agentLabel('muse', 'schedule')).toBe('Muse')
    })
})
