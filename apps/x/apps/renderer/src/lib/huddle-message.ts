import type { spaces } from '@x/shared'
import { isHuddleSession } from '@/lib/huddle-session'

// A huddle's messages read back into their parts (2026-12-01), so the app can
// draw them as cards while agents, the phone and older apps read the text.
// Anything that isn't exactly what was posted (it was edited) reads as null
// and stays text, so a card never leaves out what someone wrote.

/** The summary's headings, and what the card calls them. */
export const HUDDLE_RECAP_HEADINGS = [
    { key: 'done', heading: 'Done since last time', label: 'Done' },
    { key: 'broken', heading: 'Still broken', label: 'Still broken' },
    { key: 'asked', heading: 'Asked for', label: 'Asked for' },
] as const

export type HuddleRecap = { agentName: string; sections: Array<{ label: string; lines: string[] }> }
export type HuddleQuestion = { agentId: string; question: string; said: Array<{ who: 'me' | 'agent'; text: string }> }

export type HuddleCardContent = { kind: 'recap'; recap: HuddleRecap } | { kind: 'question'; question: HuddleQuestion }

/** The summary that starts a huddle's thread (lib/huddle-post.ts, huddleRootBody). */
export function parseHuddleRecap(message: Pick<spaces.Message, 'body' | 'session'>): HuddleRecap | null {
    if (!isHuddleSession(message.session)) return null
    const [head, ...parts] = message.body.trim().split(/\n{2,}/)
    const agentName = /^\*\*Huddle with (.+)\*\*$/.exec(head ?? '')?.[1]
    if (!agentName) return null
    const sections: HuddleRecap['sections'] = []
    for (const part of parts) {
        const [title, ...items] = part.split('\n')
        const label = HUDDLE_RECAP_HEADINGS.find((h) => title === `**${h.heading}**`)?.label
        if (!label || items.length === 0 || !items.every((l) => l.startsWith('- '))) return null
        sections.push({ label, lines: items.map((l) => l.slice(2)) })
    }
    return { agentName, sections }
}

const QUESTION_RE = /^\[@[^\]]+\]\(#member:([^)]+)\) a question from our huddle\. Answer in a few plain sentences\.$/
const READ_ONLY = 'This is read-only: don’t change any files, open PRs or issues, or post anywhere else.'
const CONTEXT = 'For context, the last of what we said (speech-to-text, so words may be off):'

/** A question sent to the agent during a huddle (lib/huddle-ask.ts, huddleQuestionBody). */
export function parseHuddleQuestion(body: string): HuddleQuestion | null {
    const [head, rule, ...rest] = body.trim().split(/\n{2,}/)
    const agentId = QUESTION_RE.exec(head ?? '')?.[1]
    if (!agentId || rule !== READ_ONLY) return null
    const at = rest.findIndex((p) => p.startsWith(CONTEXT))
    const question = rest.slice(0, at < 0 ? undefined : at).join('\n\n').trim()
    if (!question) return null
    const said: HuddleQuestion['said'] = []
    if (at >= 0) {
        for (const line of rest.slice(at).join('\n').split('\n').slice(1)) {
            if (!line.startsWith('>')) return null
            const text = line.replace(/^>\s?/, '')
            const turn = /^([^:]{1,60}): (.*)$/.exec(text)
            // A turn can be cut at the front, and can run over lines.
            if (turn) said.push({ who: turn[1] === 'Me' ? 'me' : 'agent', text: turn[2]! })
            else if (said.length > 0) said[said.length - 1]!.text += ` ${text}`
            else if (text.trim()) said.push({ who: 'me', text: `…${text}` })
        }
    }
    return { agentId, question, said }
}
