import { useEffect, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { newerTask, noteTaskRefs, noteTasks, useSpaceTasks } from '@/lib/spaces-tasks'

// Your tasks in an org (harbor myTasks, 2026-12-01, "pods, org charts and
// tasks"): the rail's My tasks row and its page read one list per org.
// Harbor decides the list: the live tasks you have, and the ones waiting for
// your review, in every space you are in. The app asks again when a `task`
// event says one moved, and once a minute for the spaces whose frames it is
// not subscribed to. What it reads is folded into the task store too, so a
// task opened from the page is drawn before its space has been asked.

type Entry = { tasks: spaces.Task[]; loaded: boolean }

const EMPTY: Entry = { tasks: [], loaded: false }
const REFRESH_MS = 60_000
const DEBOUNCE_MS = 500

const entries = new Map<string, Entry>()
const listeners = new Set<() => void>()
const inFlight = new Map<string, Promise<void>>()
const pending = new Map<string, ReturnType<typeof setTimeout>>()

function emit(): void {
    for (const l of listeners) l()
}

export function refreshMyTasks(orgId: string): Promise<void> {
    const running = inFlight.get(orgId)
    if (running) return running
    const run = window.ipc.invoke('spaces:myTasks', { orgId })
        .then(({ tasks, refs }) => {
            noteTasks(orgId, tasks)
            noteTaskRefs(orgId, refs)
            entries.set(orgId, { tasks, loaded: true })
            emit()
        })
        .catch(() => {
            // An older Harbor has no route: an empty list, never an error in the rail.
            if (!entries.get(orgId)?.loaded) {
                entries.set(orgId, { tasks: [], loaded: true })
                emit()
            }
        })
        .finally(() => inFlight.delete(orgId))
    inFlight.set(orgId, run)
    return run
}

function refreshSoon(orgId: string): void {
    if (!entries.has(orgId) || pending.has(orgId)) return
    pending.set(orgId, setTimeout(() => {
        pending.delete(orgId)
        void refreshMyTasks(orgId)
    }, DEBOUNCE_MS))
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if ('frame' in event && event.frame.kind === 'event' && event.frame.event.type === 'task') refreshSoon(event.orgId)
    })
}

/** The tasks that are yours to do or to review, across the org's spaces. */
export function useMyTasks(orgId: string | null | undefined): Entry {
    const entry = useSyncExternalStore(
        (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
        },
        () => (orgId ? entries.get(orgId) ?? EMPTY : EMPTY),
    )
    useEffect(() => {
        if (!orgId) return
        wire()
        if (!entries.has(orgId)) entries.set(orgId, EMPTY)
        void refreshMyTasks(orgId)
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') void refreshMyTasks(orgId)
        }, REFRESH_MS)
        return () => clearInterval(timer)
    }, [orgId])
    return entry
}

/** Your tasks by the space they are in, in the order the spaces are given; a space not named comes last. */
export function tasksBySpace(tasks: readonly spaces.Task[], spaceOrder: readonly string[]): Array<{ spaceId: string; tasks: spaces.Task[] }> {
    const groups = new Map<string, spaces.Task[]>()
    for (const task of tasks) groups.set(task.spaceId, [...(groups.get(task.spaceId) ?? []), task])
    const rank = (spaceId: string): number => {
        const at = spaceOrder.indexOf(spaceId)
        return at === -1 ? spaceOrder.length : at
    }
    return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([spaceId, list]) => ({ spaceId, tasks: list }))
}

// --- the Tasks tab's badge ----------------------------------------------------------

// The Tasks tab counts what waits on you (2026-12-10, spaces-ux
// plans/tasks-tab-badge.md). Every other header tab said when something was
// waiting and Tasks said nothing, and with the rail's My tasks row gone
// (2026-12-07) the only way to know was to open the tab and read the list. The
// rule is narrower than Harbor's myTasks: a task of yours that is in review
// waits on its reviewer, not on you.

const YOURS_TO_DO: ReadonlySet<spaces.TaskStatus> = new Set(['open', 'in_progress', 'blocked'])

/** Whether a task is yours to act on: yours to do, or yours to review. */
export function waitsOnYou(task: Pick<spaces.Task, 'assignee' | 'reviewer' | 'status'>, self: string | undefined): boolean {
    if (!self) return false
    return (task.assignee === self && YOURS_TO_DO.has(task.status)) || (task.reviewer === self && task.status === 'in_review')
}

/**
 * How many of a space's tasks wait on you, from every copy the app holds. The
 * newer copy of a task decides, so a `task` event that reaches the space's
 * store moves the count before Harbor's myTasks is asked again.
 */
export function countWaitingOnYou(lists: ReadonlyArray<readonly spaces.Task[]>, spaceId: string, self: string | undefined): number {
    const latest = new Map<string, spaces.Task>()
    for (const list of lists) {
        for (const task of list) {
            if (task.spaceId !== spaceId) continue
            const known = latest.get(task.id)
            latest.set(task.id, known ? newerTask(known, task) : task)
        }
    }
    let count = 0
    for (const task of latest.values()) if (waitsOnYou(task, self)) count++
    return count
}

/** The Tasks tab's count for a space: your tasks across the org (read on open) and the space's own store (live). */
export function useWaitingOnYou(orgId: string, spaceId: string, self: string | undefined): number {
    const mine = useMyTasks(orgId).tasks
    const here = useSpaceTasks(orgId, spaceId)
    return countWaitingOnYou([mine, here], spaceId, self)
}

/** Forget everything: tests, and nothing else. */
export function resetMyTasks(): void {
    entries.clear()
    inFlight.clear()
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
}
