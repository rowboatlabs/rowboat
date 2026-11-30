import type { Message } from './spaces.js'

// Huddles phase 3 (2026-11-24, docs/huddles.md): the task card. The tasks
// reply that hands work to the agent (lib/huddle-post.ts) is read back into
// its list, and each task's status comes from the agent's later replies in
// the thread: it was asked to reply "Done: <number>. <title>" with the link
// as it finishes each one. Shared since 2026-11-30: the talker reads it too.

/** A huddle's thread is a Session whose title starts with this and the agent's name. */
export const HUDDLE_TITLE_PREFIX = 'Huddle with '

export const HUDDLE_TASKS_MARKER = 'here are the tasks from our huddle'

export type HuddleTaskItem = { n: number; kind: 'pr' | 'issue'; title: string }
export type HuddleTaskStatus = HuddleTaskItem & { done: boolean; link?: string }

const MENTION_RE = /^\[@[^\]]+\]\(#member:([^)]+)\)/
const ITEM_RE = /^(\d+)\. \*\*(PR|Issue):\*\* (.+)$/gm
const DONE_RE = /Done:\s*(?:#?(\d+)[.):]?\s*)?([^\n]*)/gi
const URL_RE = /https?:\/\/[^\s)>\]]+/

/** The agent and the tasks of a huddle's tasks message, or null for any other message. */
export function parseHuddleTasks(body: string): { agentId: string; tasks: HuddleTaskItem[] } | null {
    if (!body.includes(HUDDLE_TASKS_MARKER)) return null
    const agentId = MENTION_RE.exec(body)?.[1]
    if (!agentId) return null
    const tasks = [...body.matchAll(ITEM_RE)].map((m) => ({ n: Number(m[1]), kind: m[2] === 'PR' ? 'pr' as const : 'issue' as const, title: m[3]!.trim() }))
    return tasks.length > 0 ? { agentId, tasks } : null
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Each task with whether the agent has said it's done, and the link it gave. */
export function huddleTaskStatuses(tasks: HuddleTaskItem[], agentId: string, replies: readonly Message[], after: number): HuddleTaskStatus[] {
    const done = new Map<number, string | undefined>()
    for (const m of replies) {
        if (m.offset <= after || m.author.memberId !== agentId || !m.body) continue
        for (const d of m.body.matchAll(DONE_RE)) {
            const rest = d[2] ?? ''
            const link = URL_RE.exec(rest)?.[0]
            const byNumber = d[1] ? tasks.find((t) => t.n === Number(d[1])) : undefined
            const said = norm(rest)
            const byTitle = byNumber ?? tasks.find((t) => said.length > 0 && (said.startsWith(norm(t.title).slice(0, 24)) || norm(t.title).startsWith(said.slice(0, 24))))
            if (byTitle) done.set(byTitle.n, link ?? done.get(byTitle.n))
        }
    }
    return tasks.map((t) => ({ ...t, done: done.has(t.n), ...(done.get(t.n) ? { link: done.get(t.n) } : {}) }))
}
