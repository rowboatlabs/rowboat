import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

// Your tasks (2026-12-01) are Harbor's answer, asked again when a `task`
// event says one moved, and left alone for frames that cannot move one.

const feeds = vi.hoisted(() => ({ listeners: [] as Array<(event: unknown) => void> }))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: (listener: (event: unknown) => void) => { feeds.listeners.push(listener); return () => {} } }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { FINISHED_DAYS, readFinishedFrom, resetMyTasks, useAllTasks, useMyTasks } from './spaces-my-tasks'
import { noteTasks, resetTaskStore, useKnownTask, useLatestTasks, useTaskRefs } from './spaces-tasks'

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
        // With what was finished lately (2026-12-20): since the start of the day FINISHED_DAYS ago.
        const asked = (invoke.mock.calls as unknown as Array<[string, { orgId: string; finishedSince?: string }]>).find(([channel]) => channel === 'spaces:allTasks')![1]
        expect(asked.orgId).toBe('org-a')
        const since = new Date(asked.finishedSince!)
        expect([since.getHours(), since.getMinutes()]).toEqual([0, 0])
        expect(Math.round((Date.now() - since.getTime()) / 86_400_000)).toBeGreaterThanOrEqual(FINISHED_DAYS)
        expect(Math.round((Date.now() - since.getTime()) / 86_400_000)).toBeLessThanOrEqual(FINISHED_DAYS + 1)
        expect(mine.result.current.tasks.map((t) => t.id)).toEqual(['mine'])
        // Not asked for until it is looked at.
        expect(renderHook(() => useAllTasks(null)).result.current).toEqual({ tasks: [], loaded: false })

        invoke.mockClear()
        act(() => emit({ kind: 'event', spaceId: 'S2', event: { type: 'task', task: task('theirs', 'S2'), action: 'updated', by: { memberId: 'gagan', actingMode: 'direct' } } }))
        await act(async () => { await vi.advanceTimersByTimeAsync(600) })
        expect((invoke.mock.calls as unknown as string[][]).map((call) => call[0]).sort()).toEqual(['spaces:allTasks', 'spaces:myTasks'])
    })

    it('going back to an older period asks for finished tasks from its start, and never narrows again', async () => {
        answer = { tasks: [], refs: [] }
        const { result } = renderHook(() => useAllTasks('org-a'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        const sinceOf = () => (invoke.mock.calls as unknown as Array<[string, { finishedSince?: string }]>).filter(([channel]) => channel === 'spaces:allTasks').pop()![1].finishedSince
        invoke.mockClear()
        // Within what is already held: nothing is asked.
        act(() => readFinishedFrom('org-a', new Date()))
        expect(invoke).not.toHaveBeenCalled()
        const old = new Date(2025, 0, 1)
        act(() => readFinishedFrom('org-a', old))
        await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
        expect(sinceOf()).toBe(old.toISOString())
        act(() => readFinishedFrom('org-a', new Date(2026, 0, 1)))
        await act(async () => { await vi.advanceTimersByTimeAsync(10) })
        expect(invoke).toHaveBeenCalledTimes(1)
    })

    it('is an empty list, never an error, against a Harbor with no such route', async () => {
        invoke.mockRejectedValueOnce(new Error('not found'))
        const { result } = renderHook(() => useMyTasks('org-b'))
        await waitFor(() => expect(result.current.loaded).toBe(true))
        expect(result.current.tasks).toEqual([])
    })
})

describe('useLatestTasks', () => {
    it('gives each listed task as the store has it now, and only the listed ones', () => {
        const listed = [task('one'), task('two', 'S2')]
        const { result } = renderHook(() => useLatestTasks('org-a', listed))
        expect(result.current.map((t) => t.status)).toEqual(['in_progress', 'in_progress'])
        const before = result.current
        act(() => noteTasks('org-a', [task('two', 'S2', { status: 'done', updatedAt: '2026-12-02T10:00:00.000Z' }), task('three', 'S2')]))
        expect(result.current.map((t) => [t.id, t.status])).toEqual([['one', 'in_progress'], ['two', 'done']])
        expect(result.current).not.toBe(before)
    })
})
