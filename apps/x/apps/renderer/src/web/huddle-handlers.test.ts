import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// GPT-Live on the web (2026-12-02): offered only when signed in and Rowboat's
// gateway serves it, and started through the gateway's socket, which tells the
// call when it ends.

const h = vi.hoisted(() => ({ session: true, liveVoice: true }))
vi.mock('./account', () => ({ getAccessToken: async () => 'jwt', hasSession: () => h.session }))
vi.mock('./config', () => ({ DEV_HARBOR: false }))
vi.mock('./huddle-brain', () => ({ extractHuddle: vi.fn(), huddleTurn: vi.fn() }))
vi.mock('./huddle-voice', () => ({ cachedClip: vi.fn(), synthesize: vi.fn(), synthesizeStream: vi.fn() }))
vi.mock('./huddle-window', () => ({ huddlePayload: vi.fn(), leaveHuddle: vi.fn(), openInTab: vi.fn(), setHuddleExpanded: vi.fn(), setHuddleLayout: vi.fn() }))
vi.mock('./orgs', () => ({ listOrgs: () => [], loadOrgs: async () => [], orgKey: () => '' }))
vi.mock('./routes', () => ({ routePath: () => '/' }))

import { huddleWindowHandlers } from './huddle-handlers'

const sockets: FakeSocket[] = []
class FakeSocket {
    readyState = 1
    sent: string[] = []
    private listeners = new Map<string, Array<(e: { data?: unknown }) => void>>()
    url: string
    protocols: unknown
    constructor(url: string, protocols: unknown) {
        this.url = url
        this.protocols = protocols
        sockets.push(this)
        setTimeout(() => this.emit('open'), 0)
    }
    addEventListener(type: string, fn: (e: { data?: unknown }) => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]) }
    send(data: string) {
        this.sent.push(data)
        const asked = JSON.parse(data) as { type: string; id?: string }
        const reply = asked.type === 'decide' ? { type: 'decision', id: asked.id, scores: [0.1, 0.9] } : { type: 'answer', sessionId: 'live_web', sdp: 'answer', decisions: true }
        setTimeout(() => this.emit('message', JSON.stringify(reply)), 0)
    }
    closed = false
    close() { this.closed = true; this.emit('close') }
    emit(type: string, data?: unknown) { for (const fn of this.listeners.get(type) ?? []) fn({ data }) }
}

beforeEach(() => {
    h.session = true
    h.liveVoice = true
    sockets.length = 0
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ appUrl: 'https://app.test', supabaseUrl: '', websocketApiUrl: 'wss://ws.rowboat.test', liveVoice: h.liveVoice, billing: { plans: [] } }), { headers: { 'content-type': 'application/json' } })))
})
afterEach(() => vi.unstubAllGlobals())

describe('GPT-Live on the web', () => {
    it('is offered only when signed in and the gateway serves it', async () => {
        const handlers = huddleWindowHandlers(() => {})
        expect(await handlers['huddle:liveAvailable']!(null)).toEqual({ available: true, via: 'rowboat', model: 'gpt-live-1.1' })
        h.liveVoice = false
        expect(await handlers['huddle:liveAvailable']!(null)).toEqual({ available: false })
        h.liveVoice = true
        h.session = false
        expect(await handlers['huddle:liveAvailable']!(null)).toEqual({ available: false })
    })

    it('offers the nine built-in voices, each agent with its own default', async () => {
        const { voices, defaults } = await huddleWindowHandlers(() => {})['huddle:liveVoices']!({ agents: [{ id: 'A1', name: 'Atlas' }] })
        expect(voices).toHaveLength(9)
        expect(voices.map((v) => v.id)).toContain(defaults.A1)
    })

    it('starts the call through the gateway, and passes on when the gateway ends it', async () => {
        const emitted: Array<[string, unknown]> = []
        const handlers = huddleWindowHandlers((channel, payload) => emitted.push([channel, payload]))
        const out = await handlers['huddle:liveSession']!({ sdp: 'offer', instructions: 'Be brief.', agent: { id: 'A1', name: 'Atlas' }, voice: 'pearl' })
        expect(out).toEqual({ sessionId: 'live_web', sdp: 'answer', model: 'gpt-live-1.1', voice: 'pearl', via: 'rowboat' })
        expect(sockets[0]!.url).toBe('wss://ws.rowboat.test/openai/live')
        expect(sockets[0]!.protocols).toEqual(['bearer', 'jwt'])
        sockets[0]!.emit('message', JSON.stringify({ type: 'closing', reason: 'credits' }))
        expect(emitted).toEqual([['huddle:liveClosed', { sessionId: 'live_web', reason: 'credits', final: false }]])
    })

    it('asks whose turn it is over the call’s socket, and has no answer without one', async () => {
        const handlers = huddleWindowHandlers(() => {})
        const ask = { input: 'Person: why is it slow?', questions: ['Mimi?', 'Pearl?'] }
        expect(await handlers['huddle:decide']!({ sessionId: 'live_web', ...ask })).toEqual({ scores: null, via: 'decisions' })
        await handlers['huddle:liveSession']!({ sdp: 'offer', instructions: 'Be brief.', agent: { id: 'A1', name: 'Atlas' } })
        expect(await handlers['huddle:decide']!({ sessionId: 'live_web', ...ask })).toEqual({ scores: [0.1, 0.9], via: 'decisions' })
    })

    it('hangs up by closing the gateway’s socket, and only the call asked for', async () => {
        const handlers = huddleWindowHandlers(() => {})
        await handlers['huddle:liveSession']!({ sdp: 'offer', instructions: 'Be brief.', agent: { id: 'A1', name: 'Atlas' } })
        await handlers['huddle:liveEnd']!({ sessionId: 'someone_else' })
        expect(sockets[0]!.closed).toBe(false)
        await handlers['huddle:liveEnd']!({ sessionId: 'live_web' })
        expect(sockets[0]!.closed).toBe(true)
    })
})
