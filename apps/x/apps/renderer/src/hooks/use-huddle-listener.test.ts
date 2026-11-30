import { StrictMode, useEffect } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The open mic's socket (2026-11-30): Flux first, Nova on a server without
// Flux, silence while muted, and no words lost to a dropped connection.

vi.mock('@/hooks/useRowboatAccount', () => ({ useRowboatAccount: () => ({ refresh: h.account }) }))
vi.mock('@/hooks/use-rowboat-config', () => ({ fetchRowboatConfig: async () => ({ websocketApiUrl: 'wss://ws.test' }) }))
vi.mock('@/lib/voice-ownership', () => ({ acquireVoice: vi.fn(), releaseVoice: vi.fn() }))

const h = vi.hoisted(() => ({ account: async () => ({ signedIn: true, accessToken: 'jwt' }) as { signedIn: boolean; accessToken: string } | null }))

import { useHuddleListener } from './use-huddle-listener'

class FakeSocket {
    static OPEN = 1
    static all: FakeSocket[] = []
    readyState = 0
    sent: Array<string | ArrayBuffer> = []
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onmessage: ((e: { data: string }) => void) | null = null
    readonly url: string
    readonly protocols: string[]
    constructor(url: string, protocols: string[]) { this.url = url; this.protocols = protocols; FakeSocket.all.push(this) }
    send(data: string | ArrayBuffer) { this.sent.push(data) }
    close() { this.readyState = 3 }
    open() { this.readyState = 1; this.onopen?.() }
    drop() { this.readyState = 3; this.onclose?.() }
    say(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }) }
}

let mics = 0
let stopped = 0
let mic: ((e: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null = null
const hear = (value = 0.5) => mic!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(value) } })
const turn = (event: string, index: number, transcript: string, end = 0.1) => ({ type: 'TurnInfo', event, turn_index: index, transcript, audio_window_end: end })

beforeEach(() => {
    FakeSocket.all = []
    mic = null
    mics = 0
    stopped = 0
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('AudioContext', class {
        destination = {}
        createMediaStreamSource() { return { connect: () => {} } }
        createScriptProcessor() {
            mics++
            const node = { connect: () => {}, disconnect: () => {}, set onaudioprocess(fn: typeof mic) { mic = fn } }
            return node
        }
        async close() {}
    })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { stopped++ } }] }) } })
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as { ipc: unknown }).ipc = { invoke: async (c: string) => (c === 'voice:getConfig' ? { deepgram: { apiKey: 'own' } } : { granted: true }) }
    vi.useFakeTimers()
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    h.account = async () => ({ signedIn: true, accessToken: 'jwt' })
})

const begin = async () => {
    const heard = { interim: [] as string[], utterance: [] as string[] }
    const { result } = renderHook(() => useHuddleListener({ onInterim: (t) => heard.interim.push(t), onUtterance: (t) => heard.utterance.push(t), onStolen: () => {} }, ['Atlas']))
    await act(async () => { expect(await result.current.start()).toBe('ok') })
    return { result, heard }
}
const path = (s: FakeSocket) => new URL(s.url).pathname

describe('useHuddleListener', () => {
    it('listens on Flux through the server, with the names to spell', async () => {
        const { heard, result } = await begin()
        const ws = FakeSocket.all[0]!
        expect(path(ws)).toBe('/deepgram/v2/listen')
        expect(ws.protocols).toEqual(['bearer', 'jwt'])
        expect(new URL(ws.url).searchParams.getAll('keyterm')).toEqual(['Atlas'])
        ws.open()
        hear()
        hear()
        expect(ws.sent).toHaveLength(2)
        ws.say(turn('Update', 0, 'The pane'))
        ws.say(turn('EndOfTurn', 0, 'The pane flickers.'))
        expect(heard).toEqual({ interim: ['The pane'], utterance: ['The pane flickers.'] })
        // 0.2 s sent, 0.1 s read.
        expect(result.current.timing()).toEqual({ engine: 'flux', wordLagMs: 100 })
    })

    it('uses the person’s own key straight to Deepgram', async () => {
        h.account = async () => null
        await begin()
        const ws = FakeSocket.all[0]!
        expect(ws.url).toMatch(/^wss:\/\/api\.deepgram\.com\/v2\/listen\?/)
        expect(ws.protocols).toEqual(['token', 'own'])
    })

    it('moves to Nova at once on a server without Flux', async () => {
        const { heard, result } = await begin()
        FakeSocket.all[0]!.drop()
        const ws = FakeSocket.all[1]!
        expect(path(ws)).toBe('/deepgram/v1/listen')
        ws.open()
        ws.say({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'Hello' }] } })
        ws.say({ type: 'UtteranceEnd' })
        expect(heard.utterance).toEqual(['Hello'])
        expect(result.current.timing().engine).toBe('nova')
    })

    it('reconnects to Flux when a call that had it drops, and finishes the turn', async () => {
        const { heard } = await begin()
        const first = FakeSocket.all[0]!
        first.open()
        first.say(turn('Update', 0, 'So the pane'))
        first.drop()
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        const ws = FakeSocket.all[1]!
        expect(path(ws)).toBe('/deepgram/v2/listen')
        ws.open()
        ws.say(turn('EndOfTurn', 0, 'flickers.'))
        ws.say(turn('EndOfTurn', 1, 'Next.'))
        expect(heard.utterance).toEqual(['So the pane flickers.', 'Next.'])
    })

    it('sends silence while muted and drops the turn it was in', async () => {
        const { result, heard } = await begin()
        const ws = FakeSocket.all[0]!
        ws.open()
        ws.say(turn('Update', 0, 'my password is'))
        act(() => result.current.setMuted(true))
        expect(ws.sent.pop()).toBe('{"type":"ForceEndTurn"}')
        hear(0.9)
        expect([...new Int16Array(ws.sent.pop() as ArrayBuffer)].every((x) => x === 0)).toBe(true)
        ws.say(turn('EndOfTurn', 0, 'my password is'))
        expect(heard.utterance).toEqual([])
        act(() => result.current.setMuted(false))
        hear(0.9)
        expect(new Int16Array(ws.sent.pop() as ArrayBuffer)[0]).not.toBe(0)
        ws.say(turn('EndOfTurn', 1, 'Back.'))
        expect(heard.utterance).toEqual(['Back.'])
    })

    it('saves nothing before the first connection, so the call never starts behind (2026-11-30)', async () => {
        const { result } = await begin()
        for (let i = 0; i < 30; i++) hear(0.5)
        expect(result.current.connected).toBe(false)
        act(() => FakeSocket.all[0]!.open())
        expect(result.current.connected).toBe(true)
        expect(FakeSocket.all[0]!.sent).toHaveLength(0)
        hear(0.5)
        expect(FakeSocket.all[0]!.sent).toHaveLength(1)
    })

    it('keeps the words said during a reconnect, not the silence, and reconnects at once', async () => {
        const { result } = await begin()
        act(() => FakeSocket.all[0]!.open())
        await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
        act(() => FakeSocket.all[0]!.drop())
        expect(result.current.connected).toBe(false)
        hear(0.5)
        hear(0.5)
        for (let i = 0; i < 50; i++) hear(0)
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        const ws = FakeSocket.all[1]!
        act(() => ws.open())
        // Two of words, and the 200 ms it takes to be sure of quiet.
        expect(ws.sent).toHaveLength(4)
    })

    it('waits a second between tries when the connection keeps failing', async () => {
        await begin()
        act(() => FakeSocket.all[0]!.open())
        act(() => FakeSocket.all[0]!.drop())
        await act(async () => { await vi.advanceTimersByTimeAsync(900) })
        expect(FakeSocket.all).toHaveLength(1)
        await act(async () => { await vi.advanceTimersByTimeAsync(200) })
        expect(FakeSocket.all).toHaveLength(2)
    })

    it('skips silence, never words, while the captions are behind', async () => {
        await begin()
        const ws = FakeSocket.all[0]!
        act(() => ws.open())
        for (let i = 0; i < 50; i++) hear(0.5)
        ws.say(turn('Update', 0, 'So', 0.25))
        const sent = ws.sent.length
        for (let i = 0; i < 20; i++) hear(0)
        expect(ws.sent.length - sent).toBeLessThanOrEqual(2)
        const now = ws.sent.length
        hear(0.5)
        expect(ws.sent).toHaveLength(now + 1)
        // Caught up: silence is sent again, so the end of a turn is heard.
        ws.say(turn('Update', 0, 'So the pane', ws.sent.length * 0.1))
        for (let i = 0; i < 10; i++) hear(0)
        expect(ws.sent).toHaveLength(now + 11)
    })

    it('opens one mic and one socket when mounted twice, as React does in dev (2026-11-30: two fed one stream)', async () => {
        const { result } = renderHook(() => {
            const listener = useHuddleListener({ onInterim: () => {}, onUtterance: () => {}, onStolen: () => {} })
            const { start } = listener
            // eslint-disable-next-line react-hooks/exhaustive-deps
            useEffect(() => { void start() }, [])
            return listener
        }, { wrapper: StrictMode })
        await act(async () => { await vi.advanceTimersByTimeAsync(50) })
        const live = FakeSocket.all.filter((s) => s.readyState !== 3)
        expect(live).toHaveLength(1)
        expect(mics).toBe(1)
        // The first mount's mic, if it got that far, was let go.
        expect(stopped).toBeLessThanOrEqual(1)
        act(() => live[0]!.open())
        hear()
        expect(live[0]!.sent).toHaveLength(1)
        expect(result.current.connected).toBe(true)
    })

    it('lets go of a mic that arrives after the call was closed', async () => {
        let give!: (s: unknown) => void
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise((resolve) => { give = resolve }) } })
        const { result } = renderHook(() => useHuddleListener({ onInterim: () => {}, onUtterance: () => {}, onStolen: () => {} }))
        let outcome: string | undefined
        act(() => { void result.current.start().then((r) => { outcome = r }) })
        await act(async () => { await vi.advanceTimersByTimeAsync(10) })
        act(() => result.current.stop())
        await act(async () => { give({ getTracks: () => [{ stop: () => { stopped++ } }] }) })
        expect(outcome).toBe('stopped')
        expect(stopped).toBe(1)
        expect(mics).toBe(0)
        expect(FakeSocket.all.filter((s) => s.readyState !== 3)).toHaveLength(0)
    })

    it('ignores an old socket: it neither speaks nor takes the working one down', async () => {
        const { heard, result } = await begin()
        const old = FakeSocket.all[0]!
        act(() => old.open())
        await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
        act(() => old.drop())
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        const ws = FakeSocket.all[1]!
        act(() => ws.open())
        act(() => old.drop())
        old.say(turn('EndOfTurn', 5, 'Ghost.'))
        expect(result.current.connected).toBe(true)
        expect(heard.utterance).toEqual([])
        await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
        expect(FakeSocket.all).toHaveLength(2)
    })

    it('answers a turn the connection was lost in, when nothing more is said', async () => {
        const { heard } = await begin()
        const first = FakeSocket.all[0]!
        act(() => first.open())
        first.say(turn('Update', 0, 'Have those been fixed'))
        act(() => first.drop())
        await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
        act(() => FakeSocket.all[1]!.open())
        expect(heard.utterance).toEqual([])
        await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
        expect(heard.utterance).toEqual(['Have those been fixed'])
        FakeSocket.all[1]!.say(turn('EndOfTurn', 0, 'Next.'))
        expect(heard.utterance).toEqual(['Have those been fixed', 'Next.'])
    })

    it('stays closed after hanging up', async () => {
        const { result } = await begin()
        FakeSocket.all[0]!.open()
        act(() => result.current.stop())
        await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
        expect(FakeSocket.all).toHaveLength(1)
    })
})
