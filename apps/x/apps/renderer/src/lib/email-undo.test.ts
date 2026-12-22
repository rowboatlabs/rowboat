import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPendingThreadActions, neighbourAfterRemoval, type PendingThreadAction } from './email-undo'

const archive = (threadId: string, wasOpen = false): PendingThreadAction => ({ threadId, kind: 'archive', wasOpen })

describe('createPendingThreadActions', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  // Flush on quit (2026-12-21).
  it('flushAll sends what is held and settles only once those commits and running ones finish', async () => {
    const finish: Array<() => void> = []
    const commit = vi.fn(() => new Promise<void>((resolve) => { finish.push(resolve) }))
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    vi.advanceTimersByTime(1000) // 'a' is now committing
    pending.add(archive('b'))
    let settled = false
    void pending.flushAll().then(() => { settled = true })
    expect(commit).toHaveBeenCalledTimes(2)
    expect(pending.size).toBe(0)
    expect(pending.busy).toBe(2)
    finish[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    finish[1]()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(true)
    expect(pending.busy).toBe(0)
  })

  it('a failed commit still settles flushAll', async () => {
    const pending = createPendingThreadActions(() => Promise.reject(new Error('offline')), 1000)
    pending.add(archive('a'))
    await expect(pending.flushAll()).resolves.toBeUndefined()
    expect(pending.busy).toBe(0)
  })

  it('reports busy as actions are held, undone and committed', async () => {
    const onBusyChange = vi.fn()
    const pending = createPendingThreadActions(() => Promise.resolve(), 1000, { onBusyChange })
    pending.add(archive('a'))
    pending.add(archive('b'))
    pending.undoLast()
    vi.advanceTimersByTime(1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(onBusyChange.mock.calls.map(([n]) => n)).toEqual([1, 2, 1, 0])
  })

  it('commits an action once the window passes', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    vi.advanceTimersByTime(999)
    expect(commit).not.toHaveBeenCalled()
    expect(pending.has('a')).toBe(true)
    vi.advanceTimersByTime(1)
    expect(commit).toHaveBeenCalledWith(archive('a'))
    expect(pending.has('a')).toBe(false)
  })

  it('undoes the newest action first and never commits it', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    pending.add({ threadId: 'b', kind: 'trash', wasOpen: true })
    expect(pending.undoLast()).toEqual({ threadId: 'b', kind: 'trash', wasOpen: true })
    vi.advanceTimersByTime(1000)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith(archive('a'))
    expect(pending.undoLast()).toBeNull()
  })

  it('replaces an earlier action on the same thread', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    pending.add({ threadId: 'a', kind: 'trash', wasOpen: false })
    vi.advanceTimersByTime(1000)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit.mock.calls[0][0].kind).toBe('trash')
  })

  // The to-do list cancels one held dismiss by its item (2026-12-22, sprint T3).
  it('cancels one held action by id, leaving the rest to commit', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    pending.add(archive('b'))
    expect(pending.cancel('a')).toEqual(archive('a'))
    expect(pending.cancel('a')).toBeNull()
    vi.advanceTimersByTime(1000)
    expect(commit.mock.calls.map((c) => c[0].threadId)).toEqual(['b'])
    expect(pending.cancel('b')).toBeNull()
  })

  it('flushAll commits everything held, once', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('a'))
    pending.add(archive('b'))
    pending.flushAll()
    expect(commit.mock.calls.map((c) => c[0].threadId)).toEqual(['a', 'b'])
    vi.advanceTimersByTime(1000)
    expect(commit).toHaveBeenCalledTimes(2)
  })
})

describe('neighbourAfterRemoval', () => {
  const list = [{ threadId: 'a' }, { threadId: 'b' }, { threadId: 'c' }]
  it('picks the next row', () => expect(neighbourAfterRemoval(list, 'b')?.threadId).toBe('c'))
  it('falls back to the previous row at the end', () => expect(neighbourAfterRemoval(list, 'c')?.threadId).toBe('b'))
  it('is null for the only row or an unknown id', () => {
    expect(neighbourAfterRemoval([{ threadId: 'a' }], 'a')).toBeNull()
    expect(neighbourAfterRemoval(list, 'z')).toBeNull()
  })
})

describe('undoLastGroup', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('undoes a whole batch with one call, and leaves earlier actions held', () => {
    const commit = vi.fn()
    const pending = createPendingThreadActions(commit, 1000)
    pending.add(archive('solo'))
    pending.add({ threadId: 'a', kind: 'archive', wasOpen: false, group: 'g1' })
    pending.add({ threadId: 'b', kind: 'archive', wasOpen: true, group: 'g1' })
    expect(pending.undoLastGroup().map((a) => a.threadId)).toEqual(['a', 'b'])
    expect(pending.size).toBe(1)
    vi.advanceTimersByTime(1000)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledWith(archive('solo'))
  })

  it('undoes a lone action alone, and returns nothing when nothing is held', () => {
    const pending = createPendingThreadActions(vi.fn(), 1000)
    pending.add({ threadId: 'a', kind: 'trash', wasOpen: false, group: 'g1' })
    pending.add(archive('b'))
    expect(pending.undoLastGroup()).toEqual([archive('b')])
    expect(pending.undoLastGroup().map((a) => a.threadId)).toEqual(['a'])
    expect(pending.undoLastGroup()).toEqual([])
  })
})
