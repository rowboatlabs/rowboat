// A huddle's speech-to-text (2026-11-30): Deepgram Flux, which sends words
// about every quarter second and says itself when the person has finished;
// Nova (what huddles began on, and what dictation and meetings still use) when
// the server has no Flux route yet. Both are read into the same two events.

import { cleanKeyterms } from './huddle-briefing.js'

// In spaces-client since 2026-12-22 (#1798): the phone's group huddle runs on this same speech-to-text, so
// what it asks for and how it is read are one copy; the socket and the mic are each app's.
export { cleanKeyterms }

export type SttEngine = 'flux' | 'nova'
/** `interim`: the turn so far. `utterance`: the finished turn. `audioEnd`: seconds of audio read, when the engine says. */
export type SttEvent = { interim?: string; utterance?: string; audioEnd?: number }
export interface SttReader {
    read(message: Record<string, unknown>): SttEvent | null
    /** Forgets the turn being heard (muting): it never ends up an utterance. */
    drop(): void
    /** What was heard of an unfinished turn, taken when the socket is lost. */
    take(): string
}

export const STT_SAMPLE_RATE = 16_000

export function sttParams(engine: SttEngine, keyterms: readonly string[] = []): URLSearchParams {
    if (engine === 'flux') {
        const params = new URLSearchParams({
            model: 'flux-general-en',
            encoding: 'linear16',
            sample_rate: String(STT_SAMPLE_RATE),
            eot_threshold: '0.7',
            eot_timeout_ms: '3000',
        })
        for (const term of cleanKeyterms(keyterms)) params.append('keyterm', term)
        return params
    }
    return new URLSearchParams({
        model: 'nova-3',
        encoding: 'linear16',
        sample_rate: String(STT_SAMPLE_RATE),
        channels: '1',
        interim_results: 'true',
        smart_format: 'true',
        punctuate: 'true',
        language: 'en',
        endpointing: '300',
        utterance_end_ms: '1000',
        vad_events: 'true',
    })
}

export function sttReader(engine: SttEngine): SttReader {
    return engine === 'flux' ? fluxReader() : novaReader()
}

/** Flux: each TurnInfo carries the whole turn so far; EndOfTurn finishes it. */
function fluxReader(): SttReader {
    let turn = -1
    let heard = ''
    // Turns up to this one were muted away.
    let dropped = -1
    return {
        read(message) {
            if (message.type !== 'TurnInfo') return null
            const index = Number(message.turn_index)
            const text = typeof message.transcript === 'string' ? message.transcript.trim() : ''
            const audioEnd = Number(message.audio_window_end)
            const timing = Number.isFinite(audioEnd) ? { audioEnd } : {}
            if (index <= dropped) return timing
            turn = index
            if (message.event === 'EndOfTurn') {
                heard = ''
                return text ? { ...timing, utterance: text } : timing
            }
            // An Update with no words is silence, not a turn taken back.
            if (!text) return timing
            heard = text
            return { ...timing, interim: text }
        },
        drop() {
            if (heard) dropped = turn
            heard = ''
        },
        take() {
            const text = heard
            heard = ''
            return text
        },
    }
}

/** Nova: final pieces add up until UtteranceEnd, a second of quiet. */
function novaReader(): SttReader {
    let finals = ''
    const join = (a: string, b: string) => (a ? `${a} ${b}` : b)
    return {
        read(message) {
            if (message.type === 'UtteranceEnd') {
                const text = finals.trim()
                finals = ''
                return text ? { utterance: text } : null
            }
            const channel = message.channel as { alternatives?: Array<{ transcript?: string }> } | undefined
            const text = channel?.alternatives?.[0]?.transcript
            if (!text) return null
            if (!message.is_final) return { interim: join(finals, text) }
            finals = join(finals, text)
            return { interim: finals }
        },
        drop() { finals = '' },
        take() {
            const text = finals
            finals = ''
            return text
        },
    }
}
