import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// Your tasks (2026-12-01) are Harbor's answer, asked again when a `task`
// event says one moved, and left alone for frames that cannot move one.

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { resetMyTasks, tasksBySpace, useAllTasks, useMyTasks } from './spaces-my-tasks'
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

    it('everyone’s tasks are a list of their own, asked of their own channel and again when a task moves', async () => {
        answer = { tasks: [task('mine')], refs: [] }
        const mine = renderHook(() => useMyTasks('org-a'))
        await waitFor(() => expect(mine.result.current.loaded).toBe(true))
        answer = { tasks: [task('mine'), task('theirs', 'S2', { assignee: 'gagan' })], refs: [] }
        const all = renderHook(() => useAllTasks('org-a'))
        await waitFor(() => expect(all.result.current.tasks.map((t) => t.id)).toEqual(['mine', 'theirs']))
        expect(invoke).toHaveBeenCalledWith('spaces:allTasks', { orgId: 'org-a' })
        expect(mine.result.current.tasks.map((t) => t.id)).toEqual(['mine'])
        // Not asked for until it is looked at.
        expect(renderHook(() => useAllTasks(null)).result.current).toEqual({ tasks: [], loaded: false })

        invoke.mockClear()
        act(() => emit({ kind: 'event', spaceId: 'S2', event: { type: 'task', task: task('theirs', 'S2'), action: 'updated', by: { memberId: 'gagan', actingMode: 'direct' } } }))
        await act(async () => { await vi.advanceTimersByTimeAsync(600) })
        expect((invoke.mock.calls as unknown as string[][]).map((call) => call[0]).sort()).toEqual(['spaces:allTasks', 'spaces:myTasks'])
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
