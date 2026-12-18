import { sameTask, type HuddleLine, type HuddleLiveTask, type HuddleToolEvent } from '@x/shared/dist/huddle.js'

/**
 * The call's task list after something the talker did (2026-11-30). Two turns
 * can overlap (the person talked on and the first was taken back), so a task
 * already there is not added again, and an id already used gets a new one.
 */
export function applyTaskEvent(tasks: readonly HuddleLiveTask[], event: HuddleToolEvent): HuddleLiveTask[] {
    if (event.type === 'task_added') {
        if (tasks.some((t) => sameTask(t.title, event.task.title))) return [...tasks]
        const taken = new Set(tasks.map((t) => t.id))
        let id = event.task.id
        for (let n = 1; taken.has(id); n++) id = `t${n}`
        return [...tasks, { ...event.task, id }]
    }
    if (event.type === 'task_edited') return tasks.map((t) => (t.id === event.taskId ? { ...t, ...event.patch } : t))
    if (event.type === 'task_removed') return tasks.filter((t) => t.id !== event.taskId)
    return [...tasks]
}

/** What came back from a question to the agent. `from`: who answered, in a call with the manager. */
export type HuddleAnswer = { id: string; question: string; state: 'answered' | 'failed'; text: string; from?: string }

/** An answer as the transcript keeps it. */
export const answerLine = (a: Pick<HuddleAnswer, 'question' | 'state' | 'text' | 'from'>): HuddleLine =>
    ({ who: 'answer', text: `${a.from ? `${a.from}, on ` : ''}${a.question} — ${a.state === 'failed' ? `couldn’t check: ${a.text}` : a.text}` })

/** A title being retyped by hand can be empty for a moment; nobody is told of that one. */
export const named = (tasks: readonly HuddleLiveTask[]) => tasks.filter((t) => t.title.trim())
