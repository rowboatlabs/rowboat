import type { spaces } from '@x/shared'
import { resolveMentions } from '@/lib/spaces-presentation'
import type { TaskDraft } from '@/lib/spaces-tasks'

// Making a task from a message (2026-12-05, spaces-ux plans/message-to-task.md).
// Tasks shipped on Dec 3, but requests kept living as plain messages because
// the only way in was the Tasks tab's dialog: leave the conversation, retype
// it, and lose the way back. So the message fills the dialog in: its first
// line is the title, the whole of it the description with a link back, the
// first other member it mentions the assignee, and its thread the task's
// thread (Harbor resolves a reply to its root and posts the card there).

/** Harbor's limits on a task (protocol task.ts): a title of 200, a description of 10,000. */
const TITLE_MAX = 120
const DESCRIPTION_MAX = 9_000
/** Mention tokens (protocol mentions.ts: `[@Name](#member:id)`, `#here`, `#rowboat`) at the very start, with their separators. */
const LEADING_MENTIONS = /^(?:\s*\[@[^\]]*\]\(#(?:member:[^)]*|here|rowboat)\)[\s,:;–—-]*)+/

/** Markdown and embeds out of one line, so a title reads as words. */
function plainLine(line: string): string {
    return line
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')            // images
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')        // links keep their text
        .replace(/<(https?:\/\/[^>]+)>/g, '$1')         // autolinks
        .replace(/`+([^`]*)`+/g, '$1')                  // inline code
        .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')          // bold, strike
        .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2') // italics
        .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '') // heading, quote, list
        .replace(/\s+/g, ' ')
        .trim()
}

/** Cut on a word boundary, with an ellipsis, when the line is longer than `max`. */
export function cutTitle(line: string, max = TITLE_MAX): string {
    if (line.length <= max) return line
    const head = line.slice(0, max - 1)
    const space = head.lastIndexOf(' ')
    return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,.;:–—-]+$/, '')}…`
}

/** The title a message suggests: its first line with words in it, as plain text. */
export function titleFromText(text: string): string {
    // Fenced code is never a title: the line before it, or after, is.
    const lines = text.replace(/```[\s\S]*?(```|$)/g, '\n').split('\n')
    for (const line of lines) {
        const plain = plainLine(line)
        if (plain) return cutTitle(plain)
    }
    return ''
}

/**
 * Who the task is for: the first member the message mentions who is not the
 * one making the task. Nobody mentioned, or only yourself, leaves it open.
 */
export function assigneeFromMentions(mentions: readonly string[] | undefined, selfMemberId: string | undefined, isMember: (id: string) => boolean): string | undefined {
    return (mentions ?? []).find((id) => id !== selfMemberId && isMember(id))
}

/** The dialog's opening fields for a task made from `message`. */
export function taskDraftFromMessage(message: Pick<spaces.Message, 'id' | 'body' | 'mentions' | 'threadRoot'>, opts: {
    memberNames: ReadonlyMap<string, string>
    spaceNames?: ReadonlyMap<string, string>
    selfMemberId: string | undefined
    /** Members who can be given the task: mentioned ex-members are skipped. */
    isMember: (id: string) => boolean
    /** Where the message lives, for the description's way back. */
    link: string
}): Partial<TaskDraft> & { threadRoot: string } {
    const text = resolveMentions(message.body, opts.memberNames, opts.spaceNames).trim()
    // "@Gagan images are broken": leading mentions say who it is for (the
    // assignee), not what the task is, so the title starts after them.
    const asked = resolveMentions(message.body.replace(LEADING_MENTIONS, ''), opts.memberNames, opts.spaceNames).trim()
    const quoted = text.length > DESCRIPTION_MAX ? `${text.slice(0, DESCRIPTION_MAX)}…` : text
    const description = [
        quoted ? quoted.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') : null,
        `From [this message](${opts.link}).`,
    ].filter(Boolean).join('\n\n')
    const assignee = assigneeFromMentions(message.mentions, opts.selfMemberId, opts.isMember)
    return {
        title: titleFromText(asked) || titleFromText(text),
        description,
        ...(assignee ? { assignee } : {}),
        // A reply's task belongs to its thread; Harbor resolves either to the root.
        threadRoot: message.threadRoot ?? message.id,
    }
}

/**
 * The tasks a root message carries as chips: those whose thread it starts,
 * except the task whose own card it is (a task made on the Tasks tab starts
 * its thread with its card, which already shows it).
 */
export function tasksOnRoot(tasks: readonly spaces.Task[], root: Pick<spaces.Message, 'id' | 'task'>): spaces.Task[] {
    return tasks.filter((t) => t.threadRoot === root.id && t.id !== root.task?.id)
}

/** Group a space's tasks by the thread they live in, for the stream's chips. */
export function tasksByThread(tasks: readonly spaces.Task[]): Map<string, spaces.Task[]> {
    const out = new Map<string, spaces.Task[]>()
    for (const t of tasks) {
        if (!t.threadRoot) continue
        const list = out.get(t.threadRoot)
        if (list) list.push(t)
        else out.set(t.threadRoot, [t])
    }
    return out
}

/** What `/task <title>` opens the dialog with: the words as the title (Harbor's 200 at most), in the thread when typed in one. */
export function taskSeedFromCommand(args: string, threadRoot?: string): { title?: string; threadRoot?: string } {
    const title = cutTitle(args.trim().replace(/\s+/g, ' '), 200)
    return { ...(title ? { title } : {}), ...(threadRoot ? { threadRoot } : {}) }
}
