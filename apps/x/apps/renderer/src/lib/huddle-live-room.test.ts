import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The calls of a group on GPT-Live (2026-12-23): one microphone and one set of speakers between them.

type Fake = { id: string; track: { enabled: boolean }; sent: string[]; closed: boolean; handlers: { onEvent: (e: { type: string }) => void; onClose: () => void; onTrack: (stream: unknown) => void } | null; dc: { readyState: string; send: (d: string) => void } }
const h = vi.hoisted(() => ({ calls: [] as Fake[], refuse: 0 }))
vi.mock('@/lib/huddle-live-connection', () => ({
    connectLive: async (input: { agent: { id: string }; track: { enabled: boolean }; wanted: () => boolean }) => {
        if (h.refuse > 0) { h.refuse--; throw new Error('busy') }
        if (!input.wanted()) return null
        const call: Fake = { id: input.agent.id, track: input.track, sent: [], closed: false, handlers: null, dc: { readyState: 'open', send: (d) => { call.sent.push((JSON.parse(d) as { type: string }).type) } } }
        h.calls.push(call)
        return { dc: call.dc, sessionId: `s-${call.id}`, listen: (n: NonNullable<Fake['handlers']>) => { call.handlers = n; n.onTrack({}) }, close: () => { call.closed = true } }
    },
}))
vi.mock('@/hooks/use-huddle-listener', () => ({ HUDDLE_VOICE_HOLDER: 'huddle' }))

import { HOLD_MAX_MS, LiveRoom } from './huddle-live-room'

const loud = { on: false }
const audios: Array<{ muted: boolean }> = []
const micStop = vi.fn()
const makeTrack = (): Record<string, unknown> => ({ enabled: true, stop: micStop, clone: makeTrack })
const on = { event: vi.fn(), down: vi.fn(), stolen: vi.fn(), gatewayEnd: vi.fn() }
const member = (id: string) => ({ id, name: id, voice: 'marin', instructions: '' })
const call = (id: string) => h.calls.filter((c) => c.id === id).at(-1)!

beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    h.calls = []; h.refuse = 0; audios.length = 0; loud.on = false
    Object.values(on).forEach((f) => f.mockClear())
    vi.stubGlobal('Audio', class { muted = false; autoplay = false; srcObject = null; constructor() { audios.push(this) } pause() {} play() { return Promise.resolve() } })
    vi.stubGlobal('AudioContext', class { state = 'running'; createAnalyser() { return { getFloatTimeDomainData: (b: Float32Array) => b.fill(loud.on ? 0.5 : 0) } } createMediaStreamSource() { return { connect() {} } } close() { return Promise.resolve() } })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { const t = makeTrack(); return { getAudioTracks: () => [t], getTracks: () => [t] } } } })
    ;(window as unknown as { ipc: unknown }).ipc = { invoke: async () => ({ granted: true }), on: () => () => {} }
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const open = async () => {
    const room = new LiveRoom([member('M'), member('P')], 'M', on)
    const started = room.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await started).toEqual({ result: 'ok' })
    for (const c of h.calls) c.handlers!.onEvent({ type: 'session.started' })
    return room
}

describe('LiveRoom', () => {
    it('lets only the one with the floor hear, and be heard', async () => {
        await open()
        expect([call('M').track.enabled, call('P').track.enabled]).toEqual([true, false])
        expect(call('M').sent).toEqual([])
        expect(call('P').sent).toEqual(['session.input_audio.mute'])
        expect(audios.map((a) => a.muted)).toEqual([false, true])
    })

    it('cuts the one before off at once, and lets the next through when it is quiet', async () => {
        const room = await open()
        room.setFloor('P', 1000)
        expect([call('M').track.enabled, call('P').track.enabled]).toEqual([false, true])
        expect(call('M').sent).toEqual(['session.input_audio.mute'])
        expect(call('P').sent.at(-1)).toBe('session.input_audio.unmute')
        expect(audios.map((a) => a.muted)).toEqual([true, true])
        room.tick(1050)
        expect(audios.map((a) => a.muted)).toEqual([true, false])
    })

    it('keeps the one with the floor unheard while it is decided, but not for long once it talks', async () => {
        const room = await open()
        room.setHold(true)
        expect(audios[0]!.muted).toBe(true)
        loud.on = true
        expect(room.tick(1000).level).toBe(0)
        room.tick(1000 + HOLD_MAX_MS - 1)
        expect(room.held).toBe(true)
        room.tick(1000 + HOLD_MAX_MS)
        expect([room.held, audios[0]!.muted]).toEqual([false, false])
        // Moving the floor drops a hold, and the one before stays cut off.
        room.setHold(true)
        room.setFloor('P', 2000)
        expect(room.held).toBe(false)
        expect(audios[0]!.muted).toBe(true)
    })

    it('keeps the person muted when the floor moves', async () => {
        const room = await open()
        room.setMuted(true)
        room.setFloor('P', 1000)
        expect(h.calls.every((c) => !c.track.enabled)).toBe(true)
        room.setMuted(false)
        expect(call('P').track.enabled).toBe(true)
    })

    it('tries a refused call again, and gives up with nothing left open', async () => {
        h.refuse = 1
        await open()
        h.calls = []; h.refuse = 100
        const room = new LiveRoom([member('M'), member('P')], 'M', on)
        const started = room.start()
        await vi.advanceTimersByTimeAsync(20_000)
        expect(await started).toEqual({ result: 'failed', error: 'busy' })
    })

    it('says when a call drops, but not when it hung up itself', async () => {
        const room = await open()
        call('P').handlers!.onClose()
        expect(on.down).toHaveBeenCalledExactlyOnceWith('P', expect.any(String))
        room.close()
        call('M').handlers!.onClose()
        expect(on.down).toHaveBeenCalledTimes(1)
        expect(h.calls.every((c) => c.closed)).toBe(true)
    })
})
