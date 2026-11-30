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

let mic: ((e: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null = null
const hear = (value = 0.5) => mic!({ inputBuffer: { getChannelData: () => new Float32Array(1600).fill(value) } })
const turn = (event: string, index: number, transcript: string, end = 0.1) => ({ type: 'TurnInfo', event, turn_index: index, transcript, audio_window_end: end })

beforeEach(() => {
    FakeSocket.all = []
    mic = null
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('AudioContext', class {
        destination = {}
        createMediaStreamSource() { return { connect: () => {} } }
        createScriptProcessor() {
            const node = { connect: () => {}, disconnect: () => {}, set onaudioprocess(fn: typeof mic) { mic = fn } }
            return node
        }
        async close() {}
    })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } })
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
        hear()
        ws.open()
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

    it('moves to Nova at once on a server without Flux, and keeps what was said meanwhile', async () => {
        const { heard, result } = await begin()
        hear()
        FakeSocket.all[0]!.drop()
        const ws = FakeSocket.all[1]!
        expect(path(ws)).toBe('/deepgram/v1/listen')
        ws.open()
        expect(ws.sent).toHaveLength(1)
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

    it('stays closed after hanging up', async () => {
        const { result } = await begin()
        FakeSocket.all[0]!.open()
        act(() => result.current.stop())
        await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
        expect(FakeSocket.all).toHaveLength(1)
    })
})
