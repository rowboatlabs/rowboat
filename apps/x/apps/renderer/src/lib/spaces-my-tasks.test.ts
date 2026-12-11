import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// Your tasks (2026-12-01) are Harbor's answer, asked again when a `task`
// event says one moved, and left alone for frames that cannot move one.

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { countWaitingOnYou, resetMyTasks, tasksBySpace, useMyTasks, useWaitingOnYou, waitsOnYou } from './spaces-my-tasks'
import { resetTaskStore, useKnownTask, useTaskRefs } from './spaces-tasks'

const task = (id: string, spaceId = 'S1', patch: Partial<spaces.Task> = {}): spaces.Task => ({
    id, spaceId, title: id, status: 'in_progress', assignee: 'me', waitsOn: [], outputs: [],
    createdBy: { memberId: 'arjun', actingMode: 'direct' }, createdAt: '2026-12-01T10:00:00.000Z', ...patch,
})
let answer: { tasks: spaces.Task[]; refs: spaces.TaskRefInfo[] }
const invoke = vi.fn(async () => answer)
const emit = (frame: unknown) => { for (const listener of feeds.listeners) listener({ orgId: 'org-a', frame }) }

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    resetMyTasks()
    resetTaskStore()
    invoke.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(() => { vi.useRealTimers() })

describe('useMyTasks', () => {
    it('loads, folds what it read into the task store, and asks again once for a burst of task events', async () => {
        const hidden = { spaceId: 'S9', taskId: 'T9' }
        answer = { tasks: [task('one', 'S1', { waitsOn: [hidden] })], refs: [hidden] }
        const { result } = renderHook(() => useMyTasks('org-a'))
        await waitFor(() => expect(result.current.tasks.map((t) => t.id)).toEqual(['one']))
        expect(result.current.loaded).toBe(true)
        expect(invoke).toHaveBeenCalledTimes(1)
        expect(invoke).toHaveBeenCalledWith('spaces:myTasks', { orgId: 'org-a' })
        // A task opened from the page is drawn before its space has been asked.
        expect(renderHook(() => useKnownTask('org-a', 'S1', 'one')).result.current?.id).toBe('one')
        expect(renderHook(() => useTaskRefs('org-a')).result.current).toContainEqual(hidden)

        answer = { tasks: [task('two'), task('one')], refs: [] }
        const moved = { kind: 'event', spaceId: 'S1', event: { type: 'task', task: task('two'), action: 'created', by: { memberId: 'arjun', actingMode: 'direct' } } }
        act(() => {
            emit(moved)
            emit(moved)
            emit({ kind: 'event', spaceId: 'S1', event: { type: 'message' } })
            emit({ kind: 'presence', spaceId: 'S1' })
        })
        await act(async () => { await vi.advanceTimersByTimeAsync(600) })
        await waitFor(() => expect(result.current.tasks.map((t) => t.id)).toEqual(['two', 'one']))
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('is an empty list, never an error, against a Harbor with no such route', async () => {
        invoke.mockRejectedValueOnce(new Error('not found'))
        const { result } = renderHook(() => useMyTasks('org-b'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        expect(result.current.tasks).toEqual([])
    })
})

describe('tasksBySpace', () => {
    it('groups tasks by space in the order the spaces are given, with one not named last', () => {
        const grouped = tasksBySpace([task('a', 'S2'), task('b', 'S1'), task('c', 'S9'), task('d', 'S2')], ['S1', 'S2'])
        expect(grouped.map((g) => [g.spaceId, g.tasks.map((t) => t.id)])).toEqual([['S1', ['b']], ['S2', ['a', 'd']], ['S9', ['c']]])
    })
})

// The Tasks tab's badge (2026-12-10, spaces-ux plans/tasks-tab-badge.md).
describe('waitsOnYou', () => {
    it.each([
        ['open', true], ['in_progress', true], ['blocked', true], ['in_review', false], ['done', false], ['cancelled', false],
    ] as const)('as the assignee, a task %s → %s', (status, yes) => {
        expect(waitsOnYou({ assignee: 'me', status }, 'me')).toBe(yes)
    })

    it.each([
        ['in_review', true], ['open', false], ['in_progress', false], ['done', false],
    ] as const)('as the reviewer, a task %s → %s', (status, yes) => {
        expect(waitsOnYou({ assignee: 'sam', reviewer: 'me', status }, 'me')).toBe(yes)
    })

    it('is never someone else\'s task, an open one no one has, or anyone\'s without a self', () => {
        expect(waitsOnYou({ assignee: 'sam', status: 'open' }, 'me')).toBe(false)
        expect(waitsOnYou({ status: 'open' }, 'me')).toBe(false)
        expect(waitsOnYou({ assignee: 'me', status: 'open' }, undefined)).toBe(false)
    })
})

describe('countWaitingOnYou', () => {
    it('counts this space only, each task once, by its newer copy', () => {
        const old = task('T1', 'S1', { status: 'in_progress', updatedAt: '2026-12-10T10:00:00.000Z' })
        const done = task('T1', 'S1', { status: 'done', updatedAt: '2026-12-10T11:00:00.000Z' })
        const mine = [old, task('T2', 'S1'), task('T3', 'S2'), task('T4', 'S1', { assignee: 'sam', reviewer: 'me', status: 'in_review' })]
        expect(countWaitingOnYou([mine], 'S1', 'me')).toBe(3)
        // The space's store has heard T1 was finished, and of T5 just handed over.
        expect(countWaitingOnYou([mine, [done, task('T5', 'S1', { status: 'open' })]], 'S1', 'me')).toBe(3)
        expect(countWaitingOnYou([[done], mine], 'S1', 'me')).toBe(2)
        expect(countWaitingOnYou([mine], 'S2', 'me')).toBe(1)
    })

    it('drops a task handed to someone else', () => {
        const handed = task('T2', 'S1', { assignee: 'sam', updatedAt: '2026-12-10T12:00:00.000Z' })
        expect(countWaitingOnYou([[task('T2', 'S1')], [handed]], 'S1', 'me')).toBe(0)
    })
})

describe('useWaitingOnYou', () => {
    it('reads your tasks when it mounts, and moves with a task event', async () => {
        answer = { tasks: [task('T1'), task('T2'), task('T3', 'S2')], refs: [] }
        const { result } = renderHook(() => useWaitingOnYou('org-a', 'S1', 'me'))
        await waitFor(() => expect(result.current).toBe(2))
        act(() => emit({ kind: 'event', event: { type: 'task', task: task('T1', 'S1', { status: 'done', updatedAt: '2026-12-10T12:00:00.000Z' }) } }))
        expect(result.current).toBe(1)
    })
})
