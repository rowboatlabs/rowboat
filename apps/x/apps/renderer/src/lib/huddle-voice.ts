// Huddles phase 2 (2026-11-24, docs/huddles.md): the small rules of an open-mic
// call. The mic stays open while the agent speaks so the person can cut in,
// which means the mic also hears the agent's own voice whenever echo
// cancelling misses it; heard words that mostly match what the agent is
// saying are taken for that echo, never for the person.

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean)

/** True when what the mic heard is mostly the agent's own words coming back. */
export function isEcho(heard: string, speaking: string): boolean {
    const said = new Set(words(speaking))
    const got = words(heard)
    if (got.length === 0) return true
    if (said.size === 0) return false
    const matched = got.filter((w) => said.has(w)).length
    return matched / got.length >= 0.5
}

/**
 * True when the mic is hearing the agent. A turn can begin as echo and become
 * the person (Flux sends the whole turn each time, 2026-11-30), so in a longer
 * one its newest words must be the agent's too.
 */
export function hearsEcho(heard: string, speaking: string): boolean {
    if (!isEcho(heard, speaking)) return false
    const got = words(heard)
    return got.length <= 6 || isEcho(got.slice(-4).join(' '), speaking)
}

// Said to show you're listening, not to take the floor.
const BACKCHANNEL = new Set(['mm', 'mhm', 'hmm', 'hm', 'uh', 'um', 'uhhuh', 'huh', 'yeah', 'yep', 'yes', 'ok', 'okay', 'right', 'sure', 'cool', 'nice', 'great', 'good', 'got', 'it', 'i', 'see'])
const STOP = new Set(['stop', 'wait', 'no', 'hold', 'sorry', 'actually'])

/** "Mm", "yeah, okay": the person is following along (2026-11-30). */
export function isBackchannel(heard: string): boolean {
    const got = words(heard)
    return got.length > 0 && got.length <= 4 && got.every((w) => BACKCHANNEL.has(w))
}

/** Enough words to count as the person cutting in, rather than a cough or a stray "uh"; "wait" alone is enough. */
export function isBargeIn(heard: string, speaking: string): boolean {
    if (hearsEcho(heard, speaking) || isBackchannel(heard)) return false
    const got = words(heard)
    return got.length >= 3 || STOP.has(got[0] ?? '')
}

// About how fast the voice speaks, to keep only what was said before a cut.
const WORDS_PER_SECOND = 2.6

/** The part of a reply spoken in `elapsedMs`, for the transcript when the person cuts in. */
export function spokenSoFar(text: string, elapsedMs: number): string {
    const all = text.trim().split(/\s+/)
    const n = Math.max(1, Math.floor((elapsedMs / 1000) * WORDS_PER_SECOND))
    return n >= all.length ? text.trim() : `${all.slice(0, n).join(' ')}…`
}

/**
 * What a reply got out before a cut (2026-11-30): the sentences it finished,
 * and the part of the one it was in. Nothing when none had started.
 */
export function spokenUpTo(started: readonly string[], currentSince: number, now: number): string {
    const last = started[started.length - 1]
    if (last === undefined) return ''
    return [...started.slice(0, -1), spokenSoFar(last, now - currentSince)].join(' ')
}

/** A reply as sentences, so the first one is spoken while the rest are made. */
export function sentences(text: string): string[] {
    return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)
}

export const HUDDLE_MAX_MS = 30 * 60 * 1000
