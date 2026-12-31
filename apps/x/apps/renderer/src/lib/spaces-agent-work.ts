import { spaces } from '@x/shared'
import { finishedStamp, taskStamp, todayDate } from '@/lib/spaces-tasks'

// What an agent's profile lists as its work (2026-12-30, "paperclip ai agent
// roles discussion" in rowboat), worked out from the space's tasks and never
// stored, so it cannot disagree with the Tasks tab.

/** How far back Recently finished goes: a week, as a position's Done this week. */
export const AGENT_WORK_DAYS = 7

type Task = spaces.Task

/** What needs someone first: blocked, then overdue, then the nearest due date, undated last; the latest to change breaks a tie. */
function byUrgency(today: string): (a: Task, b: Task) => number {
    const rank = (task: Task) => (task.status === 'blocked' ? 0 : task.due && task.due < today ? 1 : task.due ? 2 : 3)
    return (a, b) => rank(a) - rank(b)
        || (a.due ?? '9999').localeCompare(b.due ?? '9999')
        || taskStamp(b).localeCompare(taskStamp(a))
}

export function agentWork(tasks: readonly Task[], agentId: string, now = new Date()): { assigned: Task[]; reviews: Task[]; finished: Task[] } {
    const urgent = byUrgency(todayDate(now))
    const since = now.getTime() - AGENT_WORK_DAYS * 24 * 60 * 60 * 1000
    return {
        assigned: tasks.filter((t) => t.assignee === agentId && spaces.taskIsLive(t.status)).sort(urgent),
        reviews: tasks.filter((t) => t.reviewer === agentId && t.status === 'in_review').sort(urgent),
        finished: tasks.filter((t) => t.assignee === agentId && !spaces.taskIsLive(t.status) && Date.parse(finishedStamp(t)) >= since)
            .sort((a, b) => finishedStamp(b).localeCompare(finishedStamp(a))),
    }
}
