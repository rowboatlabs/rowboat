import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { LIVE_VOICES, isBuiltInVoice, type BuiltInVoice } from './huddle-live-gateway.js'
import { liveInstructions, type LiveHistoryItem } from './huddle-live.js'
import { isBackchannel } from './huddle-voice.js'

// A group huddle on GPT-Live (2026-12-23, feat/group-huddles-gpt-live, a prototype behind a flag;
// docs/huddles.md, "A group on GPT-Live"): one GPT-Live call per agent, since a call's voice is fixed
// when it starts. Only one of them has the floor: it alone hears the person and is heard. Who that is
// is decided here, from the words: the person names an agent, or the agent talking turns to another by
// name. GPT-Live never says a turn is over, so the end of one is its voice having gone quiet.

type Member = { id: string; name: string }

/** A voice this quiet for this long has finished its turn; shorter is a breath between sentences. */
export const TURN_QUIET_MS = 700
/** An agent named late in a sentence may have heard none of it: asked to answer once the person has been quiet this long. */
export const CUE_QUIET_MS = 1200
/** One chosen for them by the decision model heard none of it, and the choice came after a pause already: asked as good as at once. */
const CHOSEN_CUE_MS = 500
/** Agents talk among themselves for this many turns, then one turns back to the person. */
export const MAX_EXCHANGE = 8
/** Fewer words than this are an answer or a reaction to whoever just spoke. */
const MIN_OPEN_WORDS = 3
/** Words this long after the last ones are something new, not more of the same. */
const NEW_WORDS_MS = 1500

// Told apart by ear first: the two that start a list of agents are a man and a woman.
const VOICE_ORDER: readonly BuiltInVoice[] = ['meridian', 'gleam', 'vesper', 'halo', 'stone', 'willow', 'ripple', 'pearl', 'marin']

/** A GPT-Live voice each, no two alike: the one picked for an agent, else the next free one. */
export function liveRoomVoices(members: readonly Member[], picks: Readonly<Record<string, string>> = {}): Map<string, BuiltInVoice> {
    const voices = new Map<string, BuiltInVoice>()
    const taken = new Set<string>()
    const give = (id: string, voice: BuiltInVoice) => { voices.set(id, voice); taken.add(voice) }
    for (const { id } of members) {
        const pick = picks[id]
        if (isBuiltInVoice(pick) && !taken.has(pick)) give(id, pick)
    }
    for (const { id } of members) if (!voices.has(id)) give(id, VOICE_ORDER.find((v) => !taken.has(v)) ?? LIVE_VOICES[0])
    return voices
}

const wordsOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean)
const sentencesOf = (text: string) => text.split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean)
const OPENERS = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'so', 'and', 'but', 'well', 'alright', 'right', 'yeah', 'yes', 'no', 'cool', 'thanks', 'great', 'actually', 'then', 'now'])
// "Pearl said it's done" is about Pearl, not to Pearl.
const ABOUT = new Set(['s', 'said', 'says', 'is', 'was', 'has', 'had', 'did', 'does', 'will', 'told', 'thinks', 'and', 'or'])

const startsWith = (words: readonly string[], name: readonly string[], at = 0) => name.length > 0 && name.every((w, i) => words[at + i] === w)
const mentions = (words: readonly string[], name: readonly string[]) => words.some((_, i) => startsWith(words, name, i))

const startOf = (name: string) => /^[\p{L}\p{N}]+/u.exec(name.trim())?.[0] ?? ''
/**
 * The person's words with short names made whole, "Sparta" for sparta-cloud (2026-12-23): what the first
 * of a name is worth depends on the name ("Release Bot"), so it counts only where it is written as one:
 * a capital inside a sentence, or opening one and set off or asked something.
 */
export function withFullNames(text: string, team: readonly Member[]): string {
    const starts = team.map((m) => startOf(m.name).toLowerCase())
    return team.reduce((said, { name }, i) => {
        const short = starts[i]!
        if (short.length < 3 || short === wordsOf(name).join(' ') || starts.filter((s) => s === short).length > 1) return said
        const rest = wordsOf(name).slice(1).join(' ')
        return said.replace(new RegExp(`(?<![\\p{L}\\p{N}-])${short}(?![\\p{L}\\p{N}])`, 'giu'), (word: string, at: number) => {
            const after = said.slice(at + word.length)
            if (wordsOf(after).join(' ').startsWith(rest)) return word
            const opens = /(?:^|[.?!])\s*$/.test(said.slice(0, at))
            const named = opens ? /^(?:\s*[,?!]|\s+(?:can|could|would|you|are|do)\b)/i.test(after) : /^\p{Lu}/u.test(word)
            return named ? name : word
        })
    }, text)
}

/** Who a sentence is said to by opening with their name: "Hey Pearl, how's it going". */
function openedTo<M extends Member>(sentence: string, team: readonly M[]): M | null {
    const words = wordsOf(sentence)
    let at = 0
    while (at < words.length && OPENERS.has(words[at]!) && !team.some((m) => startsWith(words, wordsOf(m.name), at))) at++
    const named = team.find((m) => startsWith(words, wordsOf(m.name), at))
    if (!named) return null
    const next = words[at + wordsOf(named.name).length]
    // A comma right after the name settles it: "Pearl, and you?".
    const comma = sentence.indexOf(',', sentence.toLowerCase().indexOf(wordsOf(named.name)[0]!))
    if (comma > 0 && wordsOf(sentence.slice(0, comma)).length === at + wordsOf(named.name).length) return named
    // Only the name so far: whether it is to them or about them isn't said yet.
    if (next === undefined) return /[,?!.:]\s*$/.test(sentence) ? named : null
    return ABOUT.has(next) ? null : named
}

/** Who a sentence is said to by closing with their name: "what do you think, Pearl?". */
function closedTo<M extends Member>(sentence: string, team: readonly M[]): M | null {
    const comma = sentence.lastIndexOf(',')
    if (comma < 0) return null
    const tail = wordsOf(sentence.slice(comma + 1)).join(' ')
    return team.find((m) => wordsOf(m.name).join(' ') === tail) ?? null
}

/** The agent the person's words are for, when they name one; null leaves it with whoever has the floor. */
export function namedByPerson<M extends Member>(text: string, team: readonly M[]): M | null {
    for (const sentence of sentencesOf(text).reverse()) {
        const to = openedTo(sentence, team) ?? closedTo(sentence, team)
        if (to) return to
    }
    const words = wordsOf(text)
    const named = team.filter((m) => mentions(words, wordsOf(m.name)))
    return named.length === 1 ? named[0]! : null
}

const OTHER = /\bother (?:guy|agent|dude|fella|fellow|bot|man|woman|girl|lady)\b/i
/**
 * The agent meant by "the other guy" (2026-12-23, Gagan: asked what the other one was up to, "mimi
 * itself should have answered"): with two on the call, the one who wasn't just talking.
 */
export function otherMeant<M extends Member>(text: string, team: readonly M[], talked: string): M | null {
    const others = team.filter((m) => m.id !== talked)
    return others.length === 1 && OTHER.test(text) ? others[0]! : null
}

const TALK = String.raw`(?:talk|speak|chat|discuss|debate|argue|brainstorm|decide|figure|sort)`
const AMONG_THEM = new RegExp(String.raw`\b(?:each other|one another|among(?:st)? yourselves|between (?:yourselves|the two of you|you two)|talk (?:it|this|that) (?:over|through|out)|you (?:two|both|guys|all)\b.*\b${TALK})\b`, 'i')
const TALKS = new RegExp(String.raw`\b${TALK}\b`, 'i')
const ALL_OF_THEM = /\b(?:you (?:two|both|guys|all)|y'?all|both of you|(?:all|each) of you|everyone|everybody)\b/i
const GO_ON = /^\W*(?:(?:yeah|yes|ok|okay|no|please)\W+)*(?:go on|go ahead|keep going|carry on|continue)\b/i
/**
 * How many times the agents may turn to each other over what the person said (2026-12-23, Gagan: "I
 * wanted only Mimi to answer ... I don't want this unnecessary invocation"). None unless they asked for
 * it: the lot when told to talk among themselves, once each when all of them or another one is brought
 * up. Null leaves it as it was, for "go on". Held to here, since agents told not to still do.
 */
export function turnsBetween(text: string, team: readonly Member[], holder: string): number | null {
    if (GO_ON.test(text)) return null
    const words = wordsOf(text)
    const others = team.filter((m) => m.id !== holder)
    const broughtUp = others.filter((m) => mentions(words, wordsOf(m.name))).length
    if (AMONG_THEM.test(text) || (broughtUp > 0 && TALKS.test(text))) return MAX_EXCHANGE
    return ALL_OF_THEM.test(text) ? others.length : broughtUp
}

/** The other agent an agent's turn ends by turning to. Mentioning one is not enough: its instructions say how. */
export function passesTo<M extends Member>(text: string, team: readonly M[], self: string): M | null {
    const last = sentencesOf(text).at(-1)
    if (!last) return null
    const others = team.filter((m) => m.id !== self)
    return openedTo(last, others) ?? closedTo(last, others)
}

export type FloorMove = {
    to: string
    /** named: the person named them; chosen: they named nobody, and the decision model says it is theirs; passed: the agent talking turned to them. */
    why: 'named' | 'chosen' | 'passed'
    /** What was said to them. */
    words: string
    /** When what they are to answer ended, for the wait. */
    since: number
    /** The person asked all of them, and these haven't had the floor since. */
    left?: string[]
}
export type FloorTick = { move: FloorMove } | { cue: { to: string; words: string } } | { wrapUp: string } | { kept: string } | null

/**
 * Who has the floor, decided from words and the sound of the agent's voice. It only decides: the call
 * moves the microphone and the speakers. Times are the caller's, so it can be tested without waiting.
 */
export class RoomFloor {
    private person = ''
    private personAt = -Infinity
    private agent = ''
    private turn: { startedAt: number } | null = null
    private voiceAt = -Infinity
    private exchange = 0
    private allowed = 0
    /** Who hasn't had the floor since the person asked all of them something; empty when they didn't. */
    private left: string[] = []
    private owed: { words: string; at: number; quiet: number } | null = null
    private open = false
    /** Who was last heard, and who that was when the person's words began: what "the other one" is other than. */
    private spoke: string
    private talkedTo: string

    constructor(private readonly team: readonly Member[], public holder: string) {
        this.spoke = holder
        this.talkedTo = holder
    }

    /** True while the one with the floor is mid-turn. */
    get talking(): boolean {
        return this.turn !== null
    }

    /** More of the person's words. A move at once when they name someone, so the one they mean hears the rest. */
    heard(delta: string, now: number): FloorMove | null {
        if (now - this.personAt > NEW_WORDS_MS) {
            this.person = ''
            this.talkedTo = this.spoke
        }
        this.person += delta
        this.personAt = now
        if (this.owed) this.owed.words = this.person.trim()
        if (isBackchannel(this.person)) return null
        this.exchange = 0
        const said = withFullNames(this.person, this.team)
        const to = namedByPerson(said, this.team) ?? otherMeant(said, this.team, this.talkedTo)
        this.allow(said, to?.id ?? this.holder)
        this.open = !to && wordsOf(this.person).length >= MIN_OPEN_WORDS
        if (!to || to.id === this.holder) return null
        const words = this.person.trim()
        this.take(to.id)
        this.owed = { words, at: now, quiet: CUE_QUIET_MS }
        return { to: to.id, why: 'named', words, since: now }
    }

    /** What the agents may do among themselves about the person's words, once it is clear who has them. */
    private allow(said: string, holder: string): void {
        const turns = turnsBetween(said, this.team, holder)
        if (turns === null) return
        this.allowed = turns
        this.left = turns < MAX_EXCHANGE && ALL_OF_THEM.test(said) ? this.team.filter((m) => m.id !== holder).map((m) => m.id) : []
    }

    /** True while the person's latest words name nobody, so who they are for is worth asking. */
    get undecided(): boolean {
        return this.open
    }

    /** What the decision model says about the words so far. Too late once the one with the floor has begun to answer them. */
    chosen(id: string, now: number): FloorMove | null {
        this.open = false
        if (id === this.holder) return null
        if (this.turn && this.turn.startedAt > this.personAt) {
            // It is the other one's all the same, so the one answering may turn to them.
            this.allowed = Math.max(this.allowed, 1)
            return null
        }
        const words = this.person.trim()
        this.allow(withFullNames(this.person, this.team), id)
        this.take(id)
        this.owed = { words, at: now, quiet: CHOSEN_CUE_MS }
        return { to: id, why: 'chosen', words, since: this.personAt }
    }

    /** More of an agent's words; false when it doesn't have the floor, so nobody hears them. */
    said(id: string, delta: string): boolean {
        if (id !== this.holder) return false
        this.agent += delta
        return true
    }

    /** Called often: whether the voice of the one with the floor is sounding. */
    tick(now: number, loud: boolean): FloorTick {
        if (loud) {
            if (!this.turn) this.turn = { startedAt: now }
            this.voiceAt = now
            this.spoke = this.holder
            this.owed = null
            return null
        }
        if (this.owed && now - this.personAt >= this.owed.quiet) {
            const { words } = this.owed
            this.owed = null
            return { cue: { to: this.holder, words } }
        }
        if (!this.turn || now - this.voiceAt < TURN_QUIET_MS) return null
        const { startedAt } = this.turn
        this.turn = null
        const words = this.agent.trim()
        const to = passesTo(words, this.team, this.holder)
        if (!to) return null
        this.agent = ''
        // They cut in: it is theirs to say who goes next.
        if (this.personAt > startedAt && !isBackchannel(this.person)) return null
        if (++this.exchange > this.allowed) {
            this.exchange = 0
            if (this.allowed < MAX_EXCHANGE) {
                this.allowed = 0
                return { kept: this.holder }
            }
            return { wrapUp: this.holder }
        }
        const since = this.voiceAt
        this.take(to.id)
        this.left = this.left.filter((id) => id !== to.id)
        return { move: { to: to.id, why: 'passed', words, since, ...(this.left.length > 0 ? { left: this.left } : {}) } }
    }

    /** Given to someone by hand: a tapped tile, or an answer that is theirs to tell. */
    take(id: string): void {
        this.holder = id
        this.agent = ''
        this.turn = null
        this.owed = null
    }
}

// GPT-Live takes at most 500 tokens per message; this many characters stays under that.
const MAX_MESSAGE_CHARS = 1700

/** What an agent is told: its own call's instructions, then what being one of several changes. */
export function liveRoomInstructions(agent: Member & { briefing: string }, others: ReadonlyArray<Member & { about?: string }>, names: readonly string[] = []): string {
    const list = others.map((o) => `${o.name}${o.about ? ` (${o.about})` : ''}`).join('; ')
    const other = others[0]?.name ?? 'the other agent'
    return `${liveInstructions(agent.name, agent.briefing, names)}

This is a group call, and what follows comes before anything above it:
You are ${agent.name}. Also on the call: ${list}. Each of you has your own voice, your own work and your own view. Never speak as another agent, and never say what another one thinks or has done unless they said it on this call.

Your own checks: a question sent to ${agent.name}, and an answer from ${agent.name}, are you looking something up and what you found. Say "I'm looking into it" and "I found", never "I've asked ${agent.name}" or "${agent.name} says".

The floor: only one of you has it at a time. Messages starting with [floor] tell you when you have it and when you don't; they are never read out or mentioned. Without the floor, say nothing at all, not even "mm-hm", whatever you are told. With it, talk as usual.

What you missed is told to you when you get the floor, with who said it. Carry on from it; don't greet anyone again or repeat it.

Who you talk to: the person. What they say to you, you answer yourself, and then you stop or ask the person something. Don't bring ${others.length > 1 ? 'another agent' : other} in: not for a second opinion, not to be polite, not to check you agree, and not for small talk or jokes.

Turn to another agent only when one of these is true:
- The person asked you all to talk something over, or asked all of you something.
- What the person asked can only be answered by that agent: what they are doing, have done or think. Don't look it up or answer for them, even if you know.

To turn to them, say your own part in a sentence or two; your last sentence then opens with their name and is said to them, like "${other}, how does that look from your side?" That is how they get the floor. Then stop. Never open or close a sentence with another agent's name otherwise.

When another agent turns to you, answer what they asked and leave it there, for the person to say what's next, unless you are told someone is still to be heard. Only when the person asked you to talk it over do you carry on between you: react, agree or push back with a reason, and move it forward; no praise and no summing up. After a few turns each, or once you agree, turn to the person with what you landed on or a question for them.`
}

const lineOf = (line: HuddleLine) => `${line.who === 'you' ? 'The person' : line.who === 'agent' ? line.speaker?.name ?? 'An agent' : 'An answer that came back'}: ${line.text.trim()}`

/** Told to the agent that gets the floor: what was said since it last had it, the newest of it that fits. */
export function floorGiven(missed: readonly HuddleLine[], state = ''): string {
    const head = '[floor] You have the floor now.'
    const tail = state ? `\nCall state now: ${state.slice(0, 500)}` : ''
    const said = missed.filter((l) => l.text.trim()).map(lineOf).join('\n')
    if (!said) return head + tail
    const room = MAX_MESSAGE_CHARS - head.length - tail.length - 40
    return `${head} Said while you were quiet:\n${said.length > room ? `…${said.slice(-room)}` : said}${tail}`
}

export const floorTaken = (holder: string) => `[floor] ${holder} has the floor now. Stop talking and stay silent until you are told you have it.`

/** Said to the agent another one turned to. */
export const passedCue = (from: string, words: string, left: readonly string[] = []) => `${from} just turned to you and said: "${words.slice(-900)}" Answer ${from} out loud now, as yourself.${left.length > 0 ? ` The person asked all of you, and ${left.join(' and ')} ${left.length > 1 ? 'are' : 'is'} still to be heard: when you have said your part, turn to ${left[0]} by name.` : ''}`

/** Said to the agent the person named, when it hasn't answered by itself. */
export const namedCue = (words: string) => `The person just said to you: "${words.slice(-900)}" Answer them now yourself, unless you already are.`

export const WRAP_UP_CUE = 'You have all gone back and forth long enough. Turn to the person now: say in a sentence where you landed, and ask what they think. Don’t pass it to another agent.'

/** Told, silently, to an agent that turned to another when nobody asked for it. */
export const keptNote = (holder: string) => `[floor] You still have the floor, ${holder}: the person is talking to you, so no other agent was brought in. Say nothing about it, wait for the person, and answer them yourself.`

const MAX_HISTORY_ITEMS = 100
const MAX_HISTORY_CHARS = 18_000

/** The conversation so far for one agent's call started again: only its own lines are its own words. */
export function liveRoomHistory(lines: readonly HuddleLine[], self: string): LiveHistoryItem[] {
    const items: LiveHistoryItem[] = []
    let chars = 0
    for (let i = lines.length - 1; i >= 0 && items.length < MAX_HISTORY_ITEMS; i--) {
        const line = lines[i]!
        const own = line.who === 'agent' && line.speaker?.id === self
        const text = own || line.who === 'you' ? line.text : lineOf(line)
        if (chars + text.length > MAX_HISTORY_CHARS) break
        chars += text.length
        items.unshift({ role: line.who === 'you' ? 'user' : own ? 'assistant' : 'developer', text })
    }
    return [...items, { role: 'developer', text: 'Your connection dropped for a moment and is back; this is the same call going on. Say nothing until a [floor] message says you have the floor, and don’t greet anyone again.' }]
}
