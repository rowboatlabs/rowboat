import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQuitDrain } from './email-quit-drain.js'

const deferred = <T = void>() => {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('createQuitDrain', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('has nothing to wait for when nothing is held or in flight', async () => {
    const drain = createQuitDrain(1000)
    expect(drain.needsDrain()).toBe(false)
    const flush = vi.fn(async () => {})
    await expect(drain.drain(flush)).resolves.toBe('drained')
    expect(flush).not.toHaveBeenCalled()
  })

  it('needs a drain while a renderer holds something, and not once it reports zero or goes away', () => {
    const drain = createQuitDrain(1000)
    drain.setHeld(1, 2)
    expect(drain.needsDrain()).toBe(true)
    drain.setHeld(1, 0)
    expect(drain.needsDrain()).toBe(false)
    drain.setHeld(2, 1)
    drain.forget(2)
    expect(drain.needsDrain()).toBe(false)
  })

  it('asks only the renderers that hold something to flush, then waits for the calls they start', async () => {
    const drain = createQuitDrain(1000)
    drain.setHeld(7, 1)
    drain.setHeld(8, 0)
    const archive = deferred<{ ok: boolean }>()
    const flush = vi.fn(async () => {
      // The renderer's flush reaches main as a tracked call.
      void drain.track(archive.promise)
    })
    let outcome: string | undefined
    void drain.drain(flush).then((o) => { outcome = o })
    await vi.advanceTimersByTimeAsync(10)
    expect(flush).toHaveBeenCalledWith([7])
    expect(outcome).toBeUndefined()
    archive.resolve({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toBe('drained')
  })

  it('waits for calls already in flight even with no renderer left', async () => {
    const drain = createQuitDrain(1000)
    const trash = deferred<{ ok: boolean }>()
    void drain.track(trash.promise)
    expect(drain.needsDrain()).toBe(true)
    let outcome: string | undefined
    void drain.drain(async () => {}).then((o) => { outcome = o })
    await vi.advanceTimersByTimeAsync(500)
    expect(outcome).toBeUndefined()
    trash.resolve({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toBe('drained')
    expect(drain.needsDrain()).toBe(false)
  })

  it('a failed call still counts as finished', async () => {
    const drain = createQuitDrain(1000)
    const call = deferred()
    drain.track(call.promise).catch(() => {})
    const outcome = drain.drain(async () => {})
    call.reject(new Error('network'))
    await expect(outcome).resolves.toBe('drained')
  })

  it('gives up at the timeout so a quit never hangs', async () => {
    const drain = createQuitDrain(1000)
    drain.setHeld(1, 1)
    // A renderer that never answers, and a call that never returns.
    void drain.track(new Promise(() => {}))
    let outcome: string | undefined
    void drain.drain(() => new Promise(() => {})).then((o) => { outcome = o })
    await vi.advanceTimersByTimeAsync(999)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toBe('timeout')
  })
})
