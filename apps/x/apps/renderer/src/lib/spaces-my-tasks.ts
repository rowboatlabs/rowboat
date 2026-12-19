import { useEffect, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { noteTaskRefs, noteTasks } from '@/lib/spaces-tasks'

// Your tasks in an org (harbor myTasks, 2026-12-01, "pods, org charts and
// tasks"): the rail's My tasks row and its page read one list per org.
// Harbor decides the list: the live tasks you have, and the ones waiting for
// your review, in every space you are in. The app asks again when a `task`
// event says one moved, and once a minute for the spaces whose frames it is
// not subscribed to. What it reads is folded into the task store too, so a
// task opened from the page is drawn before its space has been asked.
//
// Two lists since 2026-12-19 ("common cal and tasks" in rowboat): `mine`,
// and `all` (harbor allTasks), everyone's tasks still to be done in the same
// spaces, which the Activity page's Tasks tab shows under Everyone. One store,
// keyed by which.

export type TaskScope = 'mine' | 'all'
const CHANNEL = { mine: 'spaces:myTasks', all: 'spaces:allTasks' } as const
const keyOf = (scope: TaskScope, orgId: string): string => `${scope}:${orgId}`
const orgOf = (key: string): string => key.slice(key.indexOf(':') + 1)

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

function refresh(scope: TaskScope, orgId: string): Promise<void> {
    const key = keyOf(scope, orgId)
    const running = inFlight.get(key)
    if (running) return running
    const run = window.ipc.invoke(CHANNEL[scope], { orgId })
        .then(({ tasks, refs }) => {
            noteTasks(orgId, tasks)
            noteTaskRefs(orgId, refs)
            entries.set(key, { tasks, loaded: true })
            emit()
        })
        .catch(() => {
            // An older Harbor has no route: an empty list, never an error in the rail.
            if (!entries.get(key)?.loaded) {
                entries.set(key, { tasks: [], loaded: true })
                emit()
            }
        })
        .finally(() => inFlight.delete(key))
    inFlight.set(key, run)
    return run
}

export const refreshMyTasks = (orgId: string): Promise<void> => refresh('mine', orgId)

/** Every list of the org that has been asked for is asked again, once for a burst. */
function refreshSoon(orgId: string): void {
    for (const scope of ['mine', 'all'] as const) {
        const key = keyOf(scope, orgId)
        if (!entries.has(key) || pending.has(key)) continue
        pending.set(key, setTimeout(() => {
            pending.delete(key)
            void refresh(scope, orgOf(key))
        }, DEBOUNCE_MS))
    }
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if ('frame' in event && event.frame.kind === 'event' && event.frame.event.type === 'task') refreshSoon(event.orgId)
    })
}

function useTaskList(scope: TaskScope, orgId: string | null | undefined): Entry {
    const entry = useSyncExternalStore(
        (l) => {
            listeners.add(l)
            return () => listeners.delete(l)
        },
        () => (orgId ? entries.get(keyOf(scope, orgId)) ?? EMPTY : EMPTY),
    )
    useEffect(() => {
        if (!orgId) return
        wire()
        const key = keyOf(scope, orgId)
        if (!entries.has(key)) entries.set(key, EMPTY)
        void refresh(scope, orgId)
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') void refresh(scope, orgId)
        }, REFRESH_MS)
        return () => clearInterval(timer)
    }, [scope, orgId])
    return entry
}

/** The tasks that are yours to do or to review, across the org's spaces. */
export function useMyTasks(orgId: string | null | undefined): Entry {
    return useTaskList('mine', orgId)
}

/** Everyone's tasks still to be done, across the spaces you are in. Asked for only while `orgId` is given. */
export function useAllTasks(orgId: string | null | undefined): Entry {
    return useTaskList('all', orgId)
}

/** Tasks by the space they are in, in the order the spaces are given; a space not named comes last. */
export function tasksBySpace(tasks: readonly spaces.Task[], spaceOrder: readonly string[]): Array<{ spaceId: string; tasks: spaces.Task[] }> {
    const groups = new Map<string, spaces.Task[]>()
    for (const task of tasks) groups.set(task.spaceId, [...(groups.get(task.spaceId) ?? []), task])
    const rank = (spaceId: string): number => {
        const at = spaceOrder.indexOf(spaceId)
        return at === -1 ? spaceOrder.length : at
    }
    return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([spaceId, list]) => ({ spaceId, tasks: list }))
}

/** Forget everything: tests, and nothing else. */
export function resetMyTasks(): void {
    entries.clear()
    inFlight.clear()
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
}
