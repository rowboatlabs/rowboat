import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { isBackchannel } from './huddle-voice.js'

// A GPT-Live call's transcript (2026-12-02, exp/huddles-gpt-live): GPT-Live
// sends each side's words in pieces, with where they fall on the call's
// timeline, and never says a turn is over. Both can talk at once. This puts
// the pieces into the same lines the classic call keeps, which the captions,
// the backend and the extractor read: a speaker's words go on their line
// until they pause, or the other side takes a real turn after them.

// A pause this long starts a new line for the same speaker.
const NEW_LINE_GAP_MS = 1500

export type LiveSpeaker = 'you' | 'agent'
type Open = { line: number; endMs: number }

export class LiveTranscript {
    private readonly all: HuddleLine[] = []
    // Where each line starts on the call's timeline; an answer has the time it was added.
    private readonly startsAt: number[] = []
    private readonly open: Partial<Record<LiveSpeaker, Open>> = {}

    /** The lines so far; a new array whenever they change. */
    get lines(): HuddleLine[] {
        return [...this.all]
    }

    /**
     * Adds a piece of one side's words; true when it changed the lines. `speaker`: which agent, in a
     * group (2026-12-23); another one's words are always a new line.
     */
    add(who: LiveSpeaker, delta: string, startMs: number, endMs: number, speaker?: { id: string; name: string }): boolean {
        if (!delta) return false
        const open = this.open[who]
        if (open && this.all[open.line]!.speaker?.id === speaker?.id && this.continues(who, open, startMs)) {
            const line = this.all[open.line]!
            this.all[open.line] = { ...line, text: line.text + delta }
            open.endMs = Math.max(open.endMs, endMs)
            return true
        }
        // A new line starts with its words, not the space before them.
        const text = delta.trimStart()
        if (!text) return false
        this.open[who] = { line: this.all.length, endMs }
        this.all.push({ who, text, ...(speaker ? { speaker } : {}) })
        this.startsAt.push(startMs)
        return true
    }

    /** An answer from the agent, told at `atMs`: the agent's next words are a new line after it. */
    addAnswer(text: string, atMs: number): void {
        this.all.push({ who: 'answer', text })
        this.startsAt.push(atMs)
        delete this.open.agent
    }

    /** The person's line still being said, if any, and how long since its last words. */
    openLine(who: LiveSpeaker): { text: string; endMs: number } | null {
        const open = this.open[who]
        return open ? { text: this.all[open.line]!.text, endMs: open.endMs } : null
    }

    /** The lines as the transcript keeps them: trimmed, none empty. */
    final(): HuddleLine[] {
        return this.all.map((l) => ({ ...l, text: l.text.trim() })).filter((l) => l.text)
    }

    private continues(who: LiveSpeaker, open: Open, startMs: number): boolean {
        if (startMs - open.endMs > NEW_LINE_GAP_MS) return false
        // The other side spoke after these words ended, and not only "mm-hm": that was a turn, so this is a new one.
        for (let i = open.line + 1; i < this.all.length; i++) {
            const line = this.all[i]!
            if (line.who !== who && this.startsAt[i]! >= open.endMs && !isBackchannel(line.text)) return false
        }
        return true
    }
}
