import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPendingThreadActions, neighbourAfterRemoval, type PendingThreadAction } from './email-undo'

const archive = (threadId: string, wasOpen = false): PendingThreadAction => ({ threadId, kind: 'archive', wasOpen })

describe('createPendingThreadActions', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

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
