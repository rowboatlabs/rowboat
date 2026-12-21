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

// ElevenLabs' own Infinity voices, all American (2026-12-21, Arjun asked for top American-accent
// voices): the most-used ones in its library verified on HUDDLE_ROOM_VOICE_MODEL, then Vasco and
// Elise for Finn and Bella, too expressive for a working agent, and Derek for Adam, by Arjun's ear.
// Women and men in turn so the next voice along, taken when one is in use, sounds unlike it. Several
// of the last set weren't verified on that model. The Default voices stop working on 2026-12-31.
const ROOM_VOICES = [
    '56AoDkrOh6qfVPDXZ7Pt', // Cassidy, crisp, direct and clear
    'pjqwOzrEUZ3n3m4rMWWL', // Vasco, grounded and natural
    'aMSt68OGf4xUZAnLpTU8', // Juniper, grounded and professional
    'XA2bIQ92TabjGbpO2xRr', // Jerry, calm and expressive
    'eLDc7xhWxG2FElT3kUTj', // Janet, professional and neutral
    'gs0tAILXbY5DNrJrsM6F', // Jeff, classy and resonant
    'Ng8oJ3Hj1kURqJwllJll', // Elise, gentle and professional
    'E5vwBa1swCEXshQFkLEu', // Derek, helpful and patient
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
