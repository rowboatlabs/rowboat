// Flush on quit (2026-12-21, #1809; Home added 2027-01-01, #1841).
// Undo holds actions for a few seconds. Ask each renderer to send what
// it holds and wait for those calls, even if the page goes away. A timeout
// bounds the wait so a quit never hangs on a slow or dead network.

/** The IPC channels whose calls a quit waits for: the held triage actions (mute's second call is an archive). */
export const DRAIN_ON_QUIT_CHANNELS: ReadonlySet<string> = new Set([
  'gmail:archiveThread',
  'gmail:trashThread',
  'gmail:snoozeThread',
  'gmail:muteThread',
  'todo:dismiss',
])

/** Long enough for a provider call on a slow network, short enough that a quit still feels like a quit. */
export const QUIT_DRAIN_TIMEOUT_MS = 8000

export type DrainOutcome = 'drained' | 'timeout'

export interface QuitDrain {
  /** Track a call so a quit waits for it. Returns the same promise. */
  track<T>(call: Promise<T>): Promise<T>
  /** A renderer's report of how much it holds or is still sending. */
  setHeld(rendererId: number, count: number): void
  /** The renderer went away; it holds nothing any more. */
  forget(rendererId: number): void
  /** Whether a quit has anything to wait for. */
  needsDrain(): boolean
  /**
   * Ask the renderers that hold something to flush (`flush` resolves once
   * they say they are done), then wait for every tracked call, all within
   * the timeout.
   */
  drain(flush: (rendererIds: number[]) => Promise<void>): Promise<DrainOutcome>
}

export function createQuitDrain(timeoutMs: number = QUIT_DRAIN_TIMEOUT_MS): QuitDrain {
  const inFlight = new Set<Promise<unknown>>()
  const held = new Map<number, number>()

  const settleInFlight = async () => {
    // A flush can start new calls while we wait, so loop until none are left.
    while (inFlight.size > 0) await Promise.allSettled([...inFlight])
  }

  return {
    track(call) {
      const settled = call.then(() => undefined, () => undefined)
      inFlight.add(settled)
      void settled.then(() => inFlight.delete(settled))
      return call
    },
    setHeld(rendererId, count) {
      if (count > 0) held.set(rendererId, count)
      else held.delete(rendererId)
    },
    forget(rendererId) {
      held.delete(rendererId)
    },
    needsDrain() {
      return held.size > 0 || inFlight.size > 0
    },
    async drain(flush) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<DrainOutcome>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs)
      })
      const work = (async (): Promise<DrainOutcome> => {
        const rendererIds = [...held.keys()]
        if (rendererIds.length > 0) {
          try {
            await flush(rendererIds)
          } catch {
            // A renderer that cannot answer still sent what it could; wait for that.
          }
        }
        await settleInFlight()
        return 'drained'
      })()
      try {
        return await Promise.race([work, timeout])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}
