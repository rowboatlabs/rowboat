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

/** Enough words to count as the person cutting in, rather than a cough or a stray "uh". */
export function isBargeIn(heard: string, speaking: string): boolean {
    return words(heard).length >= 3 && !isEcho(heard, speaking)
}

// About how fast the voice speaks, to keep only what was said before a cut.
const WORDS_PER_SECOND = 2.6

/** The part of a reply spoken in `elapsedMs`, for the transcript when the person cuts in. */
export function spokenSoFar(text: string, elapsedMs: number): string {
    const all = text.trim().split(/\s+/)
    const n = Math.max(1, Math.floor((elapsedMs / 1000) * WORDS_PER_SECOND))
    return n >= all.length ? text.trim() : `${all.slice(0, n).join(' ')}…`
}

/** A reply as sentences, so the first one is spoken while the rest are made. */
export function sentences(text: string): string[] {
    return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean)
}

export const HUDDLE_MAX_MS = 30 * 60 * 1000
