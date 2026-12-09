// A huddle's speech-to-text (2026-11-30): Deepgram Flux, which sends words
// about every quarter second and says itself when the person has finished;
// Nova (what huddles began on, and what dictation and meetings still use) when
// the server has no Flux route yet. Both are read into the same two events.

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
const MAX_KEYTERMS = 50
const MAX_KEYTERM_CHARS = 60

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

/** What Flux and the server's route accept: short, distinct, at most fifty. */
export function cleanKeyterms(terms: readonly string[]): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of terms) {
        const term = raw.replace(/[^\p{L}\p{N}\s.'&/_-]/gu, ' ').replace(/\s+/g, ' ').trim()
        const key = term.toLowerCase()
        if (term.length < 2 || term.length > MAX_KEYTERM_CHARS || seen.has(key)) continue
        seen.add(key)
        out.push(term)
        if (out.length === MAX_KEYTERMS) break
    }
    return out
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
