import { mentionToken } from '@x/shared/dist/spaces.js'
import { invokeSpace } from '@/lib/spaces-invoke'

// Huddles phase 3 (2026-11-24, docs/huddles.md): a question about the code goes
// to the agent itself, in the background, while the call goes on. It is asked
// in the owner's DM with the agent — private, since a DM with an agent is its
// owner's alone (Harbor spec §4) — and marked read-only: the message says so,
// and a local Claude Code agent also has its edits refused for that turn
// (HUDDLE_QUESTION_OPTION in core's local-agents.ts). The answer is the
// agent's reply in that thread. Since 2026-11-25 a huddle's questions share
// one thread, so they share one agent session.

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

/** Where a huddle's questions go: one thread in the owner's DM with the agent. */
export type HuddleQuestionThread = { spaceId: string; rootMessageId: string }

/**
 * Posts a question: the first of a huddle starts a thread in the DM, the rest
 * reply in it, so a local agent answers them all in one coding session
 * (local-agents.ts keeps a session per thread) and remembers what it already
 * read (2026-11-25, the user: "ideally, we want the messages to be sent in
 * the same session").
 */
export async function postHuddleQuestion(input: { orgId: string; agent: HuddleAgentRef; question: string; thread?: HuddleQuestionThread }): Promise<{ thread: HuddleQuestionThread; offset: number }> {
    const { orgId, agent } = input
    const spaceId = input.thread?.spaceId ?? (await window.ipc.invoke('spaces:openDirect', { orgId, memberId: agent.id })).space.id
    const { message } = await invokeSpace('spaces:postMessage', {
        orgId,
        spaceId,
        body: huddleQuestionBody(agent, input.question),
        ...(input.thread ? { threadRoot: input.thread.rootMessageId } : {}),
        agentOptions: { [agent.id]: { ...HUDDLE_QUESTION_OPTION } },
    })
    return { thread: input.thread ?? { spaceId, rootMessageId: message.id }, offset: message.offset }
}

/** The agent's first reply in the thread after the question, or a rejection when it doesn't answer in time. */
export async function waitForHuddleAnswer(input: { orgId: string; agent: HuddleAgentRef; thread: HuddleQuestionThread; after: number; signal?: AbortSignal; pollMs?: number; timeoutMs?: number }): Promise<string> {
    const { orgId, agent, thread, signal } = input
    const deadline = Date.now() + (input.timeoutMs ?? TIMEOUT_MS)
    while (Date.now() < deadline) {
        await wait(input.pollMs ?? POLL_MS, signal)
        const page = await window.ipc.invoke('spaces:listThread', { orgId, spaceId: thread.spaceId, rootMessageId: thread.rootMessageId }).catch(() => null)
        const reply = page?.messages.find((m) => m.author.memberId === agent.id && m.offset > input.after && m.body.trim())
        if (reply) return reply.body.trim().slice(0, MAX_ANSWER_CHARS)
    }
    throw new Error(`${agent.name} didn’t answer in time; its machine may be offline`)
}

/** Asks the agent in its owner's DM (in `thread` when given) and resolves with its reply. */
export async function askAgent(input: { orgId: string; agent: HuddleAgentRef; question: string; thread?: HuddleQuestionThread; signal?: AbortSignal; pollMs?: number; timeoutMs?: number }): Promise<string> {
    const { thread, offset } = await postHuddleQuestion(input)
    return waitForHuddleAnswer({ ...input, thread, after: offset })
}
