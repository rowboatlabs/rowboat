// Quick responses (2026-11-30, the user: "a very quick message like, 'Okay, I'm
// looking into it' … which ensures the human that the agent is actually doing
// the work"). Short lines the agent says while an answer is on its way, made
// once in its voice and kept, so one plays with no server call. Rules: only
// after a question or a request, never over the person, and a "looking" line
// only while something really is being looked up. They are not part of the
// transcript, so the extractor never reads them as work.

export type QuickKind = 'ack' | 'slow' | 'looking' | 'long' | 'goOn' | 'failed'

export const QUICK_LINES: Record<QuickKind, readonly string[]> = {
    /** A reply is being made. */
    ack: ['Okay, let me see.', 'Sure, one second.', 'Okay, let me think.', 'Right, give me a second.'],
    /** The reply itself is taking long. */
    slow: ['Just a second, I’m still with you.'],
    /** A question is out with the agent. */
    looking: ['Still looking into it, give me a few seconds.', 'I’m still looking, hold on a few seconds.'],
    long: ['Still on it, this one is taking a bit longer.', 'I’m still checking, I’ll tell you as soon as I have it.'],
    /** It said it would see, and had nothing to add. */
    goOn: ['Okay, go on.'],
    failed: ['Sorry, I couldn’t answer that just now.'],
}

/** The reply gets this long to start before the quick line goes first. */
export const ACK_MS = 700
export const SLOW_MS = 8_000
/** The room has been quiet this long before "still looking". */
export const NUDGE_QUIET_MS = 4_000
const LOOKING_MS = 8_000
const LONG_MS = 25_000
const REPEAT_MS = 30_000

const OPENERS = /^(?:(?:hey|hi|okay|ok|so|and|but|well|um|uh|also|now|right|yeah|please|then|alright)[\s,]+)*(?:what|what's|whats|how|how's|why|where|where's|when|who|who's|which|whose|can|could|would|will|should|do|does|did|is|are|was|were|am|have|has|had|any|tell|show|check|look|find|explain|give|see if|let's see|let me know|summari[sz]e|walk|remind|go over|help)\b/i
const REQUESTS = /\b(?:can|could|would|will) you\b|\btell me\b|\blet me know\b|\bdo you (?:know|think|remember)\b|\bi want you to\b|\bi need you to\b|\bplease\b/i

/** True when what was said asks for something back, so silence would feel like a dropped call. */
export function wantsReply(text: string, agentName: string): boolean {
    const said = text.trim()
    if (!said) return false
    if (/\?["'”’)]?\s*$/.test(said)) return true
    // A long turn ends on its point: only the last sentence decides.
    const last = said.split(/(?<=[.!?])\s+/).pop() ?? said
    if (OPENERS.test(last) || REQUESTS.test(last)) return true
    const name = agentName.trim().toLowerCase()
    return name.length > 1 && new RegExp(`^(?:hey |hi |okay |ok )?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(last)
}

/** The "still looking" line due for a question out since `askedAt`, with `said` already given. */
export function dueNudge(askedAt: number, said: number, now: number): 'looking' | 'long' | null {
    const out = now - askedAt
    if (said === 0) return out >= LOOKING_MS ? 'looking' : null
    return out >= LONG_MS + REPEAT_MS * (said - 1) ? 'long' : null
}

/** The next line of a kind: each in turn, so the same one isn't heard twice running. */
export function nextLine(kind: QuickKind, used: Map<QuickKind, number>, ready: (text: string) => boolean): string | null {
    const lines = QUICK_LINES[kind].filter(ready)
    if (lines.length === 0) return null
    const n = used.get(kind) ?? 0
    used.set(kind, n + 1)
    return lines[n % lines.length]!
}
