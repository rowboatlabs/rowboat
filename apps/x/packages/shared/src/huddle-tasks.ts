import type { Message } from './spaces.js'

// Huddles phase 3 (2026-11-24, docs/huddles.md): the task card. The tasks
// reply that hands work to the agent (spaces-client's huddle-post.ts) is read back into
// its list, and each task's status comes from the agent's later replies in
// the thread: it was asked to reply "Done: <number>. <title>" with the link
// as it finishes each one. Shared since 2026-11-30: the talker reads it too.

/** A huddle's thread is a Session whose title starts with this and the agent's name. */
export const HUDDLE_TITLE_PREFIX = 'Huddle with '

/**
 * Whether a session is a huddle's (2026-12-24): its mark says `kind: 'huddle'`
 * (Harbor's migration 095 marked the older ones). The title is read too, for a
 * Harbor from before the kind, which drops it. The one test for the desktop,
 * the web and the phone.
 */
export function isHuddleSessionMark(session: { title: string; kind?: string } | null | undefined): boolean {
    return !!session && (session.kind === 'huddle' || session.title.startsWith(HUDDLE_TITLE_PREFIX))
}

/**
 * The summary's headings, and what a card calls them: the root of a huddle's
 * thread is written with these and read back by them (2026-12-12, shared so the
 * phone posts and reads the same text as the desktop: docs/huddles.md).
 */
export const HUDDLE_RECAP_HEADINGS = [
    { key: 'done', heading: 'Done since last time', label: 'Done' },
    { key: 'broken', heading: 'Still broken', label: 'Still broken' },
    { key: 'asked', heading: 'Asked for', label: 'Asked for' },
] as const

export const HUDDLE_TASKS_MARKER = 'here are the tasks from our huddle'

/** What marks a message that adds a task to a huddle's list later, in its thread (2026-12-01). */
export const HUDDLE_MORE_MARKER = 'one more task for our huddle, approved'
/** What marks a message that picks a huddle's tasks up again. */
export const HUDDLE_CARRY_ON = 'carry on with the tasks from our huddle that aren’t done yet'

export type HuddleTaskItem = { n: number; kind: 'pr' | 'issue'; title: string; detail?: string; quote?: string }
export type HuddleTaskStatus = HuddleTaskItem & { done: boolean; link?: string }

const MENTION_RE = /^\[@[^\]]+\]\(#member:([^)]+)\)/
const ITEM_RE = /^(\d+)\. \*\*(PR|Issue):\*\* (.+)$/gm
const DONE_RE = /Done:[ \t]*(?:#?(\d+)[.):]?[ \t]*)?([^\n]*)/gi
const URL_RE = /https?:\/\/[^\s)>\]]+/

/** The agent and the tasks of a huddle's tasks message, or null for any other message. */
export function parseHuddleTasks(body: string): { agentId: string; tasks: HuddleTaskItem[] } | null {
    if (!body.includes(HUDDLE_TASKS_MARKER)) return null
    const agentId = MENTION_RE.exec(body)?.[1]
    if (!agentId) return null
    const items = [...body.matchAll(ITEM_RE)]
    const tasks = items.map((m, i) => {
        // Its detail and quote are the indented lines under it (lib/huddle-post.ts).
        const under = body.slice(m.index + m[0].length, items[i + 1]?.index ?? body.length).split('\n').slice(1)
        const own = under.slice(0, under.findIndex((l) => !l.startsWith('   ')) >>> 0).map((l) => l.trim())
        const quote = own.filter((l) => l.startsWith('> ')).map((l) => l.slice(2)).join(' ')
        const detail = own.filter((l) => !l.startsWith('> ')).join(' ')
        return {
            n: Number(m[1]), kind: m[2] === 'PR' ? 'pr' as const : 'issue' as const, title: m[3]!.trim(),
            ...(detail ? { detail } : {}), ...(quote ? { quote } : {}),
        }
    })
    return tasks.length > 0 ? { agentId, tasks } : null
}

/** The task a message adds to the list, or null for any other message. */
export function parseHuddleMore(body: string): { agentId: string; task: HuddleTaskItem } | null {
    if (!body.includes(HUDDLE_MORE_MARKER)) return null
    const agentId = MENTION_RE.exec(body)?.[1]
    const item = [...body.matchAll(ITEM_RE)][0]
    if (!agentId || !item) return null
    return { agentId, task: { n: Number(item[1]), kind: item[2] === 'PR' ? 'pr' : 'issue', title: item[3]!.trim() } }
}

/** The list with what was added to it in the thread since. Two added at once can carry one number; the later takes the next. */
export function withHuddleMore(parsed: { agentId: string; tasks: HuddleTaskItem[] }, replies: readonly Message[], after: number): HuddleTaskItem[] {
    const tasks = [...parsed.tasks]
    for (const m of [...replies].sort((a, b) => a.offset - b.offset)) {
        if (m.offset <= after || m.deletedAt || m.author.memberId === parsed.agentId || !m.body) continue
        const more = parseHuddleMore(m.body)
        if (more?.agentId !== parsed.agentId) continue
        const taken = tasks.some((t) => t.n === more.task.n)
        tasks.push(taken ? { ...more.task, n: Math.max(...tasks.map((t) => t.n)) + 1 } : more.task)
    }
    return tasks
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export type HuddleDone = { task: HuddleTaskItem; link?: string }

/**
 * The tasks a message of the agent's says are done, each with its link: on the
 * same line or the one under it. `only`: it says nothing else (2026-12-01), so
 * the thread can show it as one quiet line.
 */
export function huddleDoneIn(body: string, tasks: readonly HuddleTaskItem[]): { done: HuddleDone[]; only: boolean } {
    const matches = [...body.matchAll(DONE_RE)]
    const done: HuddleDone[] = []
    let rest = matches.length > 0 ? body.slice(0, matches[0]!.index) : body
    matches.forEach((d, i) => {
        const said = d[2] ?? ''
        const after = body.slice(d.index + d[0].length, matches[i + 1]?.index ?? body.length)
        const next = after.trimStart().split('\n')[0] ?? ''
        const sameLine = URL_RE.exec(said)?.[0]
        const link = sameLine ?? URL_RE.exec(next)?.[0]
        const words = norm(said)
        const task = (d[1] ? tasks.find((t) => t.n === Number(d[1])) : undefined)
            ?? tasks.find((t) => words.length > 0 && (words.startsWith(norm(t.title).slice(0, 24)) || norm(t.title).startsWith(words.slice(0, 24))))
        if (task) done.push({ task, ...(link ? { link } : {}) })
        else rest += d[0]
        rest += !sameLine && link ? after.replace(next, next.replace(link, '')) : after
        // What it adds after the title on the same line is something said, too.
        if (task) rest += ` ${words.replace(norm(link ?? ''), '').replace(norm(task.title), '')}`
    })
    return { done, only: done.length > 0 && !/[\p{L}\p{N}]/u.test(rest) }
}

/** Each task with whether the agent has said it's done, and the link it gave. */
export function huddleTaskStatuses(tasks: HuddleTaskItem[], agentId: string, replies: readonly Message[], after: number): HuddleTaskStatus[] {
    const done = new Map<number, string | undefined>()
    for (const m of replies) {
        if (m.offset <= after || m.author.memberId !== agentId || !m.body) continue
        for (const d of huddleDoneIn(m.body, tasks).done) done.set(d.task.n, d.link ?? done.get(d.task.n))
    }
    return tasks.map((t) => ({ ...t, done: done.has(t.n), ...(done.get(t.n) ? { link: done.get(t.n) } : {}) }))
}
