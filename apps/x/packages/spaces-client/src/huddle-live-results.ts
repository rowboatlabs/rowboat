import type { HuddleToolEvent } from '@x/shared/dist/huddle.js'

// Faster results on GPT-Live (2026-12-02, phase 2 of exp/huddles-gpt-live): a
// handover's tool does its work part-way through the backend turn, and the
// turn then spends another model call putting it into words. For what a tool
// question sent to the agent, the words are known the moment it is done, so
// they go to the voice then. The turn's own words follow
// as context, or are said when they ask something.

/** What to tell the voice as soon as a tool has done this; null when only the turn's own words will do. */
/** `nameOf`: an agent's name by id, in a call with the manager, so the voice says who was asked.
    `self`: the agent whose voice it is, in a group: what is asked of it is it looking into it itself (2026-12-23, Gagan: "it should say I'm looking into it"). */
export function quickResult(event: HuddleToolEvent, nameOf?: (id: string) => string | undefined, self?: string): string | null {
    switch (event.type) {
        case 'asked':
            {
                if (self && event.agentId === self) return `You are looking into "${event.question}" yourself now; you'll have it in a minute or so. Say that you're looking into it, as "I", never that you asked anyone.`
                const who = event.agentId ? nameOf?.(event.agentId) : undefined
                return `Sent ${who ?? 'the coding agent'} the question "${event.question}". ${who ? `${who} is` : "It's"} checking in the background; the answer comes in a minute or so.`
            }
        case 'cancelled':
            return 'Stopped that check.'
        case 'lookup':
        case 'did':
            return null
        case 'draw':
            return `Drew ${event.label} on the whiteboard; it is on their screen now. Say in a few words what you drew.`
        case 'end_call':
            return 'They said yes to ending the call. Say a short, warm goodbye in a few words; the call ends when you finish.'
    }
}

/** True when the turn's own words ask them something, so they are said even after a quick result. */
export const asksSomething = (reply: string) => /\?\s*["'”’)]?\s*$|\?\s/.test(reply.trim())
