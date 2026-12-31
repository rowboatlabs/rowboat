import { useMemo, useSyncExternalStore } from 'react'
import { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { invokeSpace } from '@/lib/spaces-invoke'
import { getIntlLocale, t } from '@/i18n'

// Tasks in the renderer (2026-12-01, "pods, org charts and tasks"; harbor
// spec §7 Tasks). Tasks live in one module store per space, fed three ways: a
// read of the space's tasks when its tab opens, the answer of a write, and
// the `task` event every member's client gets. The tab, the task view and
// every card in the stream read the same store, so a task taken in one window
// moves in the other and its card follows.
//
// What a reader may know of the tasks a task names (`refs`) is kept per org,
// because a task may name one in another space. Whether a task waits is never
// worked out here: `waitingOn` asks the protocol's `taskWaitsOn`, the same
// function Harbor uses, so the two sides cannot disagree.

type Task = spaces.Task
type Ref = spaces.TaskRefInfo

const bySpace = new Map<string, Map<string, Task>>()
const listSnapshots = new Map<string, Task[]>()
/** What reads said of named tasks, per org, by `spaceId/taskId`. */
const readRefs = new Map<string, Map<string, Ref>>()
const refSnapshots = new Map<string, Ref[]>()
const listeners = new Set<() => void>()
const EMPTY: Task[] = []
const NO_REFS: Ref[] = []

const keyOf = (orgId: string, spaceId: string): string => `${orgId}/${spaceId}`
export const taskRefKey = (ref: spaces.TaskRef): string => `${ref.spaceId}/${ref.taskId}`

/** When a task last changed; a new task's is its creation. */
export function taskStamp(task: Task): string {
    return task.updatedAt ?? task.createdAt
}

/**
 * When a finished task was finished. Harbor records it (`finishedAt`,
 * 2026-12-01), so an edit made afterwards does not move the task in the
 * Done log; a task finished before Harbor did falls back to its last change.
 */
export function finishedStamp(task: Task): string {
    return task.finishedAt ?? taskStamp(task)
}

/**
 * The newer of two copies of one task. A card's copy can be older than the
 * store's (the message was read before the task moved) or newer (the store
 * only knows what the tab last read). On a tie the copy that knows the
 * thread wins: a task gets its thread with the first message about it.
 */
export function newerTask(a: Task, b: Task): Task {
    const [x, y] = [taskStamp(a), taskStamp(b)]
    if (x !== y) return x > y ? a : b
    return b.threadRoot && !a.threadRoot ? b : a
}

/** Counts every change to the store, for readers that follow tasks of several spaces (`useLatestTasks`). */
let version = 0

function changed(orgId: string, spaceKeys: Iterable<string>): void {
    version++
    for (const key of spaceKeys) listSnapshots.delete(key)
    refSnapshots.delete(orgId)
    for (const listener of listeners) listener()
}

/** Fold tasks into the store, keeping the newer copy of each. Each goes to its own space. */
export function noteTasks(orgId: string, tasks: readonly Task[]): void {
    const touched = new Set<string>()
    for (const task of tasks) {
        const key = keyOf(orgId, task.spaceId)
        const known = bySpace.get(key) ?? new Map<string, Task>()
        const current = known.get(task.id)
        const next = current ? newerTask(current, task) : task
        if (next === current) continue
        known.set(task.id, next)
        bySpace.set(key, known)
        touched.add(key)
    }
    if (touched.size > 0) changed(orgId, touched)
}

/** Keep what a read said of the tasks its tasks name. The latest read of a ref wins. */
export function noteTaskRefs(orgId: string, refs: readonly Ref[]): void {
    if (refs.length === 0) return
    const known = readRefs.get(orgId) ?? new Map<string, Ref>()
    for (const ref of refs) known.set(taskRefKey(ref), ref)
    readRefs.set(orgId, known)
    changed(orgId, [])
}

function subscribe(listener: () => void): () => void {
    wire()
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

function listSnapshot(orgId: string, spaceId: string): Task[] {
    const key = keyOf(orgId, spaceId)
    let list = listSnapshots.get(key)
    if (!list) {
        // Newest first, as Harbor lists them. Ids are ULIDs, so they break a tie in the same order.
        list = [...(bySpace.get(key)?.values() ?? [])].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1))
        listSnapshots.set(key, list)
    }
    return list.length > 0 ? list : EMPTY
}

/**
 * What this reader knows of every task in the org that another may name:
 * the store's own copy where it has one, since that follows live events,
 * and otherwise what the last read said. A task neither has is left out,
 * which `taskWaitsOn` counts as still waited on.
 */
function refSnapshot(orgId: string): Ref[] {
    let refs = refSnapshots.get(orgId)
    if (!refs) {
        const out = new Map<string, Ref>(readRefs.get(orgId) ?? [])
        for (const [key, tasks] of bySpace) {
            if (!key.startsWith(`${orgId}/`)) continue
            for (const task of tasks.values()) out.set(taskRefKey({ spaceId: task.spaceId, taskId: task.id }), { spaceId: task.spaceId, taskId: task.id, title: task.title, status: task.status })
        }
        refs = [...out.values()]
        refSnapshots.set(orgId, refs)
    }
    return refs.length > 0 ? refs : NO_REFS
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if (!('frame' in event) || event.frame.kind !== 'event' || event.frame.event.type !== 'task') return
        noteTasks(event.orgId, [event.frame.event.task])
    })
}

/** Every task of the space the store knows, newest first. */
export function useSpaceTasks(orgId: string, spaceId: string): Task[] {
    return useSyncExternalStore(subscribe, () => listSnapshot(orgId, spaceId))
}

/** One task of a space, when the store knows it. */
export function useKnownTask(orgId: string | undefined, spaceId: string, taskId: string | undefined): Task | undefined {
    return useSyncExternalStore(subscribe, () => (orgId && taskId ? bySpace.get(keyOf(orgId, spaceId))?.get(taskId) : undefined))
}

/** A card's task as it stands: the store's copy when it is newer than the message's. */
export function useTask(orgId: string | undefined, task: Task): Task {
    const known = useKnownTask(orgId, task.spaceId, task.id)
    return known ? newerTask(known, task) : task
}

/**
 * A list of tasks read some time ago, each as the store has it now
 * (2026-12-20, "common cal and tasks"): the Activity page's Tasks tab reads
 * every space's tasks in one ask, and a task moved since, here or by anyone,
 * must move on its board at once, not when the list is next read. The list
 * says which tasks; the store says how each stands.
 */
export function useLatestTasks(orgId: string, tasks: readonly Task[]): Task[] {
    const at = useSyncExternalStore(subscribe, () => version)
    return useMemo(() => tasks.map((task) => {
        const known = bySpace.get(keyOf(orgId, task.spaceId))?.get(task.id)
        return known ? newerTask(known, task) : task
        // `at` is the dependency that says the store changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }), [orgId, tasks, at])
}

/** What this reader knows of the tasks others name, across the org. */
export function useTaskRefs(orgId: string | undefined): Ref[] {
    return useSyncExternalStore(subscribe, () => (orgId ? refSnapshot(orgId) : NO_REFS))
}

/** Forget everything: tests, and nothing else. */
export function resetTaskStore(): void {
    bySpace.clear()
    listSnapshots.clear()
    readRefs.clear()
    refSnapshots.clear()
    cardReads.clear()
}

// --- what a task says ----------------------------------------------------------------

export const TASK_STATUS_LABEL: Record<spaces.TaskStatus, string> = {
    open: 'Open',
    in_progress: 'In progress',
    blocked: 'Blocked',
    in_review: 'In review',
    done: 'Done',
    cancelled: 'Cancelled',
}
export const TASK_STATUSES = Object.keys(TASK_STATUS_LABEL) as spaces.TaskStatus[]

export type TaskColumnId = 'open' | 'in_progress' | 'blocked' | 'in_review' | 'done'

/** The Board, left to right. The two ends share the last column: both are work that is over. */
export function getTaskStatusLabel(status: spaces.TaskStatus): string {
    switch (status) {
        case 'open': return t('tasks.statusOpen')
        case 'in_progress': return t('tasks.statusInProgress')
        case 'blocked': return t('tasks.statusBlocked')
        case 'in_review': return t('tasks.statusInReview')
        case 'done': return t('tasks.statusDone')
        case 'cancelled': return t('tasks.statusCancelled')
    }
}

export function getTaskColumns(): ReadonlyArray<{ id: TaskColumnId; label: string; statuses: readonly spaces.TaskStatus[] }> {
    return [
        { id: 'open', label: t('tasks.statusOpen'), statuses: ['open'] },
        { id: 'in_progress', label: t('tasks.statusInProgress'), statuses: ['in_progress'] },
        { id: 'blocked', label: t('tasks.statusBlocked'), statuses: ['blocked'] },
        { id: 'in_review', label: t('tasks.statusInReview'), statuses: ['in_review'] },
        { id: 'done', label: t('tasks.statusDone'), statuses: ['done', 'cancelled'] },
    ]
}

export const TASK_COLUMNS: ReadonlyArray<{ id: TaskColumnId; label: string; statuses: readonly spaces.TaskStatus[] }> = [
    { id: 'open', label: 'Open', statuses: ['open'] },
    { id: 'in_progress', label: 'In progress', statuses: ['in_progress'] },
    { id: 'blocked', label: 'Blocked', statuses: ['blocked'] },
    { id: 'in_review', label: 'In review', statuses: ['in_review'] },
    { id: 'done', label: 'Done', statuses: ['done', 'cancelled'] },
]

/**
 * Tasks by column. The live columns keep the order given (newest first);
 * Done is the most recently finished first, since that is what was asked
 * about last.
 */
export function groupTasks(tasks: readonly Task[]): Record<TaskColumnId, Task[]> {
    const out: Record<TaskColumnId, Task[]> = { open: [], in_progress: [], blocked: [], in_review: [], done: [] }
    for (const task of tasks) out[task.status === 'cancelled' ? 'done' : task.status].push(task)
    out.done.sort((a, b) => (finishedStamp(a) < finishedStamp(b) ? 1 : finishedStamp(a) > finishedStamp(b) ? -1 : 0))
    return out
}

/**
 * The Done view's log: the finished and cancelled tasks, most recently
 * finished first, under the day each finished on. The day is the reader's
 * own calendar day, given by `dayOf`.
 */
export function doneLog(tasks: readonly Task[], dayOf: (stamp: string) => string): Array<{ day: string; tasks: Task[] }> {
    const out: Array<{ day: string; tasks: Task[] }> = []
    for (const task of groupTasks(tasks).done) {
        const day = dayOf(finishedStamp(task))
        const last = out[out.length - 1]
        if (last && last.day === day) last.tasks.push(task)
        else out.push({ day, tasks: [task] })
    }
    return out
}

/** Whose tasks the bar shows: everyone's, no one's, or one member's. */
export type AssigneeFilter = 'all' | 'unassigned' | (string & {})

export function filterTasks(tasks: readonly Task[], filter: { assignee: AssigneeFilter; statuses?: readonly spaces.TaskStatus[] }): Task[] {
    return tasks.filter((task) =>
        (filter.assignee === 'all' || (filter.assignee === 'unassigned' ? task.assignee === undefined : task.assignee === filter.assignee)) &&
        (!filter.statuses || filter.statuses.length === 0 || filter.statuses.includes(task.status)))
}

/** The tasks this one still waits on, as this reader may know them: the protocol's answer, with a title where they can see one. */
export function waitingOn(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): Ref[] {
    const byKey = new Map(refs.map((ref) => [taskRefKey(ref), ref]))
    return spaces.taskWaitsOn(task, refs).map((ref) => byKey.get(taskRefKey(ref)) ?? ref)
}

/**
 * Whether something is known of every task this one waits on: a read said
 * what the reader may know of it (its title, or that they cannot see it), or
 * the store holds the task itself. A card met in the stream carries only its
 * own task, so until a read has covered the tasks it names nothing can be
 * said of them, least of all that the reader cannot see them (2026-12-01,
 * found on the phone).
 */
export function refsCover(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): boolean {
    if (task.waitsOn.length === 0) return true
    const known = new Set(refs.map(taskRefKey))
    return task.waitsOn.every((ref) => known.has(taskRefKey(ref)))
}

/** "Waits on: Draft the note", or null when it waits on nothing. A task the reader cannot see has no title to give. */
export function waitsOnLine(task: Pick<Task, 'waitsOn'>, refs: readonly Ref[]): string | null {
    const waiting = waitingOn(task, refs)
    if (waiting.length === 0) return null
    const titles = waiting.flatMap((ref) => (ref.title ? [ref.title] : []))
    if (titles.length === 0) return waiting.length === 1 ? t('tasks.waitsOnHiddenOne') : t('tasks.waitsOnHiddenMany', { count: waiting.length })
    const more = waiting.length - 1
    return more > 0 ? t('tasks.waitsOnMore', { title: titles[0]!, more }) : t('tasks.waitsOnOne', { title: titles[0]! })
}

/** Why a task is not moving, in one quiet line: the reason it is blocked, or what it waits on. Nothing when it is moving. */
export function taskWhy(task: Task, refs: readonly Ref[]): string | null {
    if (task.status === 'blocked' && task.blocked) return task.blocked
    return spaces.taskIsLive(task.status) ? waitsOnLine(task, refs) : null
}

const pad = (n: number): string => String(n).padStart(2, '0')
/** Today's date on the reader's own calendar, YYYY-MM-DD. */
export const todayDate = (now = new Date()): string => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`

/** A due date in words, and whether it has passed for a task still to be done. A date, not a moment: nothing happens when it passes. */
export function dueLabel(task: Pick<Task, 'due' | 'status'>, today = todayDate()): { text: string; overdue: boolean } | null {
    if (!task.due) return null
    const day = new Date(`${task.due}T12:00:00`)
    const sameYear = task.due.slice(0, 4) === today.slice(0, 4)
    const text = task.due === today ? t('time.dueToday') : t('time.dueDate', { date: day.toLocaleDateString(getIntlLocale(), { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }) })
    return { text, overdue: spaces.taskIsLive(task.status) && task.due < today }
}

// --- what a member may do -------------------------------------------------------------

export interface TaskActions {
    take: boolean
    handOn: boolean
    block: boolean
    sendForReview: boolean
    /** The reviewer's, on a task waiting for them. */
    approve: boolean
    sendBack: boolean
    /** Finishing a task no one reviews, or the reviewer finishing theirs before it was sent to them. */
    markDone: boolean
    cancel: boolean
    reopen: boolean
}

/**
 * The actions the task view offers this member, following Harbor's rules
 * (CONTRACT.md Tasks) so a button that is shown is one Harbor accepts: a
 * task with a reviewer is finished by the reviewer alone, taking needs a
 * live task no one has, and either end reopens. Harbor still decides; a
 * refusal is shown as it comes back.
 */
export function taskActions(task: Task, selfMemberId: string | undefined): TaskActions {
    const live = spaces.taskIsLive(task.status)
    const reviewing = task.reviewer !== undefined && task.reviewer === selfMemberId
    const inReview = task.status === 'in_review'
    return {
        take: live && task.assignee === undefined,
        handOn: live,
        block: live && task.status !== 'blocked',
        sendForReview: live && !inReview,
        approve: inReview && reviewing,
        sendBack: inReview && reviewing,
        markDone: live && !inReview && (task.reviewer === undefined || reviewing),
        cancel: live,
        reopen: !live,
    }
}

/** Where a reopened task goes back to: in progress when a member still has it, open when no one does. */
export function reopenedStatus(task: Pick<Task, 'assignee'>): spaces.TaskStatus {
    return task.assignee ? 'in_progress' : 'open'
}

// --- reading and writing ---------------------------------------------------------------

/** Read a space's tasks into the store, with what this reader may know of the tasks they name. */
export async function loadSpaceTasks(orgId: string, spaceId: string): Promise<void> {
    const read = await invokeSpace('spaces:listTasks', { orgId, spaceId })
    noteTasks(orgId, read.tasks)
    noteTaskRefs(orgId, read.refs)
}

const cardReads = new Map<string, Promise<void>>()

/**
 * A card in the stream names tasks nothing has been read about: read its
 * task once, for what this reader may know of them. A read that failed is
 * asked for again by the next card that needs it.
 */
export function readForCard(orgId: string, task: Pick<Task, 'id' | 'spaceId'>): Promise<void> {
    const key = `${keyOf(orgId, task.spaceId)}/${task.id}`
    const running = cardReads.get(key)
    if (running) return running
    const read = loadTask(orgId, task.spaceId, task.id).then(() => {}, () => { cardReads.delete(key) })
    cardReads.set(key, read)
    return read
}

/** Read one task into the store and answer the tasks that are part of it, which only this read knows. */
export async function loadTask(orgId: string, spaceId: string, taskId: string): Promise<{ task: Task; children: Ref[] }> {
    const read = await invokeSpace('spaces:getTask', { orgId, spaceId, taskId })
    noteTasks(orgId, [read.task])
    noteTaskRefs(orgId, read.refs)
    return { task: read.task, children: read.children }
}

export type TaskDraft = Omit<spaces.NewTask, 'actingMode' | 'agentName'>
export type TaskChange = Omit<spaces.TaskPatch, 'actingMode' | 'agentName'>

/** Open a task. The store has it before the `task` event arrives. */
export async function createTask(orgId: string, spaceId: string, draft: TaskDraft): Promise<spaces.SpacesTaskWrite> {
    const written = await invokeSpace('spaces:createTask', { orgId, spaceId, ...draft })
    noteTasks(orgId, [written.task])
    return written
}

/** Change a task. A refusal is thrown as Harbor worded it, for whoever asked to show. */
export async function changeTask(orgId: string, task: Pick<Task, 'id' | 'spaceId'>, change: TaskChange): Promise<spaces.SpacesTaskWrite> {
    const written = await invokeSpace('spaces:updateTask', { orgId, spaceId: task.spaceId, taskId: task.id, ...change })
    noteTasks(orgId, [written.task])
    return written
}

/** Take a task no one has. `taken` false is an outcome: another member got there first, and the task says who. */
export async function takeTask(orgId: string, task: Pick<Task, 'id' | 'spaceId'>): Promise<{ task: Task; taken: boolean }> {
    const answer = await invokeSpace('spaces:takeTask', { orgId, spaceId: task.spaceId, taskId: task.id })
    noteTasks(orgId, [answer.task])
    return { task: answer.task, taken: answer.taken }
}
