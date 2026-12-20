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
// and `all` (harbor allTasks), everyone's tasks in the same spaces: the ones
// still to be done, and since 2026-12-20 the ones finished in the last
// FINISHED_DAYS. The Activity page's Tasks tab shows it under Everyone. One
// store, keyed by which.

export type TaskScope = 'mine' | 'all'
/**
 * How far back Everyone's finished tasks are read (2026-12-20, Arjun: the
 * tab should not be "filtering for just what is not done"): enough for its
 * Done column and log to say what got done lately, without asking Harbor for
 * every task ever closed. Older ones are in their own space's Tasks tab.
 */
export const FINISHED_DAYS = 30
/** How much further back an org's finished tasks were asked for: the start of an older period the reader went to (`readFinishedFrom`). */
const earlier = new Map<string, number>()
/** The start of the day FINISHED_DAYS ago, on this device's clock, or the older moment the reader went back to. */
function finishedSince(orgId: string, now = new Date()): string {
    const usual = new Date(now.getFullYear(), now.getMonth(), now.getDate() - FINISHED_DAYS).getTime()
    return new Date(Math.min(usual, earlier.get(orgId) ?? usual)).toISOString()
}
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
    const run = (scope === 'all'
        ? window.ipc.invoke('spaces:allTasks', { orgId, finishedSince: finishedSince(orgId) })
        : window.ipc.invoke('spaces:myTasks', { orgId }))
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

/**
 * The reader went to a period that starts before what Everyone's list holds
 * (2026-12-20, the Tasks tab's Day | Week | Month): ask again from there, so
 * that period's Done is what was finished in it and not an empty column.
 * Going back only ever widens the read; it stays wide for the session.
 */
export function readFinishedFrom(orgId: string, from: Date): void {
    const usual = Date.parse(finishedSince(orgId))
    if (from.getTime() >= usual) return
    earlier.set(orgId, from.getTime())
    // A read on its way was asked with the old start: ask again once it lands.
    void (inFlight.get(keyOf('all', orgId)) ?? Promise.resolve()).then(() => refresh('all', orgId))
}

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

/** Everyone's tasks, across the spaces you are in: still to be done, or finished lately. Asked for only while `orgId` is given. */
export function useAllTasks(orgId: string | null | undefined): Entry {
    return useTaskList('all', orgId)
}

/** Forget everything: tests, and nothing else. */
export function resetMyTasks(): void {
    entries.clear()
    earlier.clear()
    inFlight.clear()
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
}
