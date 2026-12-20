import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { spokenSoFar } from './huddle-voice.js'

// A group huddle as a room (2026-12-20, Gagan: "I want these guys to have a back-and-forth
// conversation and I should be able to hear that", and no calling on each one by name first). The
// talker writes what is said next as a short script, each turn opened by its speaker's name in
// brackets, and the call says each part in that agent's own voice. It runs on our own speech loop
// rather than GPT-Live, which can't be kept quiet, never says when a turn ends, and is held to two
// calls a person by the gateway: a room needs one hand on who talks.

type Member = { id: string; name: string }

/** A room fits this many agents: each is a tile, and a voice that has to be told from the others. */
export const MAX_ROOM = 5

// ElevenLabs' own voices, told apart by ear: no two neighbours share an accent and a register. Its
// Infinity voices (2026-12-20): the Default ones these stand in for stop working on 2026-12-31.
const ROOM_VOICES = [
    'AaOhDHYJ1XLZk74lXhdE', // Caleb, trusted guide
    'g7LVvkPWALzPxOQbF6OE', // Jade, upbeat and natural
    '6WwXjDDEMyNmFG95zycZ', // Eldrin, British baritone
    'QtY3JBOUKEB5xzrRfOKc', // Maisie, friendly and casual
    'jSuBIjxMKhqIfb0wCK1F', // Baxter, Australian, dry and calm
    'BFd5oBc2DDna33pSi4Gf', // Alicia, polished anchor
    'l7kNoIfnJKPg7779LI2t', // Eddie, natural and helpful
    'WQP7cQUF5aAS6Axh5yaa', // Elara, crisp narrator
] as const

/** A voice each, no two alike: picked from the agent's id, so it sounds the same in every huddle unless another on the call has it. */
export function roomVoices(members: readonly Member[]): Map<string, string> {
    const taken = new Set<number>()
    const voices = new Map<string, string>()
    for (const { id } of members) {
        let at = [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % ROOM_VOICES.length
        while (taken.has(at) && taken.size < ROOM_VOICES.length) at = (at + 1) % ROOM_VOICES.length
        taken.add(at)
        voices.set(id, ROOM_VOICES[at]!)
    }
    return voices
}

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/**
 * A streamed sentence as who says what: "[mimi] Agreed. " is mimi's, and one with no name goes on
 * with whoever was talking. A name that isn't on the call is not read out; its words go to the
 * speaker before it. The person's own lines, should it write any, are dropped.
 */
export function roomParts<M extends Member>(team: readonly M[], text: string, current: M): Array<{ speaker: M; text: string }> {
    const out: Array<{ speaker: M; text: string }> = []
    let speaker: M | null = current
    const add = (words: string) => {
        const said = words.replace(/^[\s:–—-]+/, '').trim()
        if (speaker && said && !/^silent[.!]?$/i.test(said)) out.push({ speaker, text: said })
    }
    let from = 0
    for (const tag of text.matchAll(/\[([^\][]{1,80})\]/g)) {
        add(text.slice(from, tag.index))
        from = tag.index + tag[0].length
        const name = plain(tag[1]!)
        const named = team.find((m) => plain(m.name) === name)
        if (named) speaker = named
        else if (['you', 'person', 'user', 'me'].includes(name)) speaker = null
    }
    add(text.slice(from))
    return out
}

/**
 * The transcript with a sentence that has just begun to sound. Lines are written as they are said,
 * not as they are made, so a long back-and-forth is never shown, or kept, before it is heard.
 */
export function sayLine(lines: readonly HuddleLine[], speaker: Member, text: string): HuddleLine[] {
    const last = lines[lines.length - 1]
    if (last?.who === 'agent' && last.speaker?.id === speaker.id) return [...lines.slice(0, -1), { ...last, text: `${last.text} ${text}` }]
    return [...lines, { who: 'agent', text, speaker: { id: speaker.id, name: speaker.name } }]
}

/** The transcript when the person cuts in: the sentence that was sounding keeps the part it got out. */
export function cutLine(lines: readonly HuddleLine[], sentence: string, elapsedMs: number): HuddleLine[] {
    let at = lines.length - 1
    while (at >= 0 && !(lines[at]!.who === 'agent' && lines[at]!.text.endsWith(sentence))) at--
    if (at < 0) return [...lines]
    const line = lines[at]!
    const text = `${line.text.slice(0, line.text.length - sentence.length)}${spokenSoFar(sentence, elapsedMs)}`
    return lines.map((l, i) => (i === at ? { ...l, text } : l))
}

/**
 * Who a task picked out after the call is for: the agent who answered the words it came from. The
 * extractor isn't asked, and every one used to go to the first agent on the team (2026-12-20).
 */
export function taskAgent(lines: readonly HuddleLine[], quote: string): string | null {
    const words = (t: string) => t.toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean)
    const asked = words(quote)
    if (asked.length === 0) return null
    let best = { at: -1, share: 0.6 }
    lines.forEach((l, at) => {
        if (l.who !== 'you') return
        const said = new Set(words(l.text))
        const share = asked.filter((w) => said.has(w)).length / asked.length
        // The latest wins: what was said last is what stands.
        if (share >= best.share) best = { at, share }
    })
    if (best.at < 0) return null
    return lines.slice(best.at + 1).find((l) => l.who === 'agent' && l.speaker)?.speaker?.id ?? null
}
