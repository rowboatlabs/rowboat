import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connectLive, dropPrestarted, liveKey, prestartLive, PRESTART_MS, takePrestarted, type LiveServerEvent } from './huddle-live-connection'

// The call made when the huddle window opens (2026-12-07): no mic, muted at GPT-Live until Start
// takes it, hung up after a minute, when another is wanted, or when the window goes.

class FakeChannel {
    readyState: RTCDataChannelState = 'open'
    sent: Array<Record<string, unknown>> = []
    onmessage: ((e: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    send(data: string) { this.sent.push(JSON.parse(data) as Record<string, unknown>) }
    close() { this.readyState = 'closed' }
    emit(event: LiveServerEvent) { this.onmessage?.({ data: JSON.stringify(event) }) }
}

class FakePeer {
    static all: FakePeer[] = []
    dc = new FakeChannel()
    tracks: Array<MediaStreamTrack | string> = []
    sender = { replaceTrack: vi.fn(async () => {}) }
    iceGatheringState = 'complete'
    connectionState = 'new'
    localDescription: { sdp: string } | null = null
    remote: unknown = null
    closed = false
    ontrack: ((e: { streams: unknown[]; track: unknown }) => void) | null = null
    onconnectionstatechange: (() => void) | null = null
    constructor() { FakePeer.all.push(this) }
    addTransceiver(track: MediaStreamTrack | string) {
        this.tracks.push(track)
        return { sender: this.sender }
    }
    createDataChannel() { return this.dc }
    async createOffer() { return { type: 'offer', sdp: 'offer-sdp' } }
    async setLocalDescription(d: { sdp: string }) { this.localDescription = d }
    async setRemoteDescription(d: unknown) { this.remote = d }
    addEventListener() {}
    removeEventListener() {}
    close() { this.closed = true }
}

let answer: (() => void) | null = null
let sessions = 0
const invoke = vi.fn(async (channel: string, _args?: unknown) => {
    if (channel === 'huddle:liveSession') {
        // Held until the test lets it answer, when it asks to.
        if (holdAnswer) await new Promise<void>((resolve) => { answer = resolve })
        sessions++
        return { sessionId: `sess_${sessions}`, sdp: 'answer-sdp', model: 'gpt-live-1.1', voice: 'pearl', via: 'rowboat' }
    }
    return {}
})
let holdAnswer = false

const input = { instructions: 'Be Atlas.', agent: { id: 'A1', name: 'Atlas' }, voice: 'pearl' }
const key = liveKey('A1', 'pearl', 'Be Atlas.')
const ended = () => invoke.mock.calls.filter((c) => c[0] === 'huddle:liveEnd').map((c) => (c[1] as { sessionId: string }).sessionId)
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

beforeEach(() => {
    FakePeer.all = []
    sessions = 0
    holdAnswer = false
    answer = null
    invoke.mockClear()
    vi.stubGlobal('RTCPeerConnection', FakePeer)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as { ipc: unknown }).ipc = { invoke }
})
afterEach(() => {
    dropPrestarted()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe('prestartLive', () => {
    it('makes the call without the mic, mutes it once up, and Start gets it unmuted before anything it says', async () => {
        prestartLive(key, input)
        await flush()
        const peer = FakePeer.all[0]!
        expect(peer.tracks).toEqual(['audio'])
        expect(invoke).toHaveBeenCalledWith('huddle:livePrepare', null)
        peer.dc.emit({ type: 'session.started' })
        expect(peer.dc.sent).toEqual([{ type: 'session.input_audio.mute' }])

        const conn = await takePrestarted(key)
        expect(conn?.sessionId).toBe('sess_1')
        const seen: string[] = []
        conn!.listen({ onEvent: (e) => { seen.push(e.type); peer.dc.send(JSON.stringify({ type: 'opener' })) }, onClose: () => {}, onTrack: () => {} })
        // Unmuted, then the replayed start, whose handler sends the opener.
        expect(seen).toEqual(['session.started'])
        expect(peer.dc.sent.map((e) => e.type)).toEqual(['session.input_audio.mute', 'session.input_audio.unmute', 'opener'])
        expect(ended()).toEqual([])
    })

    it('hangs up a call nobody took after a minute', async () => {
        vi.useFakeTimers()
        prestartLive(key, input)
        await vi.advanceTimersByTimeAsync(0)
        const peer = FakePeer.all[0]!
        await vi.advanceTimersByTimeAsync(PRESTART_MS)
        expect(peer.dc.sent).toContainEqual({ type: 'session.close' })
        expect(peer.closed).toBe(true)
        expect(ended()).toEqual(['sess_1'])
        expect(takePrestarted(key)).toBeNull()
    })

    // GPT-Live expires a call with no mic after ~30 s (2026-12-07): the gateway must hear of it at once.
    it('hangs up at the gateway the moment GPT-Live ends a call nobody took', async () => {
        prestartLive(key, input)
        await flush()
        const peer = FakePeer.all[0]!
        peer.dc.emit({ type: 'session.started' })
        peer.dc.emit({ type: 'session.closed', reason: 'expired' })
        expect(ended()).toEqual(['sess_1'])
        expect(peer.closed).toBe(true)
        expect(await takePrestarted(key)).toBeNull()
    })

    it('hangs up the one made for another agent or voice, and makes the new one', async () => {
        prestartLive(key, input)
        await flush()
        prestartLive(key, input)
        await flush()
        // The same one again is left alone.
        expect(FakePeer.all).toHaveLength(1)
        prestartLive(liveKey('A1', 'halo', 'Be Atlas.'), { ...input, voice: 'halo' })
        await flush()
        expect(FakePeer.all).toHaveLength(2)
        expect(ended()).toEqual(['sess_1'])
        // Start asks for the first: it is gone, and so is the second, which wasn't asked for.
        expect(takePrestarted(key)).toBeNull()
        await flush()
        expect(ended()).toEqual(['sess_1', 'sess_2'])
    })

    it('hangs up a call dropped while it was still being started, once it is', async () => {
        holdAnswer = true
        prestartLive(key, input)
        await flush()
        dropPrestarted()
        answer!()
        await flush()
        expect(ended()).toEqual(['sess_1'])
        expect(FakePeer.all[0]!.closed).toBe(true)
    })

    it('hands Start a call still on its way, and the call then is Start’s', async () => {
        holdAnswer = true
        prestartLive(key, input)
        await flush()
        const taken = takePrestarted(key)!
        answer!()
        const conn = await taken
        expect(conn?.sessionId).toBe('sess_1')
        // Taken, it is no longer the window's to hang up.
        dropPrestarted()
        expect(ended()).toEqual([])
    })

    it('never hands over a call whose connection broke while it waited', async () => {
        prestartLive(key, input)
        await flush()
        FakePeer.all[0]!.dc.onclose?.()
        expect(await takePrestarted(key)).toBeNull()
        expect(ended()).toEqual(['sess_1'])
    })
})

describe('connectLive', () => {
    it('sends the mic with the offer, and hangs up a call no longer wanted once it answers', async () => {
        const track = { kind: 'audio' } as MediaStreamTrack
        let wanted = true
        holdAnswer = true
        const pending = connectLive({ ...input, track, wanted: () => wanted })
        await flush()
        expect(FakePeer.all[0]!.tracks).toEqual([track])
        wanted = false
        answer!()
        expect(await pending).toBeNull()
        expect(ended()).toEqual(['sess_1'])
    })
})
