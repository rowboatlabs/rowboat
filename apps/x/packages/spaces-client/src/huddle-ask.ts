import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { mentionToken } from '@x/shared/dist/spaces.js'
import type { HuddleSpaces } from './huddle-spaces.js'

// Huddles phase 3 (2026-11-24, docs/huddles.md): a question about the code goes
// to the agent itself, in the background, while the call goes on. It is asked
// in the owner's DM with the agent — private, since a DM with an agent is its
// owner's alone (Harbor spec §4) — and marked read-only: the message says so,
// and a local Claude Code agent also has its edits refused for that turn
// (HUDDLE_QUESTION_OPTION in core's local-agents.ts). The answer is the
// agent's reply in that thread. Since 2026-11-25 a huddle's questions share
// one thread, so they share one agent session. In spaces-client since
// 2026-12-12, so the phone asks the same way: each app hands in its org
// (huddle-spaces.ts). Since 2026-12-20 a call started from a Space asks in
// one thread in that Space, every agent asked in the same thread ("huddle
// clarification" in rowboat, Arjun and Gagan): a space's own agent takes no DM
// (Harbor spec §8), so a huddle with one could ask nothing, and a call can now
// ask any agent there. The DM is kept for a call with no Space.

export const HUDDLE_QUESTION_OPTION = { huddle: 'question' } as const
// 2026-12-07: 1 s, not 3. A warm agent answers in seconds, and up to 3 s of that went to noticing.
const POLL_MS = 1000
// Long enough for a hosted agent's machine to wake and a coding agent to read around.
const TIMEOUT_MS = 5 * 60 * 1000
const MAX_ANSWER_CHARS = 4000
// 2026-12-10: a reply posted as the run ends can be read a beat after it, so a finished run gets this long.
const DONE_GRACE_MS = 3000
/** What a question's run says while it waits for a person's OK, told to the talker like any activity. */
export const WAITING_FOR_OK = 'Waiting for your OK in the huddle’s thread'
// The warm-up's own reply (huddleWarmBody), which can land after a question now that questions don't wait for it.
export const isHuddleWarmReply = (body: string) => /^\W*ready\W*$/i.test(body.trim())

export type HuddleAgentRef = { id: string; name: string }

/** What was just said, so a question that leans on it still makes sense (2026-11-30). */
const CONTEXT_LINES = 8
const CONTEXT_CHARS = 1500

export function huddleQuestionBody(agent: HuddleAgentRef, question: string, lines: readonly HuddleLine[] = []): string {
    const recent = lines.filter((l) => l.who !== 'answer').slice(-CONTEXT_LINES)
        .map((l) => `${l.who === 'you' ? 'Me' : l.speaker?.name ?? agent.name}: ${l.text}`).join('\n').slice(-CONTEXT_CHARS)
    return [
        `${mentionToken({ kind: 'member', id: agent.id, label: agent.name })} a question from our huddle. Answer in a few plain sentences.`,
        'This is read-only: don’t change any files, open PRs or issues, or post anywhere else.',
        question.trim(),
        ...(recent ? [`For context, the last of what we said (speech-to-text, so words may be off):\n${recent.replace(/^/gm, '> ')}`] : []),
    ].join('\n\n')
}

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('The huddle ended')) }, { once: true })
})

/**
 * The warm-up that starts a huddle's thread (2026-12-07, Gagan in Spaces: agent
 * answers took 30 s to 4 min, most of it a hosted agent's machine and harness
 * starting cold). Sent when the call starts, so that start-up happens during
 * the hellos and the first real question lands in a running session.
 */
export function huddleWarmBody(agents: HuddleAgentRef | readonly HuddleAgentRef[]): string {
    const all = Array.isArray(agents) ? agents : [agents as HuddleAgentRef]
    return `${all.map((a) => mentionToken({ kind: 'member', id: a.id, label: a.name })).join(' ')} ${WARM_WORDS}`
}

const WARM_WORDS = [
    'a huddle with me just started, and I may ask you questions about our work here while we talk.',
    'Nothing to do yet: reply with just "Ready." This is read-only: don’t change any files, open PRs or issues, or post anywhere else.',
].join('\n\n')

/**
 * Whether a message is the warm-up, word for word (2026-12-20, Gagan: is it needed? It is, for the agent, but
 * nobody has to read it): the app shows "Huddle started" for it and leaves out the "Ready." it gets.
 */
export function isHuddleWarm(body: string): boolean {
    // One mention, or several since 2026-12-20: a huddle's thread in its Space wakes each agent in one message.
    return /^(?:\[@[^\]]+\]\(#member:[^)]+\) )+([^]+)$/.exec(body.trim())?.[1] === WARM_WORDS
}

/**
 * Whether a reply is an agent's "Ready." to a huddle starting, which nobody needs telling about (2026-12-20,
 * Gagan: "can you not show the notifs for it"). A "Ready." to anything else is news, so the thread's first
 * message decides; when that can't be read, it counts as news.
 */
export async function isHuddleReadyReply(body: string, rootBody: () => Promise<string>): Promise<boolean> {
    if (!isHuddleWarmReply(body)) return false
    try {
        return isHuddleWarm(await rootBody())
    } catch {
        return false
    }
}

/** Where a huddle's questions go: one thread in the call's Space, or in the owner's DM with the agent when the call has none. */
export type HuddleQuestionThread = { spaceId: string; rootMessageId: string }

/**
 * Posts a question: the first of a huddle starts its thread, in `spaceId` when
 * given (the call's Space) and else in the DM, and the rest reply in it, so a local agent answers them all in one coding session
 * (local-agents.ts keeps a session per thread) and remembers what it already
 * read (2026-11-25, the user: "ideally, we want the messages to be sent in
 * the same session").
 */
export async function postHuddleQuestion(input: { spaces: HuddleSpaces; agent: HuddleAgentRef; question: string; lines?: readonly HuddleLine[]; thread?: HuddleQuestionThread; spaceId?: string }): Promise<{ thread: HuddleQuestionThread; offset: number; messageId: string }> {
    const { spaces, agent } = input
    const spaceId = input.thread?.spaceId ?? input.spaceId ?? (await spaces.openDirect(agent.id)).space.id
    const { message } = await spaces.postMessage(spaceId, {
        body: huddleQuestionBody(agent, input.question, input.lines),
        ...(input.thread ? { threadRoot: input.thread.rootMessageId } : {}),
        agentOptions: { [agent.id]: { ...HUDDLE_QUESTION_OPTION } },
    })
    return { thread: input.thread ?? { spaceId, rootMessageId: message.id }, offset: message.offset, messageId: message.id }
}

/**
 * Starts the huddle's thread with the warm-up. Questions don't wait for its
 * reply (2026-12-10, Gagan: a question asked early sat through the whole
 * warm-up turn, and one that got no reply held every question for five
 * minutes): they go into the same thread at once, and the agent takes them up
 * as soon as it can. Its "Ready." is never taken for an answer.
 */
export async function warmHuddleAgent(input: { spaces: HuddleSpaces; agent: HuddleAgentRef; spaceId?: string } | { spaces: HuddleSpaces; agents: readonly HuddleAgentRef[]; spaceId: string }): Promise<{ thread: HuddleQuestionThread }> {
    const { spaces } = input
    // Several only in the call's Space: a DM has one agent in it.
    const agents = 'agents' in input ? input.agents : [input.agent]
    const spaceId = input.spaceId ?? (await spaces.openDirect(agents[0]!.id)).space.id
    const { message } = await spaces.postMessage(spaceId, {
        body: huddleWarmBody(agents),
        agentOptions: Object.fromEntries(agents.map((a) => [a.id, { ...HUDDLE_QUESTION_OPTION }])),
    })
    return { thread: { spaceId, rootMessageId: message.id } }
}

/**
 * The agent's first reply in the thread after the question, or a rejection
 * when it doesn't answer in time, or its run ends without one. `onDoing`
 * hears what it is doing meanwhile (2026-11-30), and that it is waiting for
 * the person's OK (2026-12-10).
 *
 * A run that finishes with nothing posted ends the wait too (2026-12-10).
 * A cloud agent answers only by posting with its Spaces tools (Harbor stopped
 * posting a Replicas agent's own text on 2026-12-03), so one without them
 * finishes "done" and says nothing: Gagan's huddle waited five minutes on
 * each question for a reply that was never coming.
 */
export async function waitForHuddleAnswer(input: { spaces: HuddleSpaces; agent: HuddleAgentRef; thread: HuddleQuestionThread; after: number; messageId?: string; onDoing?: (activity: string) => void; signal?: AbortSignal; pollMs?: number; timeoutMs?: number }): Promise<string> {
    const { spaces, agent, thread, signal } = input
    const deadline = Date.now() + (input.timeoutMs ?? TIMEOUT_MS)
    let doing = ''
    let finishedAt = 0
    while (Date.now() < deadline) {
        await wait(input.pollMs ?? POLL_MS, signal)
        // The runs first: one seen finished has its reply in the thread read after it.
        const runs = await threadRuns(spaces, agent, thread)
        const run = input.messageId ? runs?.find((i) => i.trigger.messageId === input.messageId) ?? null : null
        const page = await spaces.listThread(thread.spaceId, thread.rootMessageId).catch(() => null)
        if (signal?.aborted) throw new Error('The huddle ended')
        const from = answersFrom(runs, run)
        const reply = from === null ? undefined : page?.messages.find((m) => m.author.memberId === agent.id && m.offset > input.after
            && (from === 0 || Date.parse(m.postedAt) > from) && m.body.trim() && !isHuddleWarmReply(m.body))
        if (reply) return reply.body.trim().slice(0, MAX_ANSWER_CHARS)
        if (run && page && ['failed', 'cancelled', 'refused'].includes(run.state)) {
            throw new Error(run.error ?? run.refusal?.message ?? `${agent.name} stopped without answering`)
        }
        if (run && page && run.state === 'done') {
            finishedAt ||= Date.now()
            if (Date.now() - finishedAt >= DONE_GRACE_MS) throw new Error(`${agent.name} finished without posting an answer, so there is nothing to read out. Its Spaces tools may not be set up where it runs.`)
        }
        if (run?.state === 'waiting' && doing !== WAITING_FOR_OK) {
            doing = WAITING_FOR_OK
            input.onDoing?.(doing)
        } else if (run?.state !== 'waiting' && run?.activity && run.activity !== doing) {
            doing = run.activity
            input.onDoing?.(doing)
        }
    }
    throw new Error(`${agent.name} didn’t answer in time; its machine may be offline`)
}

type Run = NonNullable<Awaited<ReturnType<typeof threadRuns>>>[number]
const ENDED = ['done', 'failed', 'cancelled', 'refused']

/** The agent's runs in the huddle's thread, when the org can say. */
async function threadRuns(spaces: HuddleSpaces, agent: HuddleAgentRef, thread: HuddleQuestionThread) {
    const listed = await spaces.listInvocations(thread.spaceId, thread.rootMessageId).catch(() => null)
    return listed?.filter((i) => i.agentId === agent.id) ?? null
}

/**
 * From when a reply in the thread can be this question's answer, or null while
 * it can't be yet (2026-12-10). Nothing ties a reply to the run that posted it,
 * but a thread's runs take turns: a reply posted before every earlier run in
 * the thread ended is theirs (the warm-up's "Ready.", say, which now can land
 * after a question goes out). A question folded into the turn that is running
 * (`steers`) is answered in that turn, so any reply after it counts. Without
 * the runs to go by, any reply after the question does, as before.
 */
function answersFrom(runs: Run[] | null, mine: Run | null): number | null {
    if (!runs || !mine || mine.steers) return 0
    const earlier = runs.filter((i) => i !== mine && !i.steers && i.createdAt < mine.createdAt)
    if (earlier.some((i) => !ENDED.includes(i.state))) return null
    return Math.max(0, ...earlier.map((i) => Date.parse(i.updatedAt)))
}

/** The agent's run on a question, when the org can say. */
async function questionRun(spaces: HuddleSpaces, agent: HuddleAgentRef, thread: HuddleQuestionThread, messageId?: string) {
    if (!messageId) return null
    return (await threadRuns(spaces, agent, thread))?.find((i) => i.trigger.messageId === messageId) ?? null
}

/** Stops the agent's run on a question nobody wants answered any more. */
export async function stopHuddleQuestion(input: { spaces: HuddleSpaces; agent: HuddleAgentRef; thread: HuddleQuestionThread; messageId: string }): Promise<void> {
    const run = await questionRun(input.spaces, input.agent, input.thread, input.messageId)
    if (!run || ['done', 'failed', 'cancelled', 'refused'].includes(run.state)) return
    await input.spaces.cancelInvocation(run.id)
}

/** What the agent is doing, as a line to say: its activity names tools and paths, which nobody wants read out. */
export function spokenDoing(activity: string): string {
    if (activity === WAITING_FOR_OK) return 'It’s waiting for your OK in the huddle’s thread before it can go on.'
    const file = /([\w.-]+\.[a-z]{1,5})\b/i.exec(activity.split('/').pop() ?? '')?.[1]
    if (/^read/i.test(activity)) return file ? `Still on it, I’m reading ${file} now.` : 'Still on it, I’m reading the code now.'
    if (/\b(?:grep|search|find|glob|rg|list)\b/i.test(activity)) return 'Still on it, I’m searching the code now.'
    if (/\b(?:bash|terminal|run|git|gh|npm|pnpm)\b/i.test(activity)) return 'Still on it, I’m running a check now.'
    if (/\b(?:fetch|web|browse)\b/i.test(activity)) return 'Still on it, I’m looking something up now.'
    return ''
}

/** Asks the agent in `thread` when given, else a new one in `spaceId` or its owner's DM, and resolves with its reply. */
export async function askAgent(input: { spaces: HuddleSpaces; agent: HuddleAgentRef; question: string; thread?: HuddleQuestionThread; spaceId?: string; signal?: AbortSignal; pollMs?: number; timeoutMs?: number }): Promise<string> {
    const { thread, offset, messageId } = await postHuddleQuestion(input)
    return waitForHuddleAnswer({ ...input, thread, after: offset, messageId })
}
