import { describe, expect, it } from 'vitest'
import { cleanKeyterms, sttParams, sttReader } from './huddle-stt'
import { buildDeepgramListenUrl } from './deepgram-listen-url'

const turn = (event: string, index: number, transcript: string, end = 1) =>
    ({ type: 'TurnInfo', event, turn_index: index, transcript, audio_window_end: end })

describe('Flux', () => {
    it('reads a turn as it grows and finishes it', () => {
        const r = sttReader('flux')
        expect(r.read({ type: 'Connected' })).toBeNull()
        expect(r.read(turn('Update', 0, '', 0.25))).toEqual({ audioEnd: 0.25 })
        expect(r.read(turn('StartOfTurn', 0, 'The', 0.5))).toEqual({ audioEnd: 0.5, interim: 'The' })
        expect(r.read(turn('Update', 0, 'The pane flickers', 1))).toEqual({ audioEnd: 1, interim: 'The pane flickers' })
        expect(r.read(turn('EndOfTurn', 0, 'The pane flickers.', 1.3))).toEqual({ audioEnd: 1.3, utterance: 'The pane flickers.' })
        expect(r.read(turn('Update', 1, '', 1.5))).toEqual({ audioEnd: 1.5 })
        expect(r.take()).toBe('')
    })

    it('never makes a muted turn an utterance, and hears the next one', () => {
        const r = sttReader('flux')
        r.read(turn('Update', 0, 'secret'))
        r.drop()
        expect(r.read(turn('Update', 0, 'secret words'))).toEqual({ audioEnd: 1 })
        expect(r.read(turn('EndOfTurn', 0, 'secret words.'))).toEqual({ audioEnd: 1 })
        expect(r.read(turn('EndOfTurn', 1, 'Back.'))).toEqual({ audioEnd: 1, utterance: 'Back.' })
    })

    it('muting between turns drops nothing', () => {
        const r = sttReader('flux')
        r.read(turn('EndOfTurn', 0, 'Done.'))
        r.drop()
        expect(r.read(turn('EndOfTurn', 1, 'Next.'))).toEqual({ audioEnd: 1, utterance: 'Next.' })
    })

    it('gives up an unfinished turn once, for after a reconnect', () => {
        const r = sttReader('flux')
        r.read(turn('Update', 0, 'half a'))
        expect(r.take()).toBe('half a')
        expect(r.take()).toBe('')
    })

    it('asks for what the server’s route allows, names included', () => {
        const params = sttParams('flux', ['Rowboat', 'Arjun M'])
        expect(params.get('model')).toBe('flux-general-en')
        expect(params.getAll('keyterm')).toEqual(['Rowboat', 'Arjun M'])
        const url = new URL(buildDeepgramListenUrl('wss://ws.test', params, 'v2'))
        expect(url.pathname).toBe('/deepgram/v2/listen')
        expect(url.searchParams.getAll('keyterm')).toEqual(['Rowboat', 'Arjun M'])
        expect([...new Set(url.searchParams.keys())].sort()).toEqual(['encoding', 'eot_threshold', 'eot_timeout_ms', 'keyterm', 'model', 'sample_rate'])
    })
})

describe('Nova', () => {
    const words = (transcript: string, is_final: boolean) => ({ type: 'Results', is_final, channel: { alternatives: [{ transcript }] } })
    it('adds final pieces up until a second of quiet', () => {
        const r = sttReader('nova')
        expect(r.read(words('The pane', false))).toEqual({ interim: 'The pane' })
        expect(r.read(words('The pane', true))).toEqual({ interim: 'The pane' })
        expect(r.read(words('flickers', false))).toEqual({ interim: 'The pane flickers' })
        expect(r.read(words('flickers.', true))).toEqual({ interim: 'The pane flickers.' })
        expect(r.read({ type: 'UtteranceEnd' })).toEqual({ utterance: 'The pane flickers.' })
        expect(r.read({ type: 'UtteranceEnd' })).toBeNull()
    })
    it('stays on v1, without names', () => {
        const url = new URL(buildDeepgramListenUrl('wss://ws.test', sttParams('nova', ['Rowboat'])))
        expect(url.pathname).toBe('/deepgram/v1/listen')
        expect(url.searchParams.has('keyterm')).toBe(false)
    })
})

describe('cleanKeyterms', () => {
    it('keeps fifty short, distinct names', () => {
        expect(cleanKeyterms(['Rowboat', 'rowboat', ' Arjun  M ', 'x', '', 'a'.repeat(61), 'dev 🚀 chat', 'O\'Neil'])).toEqual(['Rowboat', 'Arjun M', 'dev chat', 'O\'Neil'])
        expect(cleanKeyterms(Array.from({ length: 80 }, (_, i) => `name ${i}`))).toHaveLength(50)
    })
})
