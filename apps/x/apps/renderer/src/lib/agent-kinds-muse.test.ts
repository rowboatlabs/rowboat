import { describe, expect, it } from 'vitest'
import { agentChoices, agentLabel, agentSetup, setupFor } from './agent-kinds'
import { signalStatus } from './agent-signal'

// Muse as an agent (2026-12-17): the picker offers it, and one message sets it
// up: the key in its connector's secure field, never in a URL or the chat, and
// its signal checked every ten seconds.
describe('Muse', () => {
    const steps = (signalUrl?: string) => agentSetup('muse').setup({ orgUrl: 'https://acme.example', agentKey: 'rbk_secret', ...(signalUrl ? { signalUrl } : {}) })[0]!.steps

    it('is on the picker', () => {
        const muse = agentChoices({ managedKinds: [], local: false }).find((c) => c.kind === 'muse')
        expect(muse?.places).toEqual([{ id: 'muse', label: 'Your Muse' }])
        expect(muse?.label).toBe('Muse')
    })

    it('gets one message naming the server and its signal, and never the key', () => {
        const message = steps('https://acme.example/v1/signals/rbs_x')[0]!.code!.text
        expect(message).toContain('https://acme.example/mcp')
        expect(message).toContain('https://acme.example/v1/signals/rbs_x')
        expect(message).toContain('10-second interval')
        expect(message).toContain('?since=<cursor>')
        expect(message).toContain('Secure Credentials Store, never in this chat')
        // OAuth first, as itself (2026-12-20); the key the backup.
        expect(message).toContain('with OAuth sign-in')
        expect(message).toContain('/.well-known/oauth-protected-resource')
        expect(message).toContain('choose "Connect as Muse"')
        expect(message).toContain('If OAuth sign-in fails, use an API key instead')
        expect(message).toMatch(/Start it disabled, run it dry once, then enable it/)
        expect(message).toMatch(/Remove any Rowboat connector/)
        expect(message).toMatch(/never share their private information, spend money, delete anything, or contact anyone outside Rowboat/)
        expect(message).not.toContain('rbk_secret')
        expect(message).not.toContain('/mcp/a/')
        // The key is its own step, pasted where Muse asks.
        expect(steps()[2]!.values).toEqual([{ label: 'Key', text: 'rbk_secret', secret: true }])
    })

    it('reads back from what Harbor stores', () => {
        expect(setupFor({ agentKind: 'muse', agentConnection: 'watch' }).id).toBe('muse')
        expect(agentLabel('muse', 'watch')).toBe('Muse')
    })
})

describe('Muse’s connection status', () => {
    const now = Date.parse('2026-12-17T12:00:00Z')
    const url = 'https://acme.example/v1/signals/rbs_x'

    it('says neither side works before setup', () => {
        const s = signalStatus({ url }, undefined, now)
        expect(s.talks.ok).toBe(false)
        expect(s.reaches.ok).toBe(false)
        expect(s.warning).toMatch(/hasn’t checked for work yet/)
    })

    it('says Rowboat can reach Muse once it answered a test and keeps checking', () => {
        const s = signalStatus({ url, polledAt: '2026-12-17T11:59:55Z', testedAt: '2026-12-17T11:58:00Z', testAnsweredAt: '2026-12-17T11:58:08Z' }, '2026-12-17T11:58:08Z', now)
        expect(s.talks).toMatchObject({ ok: true })
        expect(s.reaches.ok).toBe(true)
        expect(s.reaches.line).toMatch(/^Rowboat can reach Muse/)
        expect(s.warning).toBeUndefined()
    })

    it('says Muse talks to Rowboat when it signed in with OAuth and no key', () => {
        const s = signalStatus({ url, polledAt: '2026-12-17T11:59:55Z', oauth: { linkedAt: '2026-12-17T11:00:00Z', lastUsedAt: '2026-12-17T11:59:00Z' } }, undefined, now)
        expect(s.talks).toEqual({ ok: true, line: 'Muse can talk to Rowboat (signed in) · last connected 1 min ago' })
    })

    it('warns when Muse stopped checking', () => {
        const s = signalStatus({ url, polledAt: '2026-12-17T11:50:00Z' }, undefined, now)
        expect(s.warning).toMatch(/^Muse stopped checking for work 10 min ago/)
    })
})
