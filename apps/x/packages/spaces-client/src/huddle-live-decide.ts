import type { HuddleLine } from '@x/shared/dist/huddle.js'

// Who the person is talking to when they name nobody (2026-12-23, Gagan: "in this case we are mostly
// speaking to the model which prev responded"). A decision model is asked one yes/no question per agent
// rather than to choose between them, which OpenAI's own group call found more often right (11 of 12
// against 8). Names still come first, in huddle-live-room.ts: they are instant and free.

type Member = { id: string; name: string; about?: string }
export type Decision = { input: string; questions: string[] }

const MAX_LINES = 10
const MAX_LINE_CHARS = 400
const MAX_INPUT_CHARS = 7_500

/** An agent this likely is the one; under it, nobody clearly is. OpenAI's example uses the same. */
export const SURE = 0.6
/** And by this much over the one with the floor: a wrong move is worse than none. */
export const LEAD = 0.15

/** What the model is asked: who is on the call, the last of what was said, and one question for each agent. */
export function speakerDecision(team: readonly Member[], lines: readonly HuddleLine[], holder: string): Decision {
    const who = team.map((m) => `- ${m.name}${m.about ? `: ${m.about.slice(0, 200)}` : ''}`).join('\n')
    const said = lines.filter((l) => l.text.trim()).slice(-MAX_LINES)
        .map((l) => `${l.who === 'you' ? 'Person' : l.who === 'agent' ? l.speaker?.name ?? 'Agent' : 'An answer that came back'}: ${l.text.trim().slice(-MAX_LINE_CHARS)}`).join('\n')
    const last = team.find((m) => m.id === holder)?.name ?? 'nobody'
    const head = `A live voice call between a person and their AI agents.\n\nThe agents:\n${who}\n\nLast to talk with the person: ${last}\n\nThe call so far, newest last:\n`
    return {
        input: head + said.slice(-(MAX_INPUT_CHARS - head.length)),
        questions: team.map((m) => `The person has just spoken. Should ${m.name} be the one to answer? Yes if it is about them or their own work, even unnamed ("the other one", "what is he up to"), or answers or follows up on what they just said. Small talk, a reply or a reaction: yes only for ${last}. No if another agent on the call is clearly the better one to answer.`),
    }
}

/** Who the scores give the floor to: another agent only when it is likely, and clearly likelier than the one who has it. */
export function speakerFrom(team: readonly Member[], scores: ReadonlyArray<number | null>, holder: string): string {
    let best = -1
    team.forEach((_, i) => { if ((scores[i] ?? 0) > (scores[best] ?? 0)) best = i })
    const top = team[best]
    if (!top || top.id === holder) return holder
    const has = scores[team.findIndex((m) => m.id === holder)] ?? 0
    return scores[best]! >= SURE && scores[best]! - has >= LEAD ? top.id : holder
}

/** The same decision for a chat model, where no decision model is served: it answers with a number. */
export const askForNumber = (decision: Decision) => ({
    system: 'You decide who answers next on a voice call. Reply with one number and nothing else: the number of the question whose answer is most clearly yes, or 0 if none is.',
    prompt: `${decision.input}\n\n${decision.questions.map((q, i) => `${i + 1}. ${q}`).join('\n')}`,
})
/** A chat model's number as scores: sure of one, or of none. */
export function scoresFromNumber(reply: string, count: number): number[] | null {
    const n = /^\D{0,3}(\d+)\D*$/.exec(reply.trim())
    if (!n || Number(n[1]) > count) return null
    return Array.from({ length: count }, (_, i) => (i + 1 === Number(n[1]) ? 0.9 : 0.1))
}
