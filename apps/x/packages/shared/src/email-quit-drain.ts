// Flush on quit (2026-12-21). Undo (`z`) holds an archive, trash, snooze or
// mute in the email view for a few seconds before sending it, so quitting
// inside that window used to drop the action. Before letting the app quit,
// the main process uses this to ask each email view that holds something to
// send it now, then waits for those mailbox calls to finish. A timeout bounds
// the wait so a quit never hangs on a slow or dead network.

/** The IPC channels whose calls a quit waits for: the held triage actions (mute's second call is an archive). */
export const DRAIN_ON_QUIT_CHANNELS: ReadonlySet<string> = new Set([
  'gmail:archiveThread',
  'gmail:trashThread',
  'gmail:snoozeThread',
  'gmail:muteThread',
])

/** Long enough for a provider call on a slow network, short enough that a quit still feels like a quit. */
export const QUIT_DRAIN_TIMEOUT_MS = 8000

export type DrainOutcome = 'drained' | 'timeout'

export interface QuitDrain {
  /** Track a mailbox call so a quit waits for it. Returns the same promise. */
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
