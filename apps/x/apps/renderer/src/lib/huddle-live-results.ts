import type { HuddleToolEvent } from '@x/shared/dist/huddle.js'

// Faster results on GPT-Live (2026-12-02, phase 2 of exp/huddles-gpt-live): a
// handover's tool does its work part-way through the backend turn, and the
// turn then spends another model call putting it into words. For what a tool
// did to the list, or a question sent to the agent, the words are known the
// moment it is done, so they go to the voice then. The turn's own words follow
// as context, or are said when they ask something.

const KIND = { pr: 'a PR', issue: 'an issue' } as const

/** What to tell the voice as soon as a tool has done this; null when only the turn's own words will do. */
/** `nameOf`: an agent's name by id, in a call with the manager, so the voice says who was asked. */
export function quickResult(event: HuddleToolEvent, nameOf?: (id: string) => string | undefined): string | null {
    switch (event.type) {
        case 'task_added':
            return `Added "${event.task.title}" to the list as ${KIND[event.task.kind]}.`
        case 'task_edited':
            return event.patch.title ? `Changed it on the list: now "${event.patch.title}".` : event.patch.kind ? `Changed it on the list to ${KIND[event.patch.kind]}.` : 'Changed it on the list.'
        case 'task_removed':
            return 'Took it off the list.'
        case 'asked':
            {
                const who = event.agentId ? nameOf?.(event.agentId) : undefined
                return `Sent ${who ?? 'the coding agent'} the question "${event.question}". ${who ? `${who} is` : "It's"} checking in the background; the answer comes in a minute or so.`
            }
        case 'cancelled':
            return 'Stopped that check.'
        case 'lookup':
            return null
        case 'end_call':
            return 'They said yes to ending the call. Say a short, warm goodbye in a few words; the call ends when you finish.'
    }
}

/** True when the turn's own words ask them something, so they are said even after a quick result. */
export const asksSomething = (reply: string) => /\?\s*["'”’)]?\s*$|\?\s/.test(reply.trim())
