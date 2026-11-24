import { mentionToken } from '@x/shared/dist/spaces.js'
import { invokeSpace } from '@/lib/spaces-invoke'

// Huddles phase 3 (2026-11-24, docs/huddles.md): a question about the code goes
// to the agent itself, in the background, while the call goes on. It is asked
// in the owner's DM with the agent — private, since a DM with an agent is its
// owner's alone (Harbor spec §4) — and marked read-only: the message says so,
// and a local Claude Code agent also has its edits refused for that turn
// (HUDDLE_QUESTION_OPTION in core's local-agents.ts). The answer is the
// agent's reply in that thread.

export const HUDDLE_QUESTION_OPTION = { huddle: 'question' } as const
const POLL_MS = 3000
// Long enough for a hosted agent's machine to wake and a coding agent to read around.
const TIMEOUT_MS = 5 * 60 * 1000
const MAX_ANSWER_CHARS = 4000

export type HuddleAgentRef = { id: string; name: string }

export function huddleQuestionBody(agent: HuddleAgentRef, question: string): string {
    return [
        `${mentionToken({ kind: 'member', id: agent.id, label: agent.name })} a question from our huddle. Answer in a few plain sentences.`,
        'This is read-only: don’t change any files, open PRs or issues, or post anywhere else.',
        question.trim(),
    ].join('\n\n')
}

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('The huddle ended')) }, { once: true })
})

/** Asks the agent in its owner's DM and resolves with its reply, or rejects when it doesn't answer in time. */
export async function askAgent(input: { orgId: string; agent: HuddleAgentRef; question: string; signal?: AbortSignal; pollMs?: number; timeoutMs?: number }): Promise<string> {
    const { orgId, agent, signal } = input
    const { space } = await window.ipc.invoke('spaces:openDirect', { orgId, memberId: agent.id })
    const { message } = await invokeSpace('spaces:postMessage', {
        orgId,
        spaceId: space.id,
        body: huddleQuestionBody(agent, input.question),
        agentOptions: { [agent.id]: { ...HUDDLE_QUESTION_OPTION } },
    })
    const deadline = Date.now() + (input.timeoutMs ?? TIMEOUT_MS)
    while (Date.now() < deadline) {
        await wait(input.pollMs ?? POLL_MS, signal)
        const page = await window.ipc.invoke('spaces:listThread', { orgId, spaceId: space.id, rootMessageId: message.id }).catch(() => null)
        const reply = page?.messages.find((m) => m.author.memberId === agent.id && m.body.trim())
        if (reply) return reply.body.trim().slice(0, MAX_ANSWER_CHARS)
    }
    throw new Error(`${agent.name} didn’t answer in time; its machine may be offline`)
}
