import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The speaking queue, for sentences that arrive while another plays (huddles'
// streamed replies, 2026-11-30). jsdom has no MediaSource, so each is made whole.

vi.mock('@/lib/credit-status', () => ({ dispatchCreditReplenished: () => {} }))

import { useVoiceTTS } from './useVoiceTTS'

let playing: Array<{ src: string; end: () => void }> = []
let made: string[] = []
let failing = new Set<string>()
const tick = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })

beforeEach(() => {
    playing = []
    made = []
    failing = new Set()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('Audio', class {
        src: string
        onended: (() => void) | null = null
        onpause: (() => void) | null = null
        onerror: (() => void) | null = null
        constructor(src = '') { this.src = src }
        addEventListener() {}
        async play() { playing.push({ src: atob(this.src.split(',')[1] ?? ''), end: () => this.onended?.() }) }
        pause() { this.onpause?.() }
    })
    ;(window as unknown as { ipc: unknown }).ipc = {
        on: () => () => {},
        invoke: async (channel: string, args: { text: string }) => {
            if (channel !== 'voice:synthesize') return {}
            made.push(args.text)
            if (failing.has(args.text)) throw new Error('no')
            return { audioBase64: btoa(args.text), mimeType: 'audio/mpeg' }
        },
    }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const clip = (text: string) => `data:audio/mpeg;base64,${btoa(text)}`

describe('useVoiceTTS', () => {
    it('plays sentences in order, making the next while one plays, each once', async () => {
        const starts: string[] = []
        const { result } = renderHook(() => useVoiceTTS({ onItemStart: (t) => starts.push(t) }))
        act(() => result.current.speak('One.'))
        await tick()
        expect(playing.map((p) => p.src)).toEqual(['One.'])
        act(() => { result.current.speak('Two.'); result.current.speak('Three.') })
        await tick()
        expect(made).toEqual(['One.', 'Two.'])
        for (let i = 0; i < 3; i++) { act(() => playing[i]!.end()); await tick() }
        expect(playing.map((p) => p.src)).toEqual(['One.', 'Two.', 'Three.'])
        expect(made).toEqual(['One.', 'Two.', 'Three.'])
        expect(starts).toEqual(['One.', 'Two.', 'Three.'])
        expect(result.current.state).toBe('idle')
    })

    it('never plays one sentence’s audio for another', async () => {
        failing.add('One.')
        const { result } = renderHook(() => useVoiceTTS())
        act(() => { result.current.speak('One.'); result.current.speak('Two.') })
        await tick()
        await tick()
        expect(playing.map((p) => p.src)).toEqual(['Two.'])
    })

    it('plays a clip with its words, then the sentence behind it', async () => {
        const starts: string[] = []
        const { result } = renderHook(() => useVoiceTTS({ onItemStart: (t) => starts.push(t) }))
        act(() => { result.current.speakUrl(clip('Okay, let me see.'), 'Okay, let me see.'); result.current.speak('It re-renders.') })
        await tick()
        act(() => playing[0]!.end())
        await tick()
        expect(playing.map((p) => p.src)).toEqual(['Okay, let me see.', 'It re-renders.'])
        expect(starts).toEqual(['Okay, let me see.', 'It re-renders.'])
    })

    it('cancelling drops what was queued and lets the next one speak', async () => {
        const { result } = renderHook(() => useVoiceTTS())
        act(() => { result.current.speak('One.'); result.current.speak('Two.') })
        await tick()
        act(() => result.current.cancel())
        act(() => result.current.speak('New.'))
        await tick()
        expect(playing.map((p) => p.src)).toEqual(['One.', 'New.'])
    })
})
