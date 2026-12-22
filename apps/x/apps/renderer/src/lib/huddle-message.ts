import type { spaces } from '@x/shared'
import { HUDDLE_RECAP_HEADINGS } from '@x/shared/dist/huddle-tasks.js'
import { isHuddleWarm, isHuddleWarmReply } from '@x/spaces-client/dist/huddle-ask.js'
import { isHuddleSession } from '@/lib/huddle-session'

// A huddle's messages read back into their parts (2026-12-01), so the app can
// draw them as cards while agents, the phone and older apps read the text.
// Anything that isn't exactly what was posted (it was edited) reads as null
// and stays text, so a card never leaves out what someone wrote.

/** The summary's headings, and what the card calls them: shared with the phone since 2026-12-12. */
export { HUDDLE_RECAP_HEADINGS }

export type HuddleRecap = { agentName: string; sections: Array<{ label: string; lines: string[] }> }
export type HuddleQuestion = { agentId: string; question: string; said: Array<{ who: 'me' | 'agent'; text: string }> }

/** `started`: the message that wakes the agent (2026-12-20). */
export type HuddleCardContent = { kind: 'started' } | { kind: 'recap'; recap: HuddleRecap } | { kind: 'question'; question: HuddleQuestion }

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

/**
 * The members a summary names (2026-12-20, group huddles): "Atlas, Nova and Sparta" is three. The text names
 * them and nothing else, so they are found by name, and a name may itself hold an "and". Who can't be
 * found (renamed since, the manager) stands under the name.
 */
export function huddleRecapAgents(agentName: string, memberNames: ReadonlyMap<string, string>): Array<{ id: string; name: string }> {
    const members = [...memberNames].map(([id, name]) => ({ id, name })).filter((m) => m.name)
    const exact = members.find((m) => m.name === agentName)
    if (exact) return [exact]
    const read = (text: string): Array<{ id: string; name: string }> | null => {
        for (const m of members) {
            if (text === m.name) return [m]
            const joint = [', ', ' and '].find((j) => text.startsWith(m.name + j))
            const rest = joint && read(text.slice(m.name.length + joint.length))
            if (rest) return [m, ...rest]
        }
        return null
    }
    const all = read(agentName)
    if (all) return all
    const parts = agentName.split(/, | and /).map((name) => members.find((m) => m.name === name) ?? { id: name, name })
    return parts.some((p) => memberNames.has(p.id)) ? parts : [{ id: agentName, name: agentName }]
}

type Said = Pick<spaces.Message, 'body' | 'author' | 'reactions'>

/** An agent's "Ready." to the message that woke it, which there is nothing to read in (2026-12-20). One someone reacted to stays. */
export function isHuddleReady(root: Said | null | undefined, reply: Said): boolean {
    return !!root && isHuddleWarm(root.body) && reply.author.memberId !== root.author.memberId && !reply.reactions?.length && isHuddleWarmReply(reply.body)
}

/** A huddle nobody asked the agent anything in: its thread holds the agent's "Ready." and nothing else. */
export function isHuddleQuiet(root: Pick<spaces.Message, 'body' | 'author' | 'replyCount' | 'replyAuthors'>): boolean {
    return root.replyCount === 1 && isHuddleWarm(root.body) && !root.replyAuthors?.includes(root.author.memberId)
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
