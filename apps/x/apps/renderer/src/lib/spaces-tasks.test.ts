import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

type Listener = (event: spaces.SpacesBusEvent) => void
const feed = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: Listener) => { feed.listeners.push(listener as (event: unknown) => void); return () => {} } }))

import {
    doneLog, dueLabel, filterTasks, groupTasks, newerTask, noteTaskRefs, noteTasks, reopenedStatus, resetTaskStore, taskActions,
    useSpaceTasks, useTask, useTaskRefs, waitingOn, waitsOnLine,
} from './spaces-tasks'

// The task store, and what the tab says of a task (2026-12-01, "pods, org
// charts and tasks").

const base: spaces.Task = {
    id: '01HZZZZZZZZZZZZZZZZZZZZZZA',
    spaceId: 'S1',
    title: 'Ship the launch',
    status: 'open',
    waitsOn: [],
    outputs: [],
    createdBy: { memberId: 'arjun', actingMode: 'direct' },
    createdAt: '2026-12-01T10:00:00.000Z',
}
const task = (patch: Partial<spaces.Task> = {}): spaces.Task => ({ ...base, ...patch })
const other = task({ id: '01HZZZZZZZZZZZZZZZZZZZZZZB', title: 'Draft the note', createdAt: '2026-12-01T11:00:00.000Z' })

beforeEach(resetTaskStore)

function read<T>(hook: () => T): T {
    const { result, unmount } = renderHook(hook)
    const value = result.current
    unmount()
    return value
}

describe('which copy of a task is current', () => {
    it('is the one changed last', () => {
        const taken = task({ status: 'in_progress', assignee: 'gagan', updatedAt: '2026-12-01T12:00:00.000Z' })
        expect(newerTask(base, taken)).toBe(taken)
        expect(newerTask(taken, base)).toBe(taken)
    })
    it('on a tie, is the one that knows the thread', () => {
        const threaded = task({ threadRoot: '01HZZZZZZZZZZZZZZZZZZZZZZR' })
        expect(newerTask(base, threaded)).toBe(threaded)
        expect(newerTask(threaded, base)).toBe(threaded)
    })
})

describe('the store', () => {
    it('lists a space’s tasks newest first and keeps the newer copy of each', () => {
        const taken = task({ status: 'in_progress', updatedAt: '2026-12-01T12:00:00.000Z' })
        noteTasks('org', [taken, other])
        noteTasks('org', [base])
        expect(read(() => useSpaceTasks('org', 'S1'))).toEqual([other, taken])
        expect(read(() => useSpaceTasks('org', 'S2'))).toEqual([])
        expect(read(() => useSpaceTasks('elsewhere', 'S1'))).toEqual([])
    })

    it('puts each task in its own space', () => {
        const elsewhere = task({ id: '01HZZZZZZZZZZZZZZZZZZZZZZC', spaceId: 'S2' })
        noteTasks('org', [base, elsewhere])
        expect(read(() => useSpaceTasks('org', 'S2'))).toEqual([elsewhere])
    })

    it('folds a live task event in, so a card shows the task as it stands', () => {
        const { result } = renderHook(() => useTask('org', base))
        expect(result.current).toBe(base)
        const blocked = task({ status: 'blocked', blocked: 'needs the key', updatedAt: '2026-12-01T12:00:00.000Z' })
        const frame = { kind: 'event', spaceId: 'S1', event: { type: 'task', task: blocked, action: 'updated', by: blocked.createdBy } }
        renderHook(() => useSpaceTasks('org', 'S1'))
        for (const listener of feed.listeners) listener({ orgId: 'org', frame })
        expect(read(() => useTask('org', base))).toBe(blocked)
        // A card posted after the store's copy went stale shows its own, newer one.
        const done = task({ status: 'done', result: 'shipped', updatedAt: '2026-12-01T13:00:00.000Z' })
        expect(read(() => useTask('org', done))).toBe(done)
    })
})

describe('waiting', () => {
    const ref = { spaceId: 'S1', taskId: other.id }
    const hidden = { spaceId: 'S9', taskId: '01HZZZZZZZZZZZZZZZZZZZZZZH' }

    it('asks the protocol: a live task is waited on, a finished one is not, one the reader cannot see is', () => {
        const waits = task({ waitsOn: [ref, hidden] })
        expect(waitsOnLine(waits, [{ ...ref, title: 'Draft the note', status: 'open' }, hidden])).toBe('Waits on: Draft the note and 1 more')
        expect(waitsOnLine(waits, [{ ...ref, title: 'Draft the note', status: 'done' }, hidden])).toBe('Waits on a task you can’t see')
        expect(waitsOnLine(task({ waitsOn: [ref] }), [{ ...ref, title: 'Draft the note', status: 'cancelled' }])).toBeNull()
        expect(waitsOnLine(task({ waitsOn: [ref] }), [])).toBe('Waits on a task you can’t see')
        expect(waitingOn(waits, [{ ...ref, title: 'Draft the note', status: 'open' }])).toEqual([{ ...ref, title: 'Draft the note', status: 'open' }, hidden])
    })

    it('knows a named task from the store, which follows live events, before what a read said', () => {
        noteTaskRefs('org', [{ ...ref, title: 'Draft the note', status: 'open' }, hidden])
        expect(waitsOnLine(task({ waitsOn: [ref] }), read(() => useTaskRefs('org')))).toBe('Waits on: Draft the note')
        noteTasks('org', [{ ...other, status: 'done', result: 'written', updatedAt: '2026-12-01T12:00:00.000Z' }])
        const refs = read(() => useTaskRefs('org'))
        expect(waitsOnLine(task({ waitsOn: [ref] }), refs)).toBeNull()
        expect(refs).toContainEqual(hidden)
    })
})

describe('the columns', () => {
    it('are the statuses, with done and cancelled together, most recently finished first', () => {
        const done = task({ id: 'D1', status: 'done', updatedAt: '2026-12-01T12:00:00.000Z' })
        const cancelled = task({ id: 'D2', status: 'cancelled', updatedAt: '2026-12-01T13:00:00.000Z' })
        const grouped = groupTasks([other, base, done, cancelled, task({ id: 'R', status: 'in_review' }), task({ id: 'B', status: 'blocked' }), task({ id: 'P', status: 'in_progress' })])
        expect(grouped.open).toEqual([other, base])
        expect(grouped.done).toEqual([cancelled, done])
        expect([grouped.in_progress, grouped.blocked, grouped.in_review].map((c) => c.map((t) => t.id))).toEqual([['P'], ['B'], ['R']])
    })

    it('narrow by assignee and by status', () => {
        const mine = task({ id: 'M', assignee: 'arjun', status: 'in_progress' })
        const tasks = [base, mine]
        expect(filterTasks(tasks, { assignee: 'all' })).toEqual(tasks)
        expect(filterTasks(tasks, { assignee: 'unassigned' })).toEqual([base])
        expect(filterTasks(tasks, { assignee: 'arjun' })).toEqual([mine])
        expect(filterTasks(tasks, { assignee: 'all', statuses: ['open'] })).toEqual([base])
    })
})

describe('the done log', () => {
    it('is the finished and cancelled tasks, most recently finished first, under the day each finished', () => {
        const a = task({ id: 'A', status: 'done', result: 'x', updatedAt: '2026-12-03T09:00:00.000Z' })
        const b = task({ id: 'B', status: 'cancelled', updatedAt: '2026-12-03T15:00:00.000Z' })
        const c = task({ id: 'C', status: 'done', result: 'y', updatedAt: '2026-12-01T12:00:00.000Z' })
        const log = doneLog([c, base, a, task({ id: 'P', status: 'in_review' }), b], (stamp) => stamp.slice(0, 10))
        expect(log.map((g) => [g.day, g.tasks.map((t) => t.id)])).toEqual([['2026-12-03', ['B', 'A']], ['2026-12-01', ['C']]])
        expect(doneLog([base], (stamp) => stamp)).toEqual([])
    })
})

describe('a due date', () => {
    it('is a date in words, overdue only while the task is still to be done', () => {
        expect(dueLabel(base, '2026-12-01')).toBeNull()
        expect(dueLabel(task({ due: '2026-12-01' }), '2026-12-01')).toEqual({ text: 'Due today', overdue: false })
        expect(dueLabel(task({ due: '2026-11-30' }), '2026-12-01')).toMatchObject({ overdue: true })
        expect(dueLabel(task({ due: '2026-11-30', status: 'done' }), '2026-12-01')).toMatchObject({ overdue: false })
        expect(dueLabel(task({ due: '2027-01-05' }), '2026-12-01')?.text).toContain('2027')
    })
})

describe('what a member may do', () => {
    it('take is for a live task no one has', () => {
        expect(taskActions(base, 'gagan').take).toBe(true)
        expect(taskActions(task({ assignee: 'arjun' }), 'gagan').take).toBe(false)
        expect(taskActions(task({ status: 'done' }), 'gagan').take).toBe(false)
    })

    it('a task with a reviewer is finished by the reviewer alone', () => {
        const reviewed = task({ status: 'in_review', assignee: 'gagan', reviewer: 'arjun' })
        expect(taskActions(reviewed, 'arjun')).toMatchObject({ approve: true, sendBack: true, markDone: false, sendForReview: false })
        expect(taskActions(reviewed, 'gagan')).toMatchObject({ approve: false, sendBack: false, markDone: false })
        expect(taskActions(task({ status: 'in_progress', reviewer: 'arjun' }), 'gagan')).toMatchObject({ markDone: false, sendForReview: true })
        expect(taskActions(task({ status: 'in_progress', reviewer: 'arjun' }), 'arjun').markDone).toBe(true)
        expect(taskActions(task({ status: 'in_progress' }), 'gagan').markDone).toBe(true)
    })

    it('either end reopens, to in progress when a member still has it', () => {
        expect(taskActions(task({ status: 'cancelled' }), 'gagan')).toMatchObject({ reopen: true, cancel: false, handOn: false, block: false })
        expect(taskActions(base, 'gagan')).toMatchObject({ reopen: false, cancel: true, handOn: true, block: true })
        expect(taskActions(task({ status: 'blocked' }), 'gagan').block).toBe(false)
        expect(reopenedStatus(task({ assignee: 'gagan' }))).toBe('in_progress')
        expect(reopenedStatus(base)).toBe('open')
    })
})
