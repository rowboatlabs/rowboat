import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPendingThreadActions, type HeldAction, type PendingThreadActions } from '@/lib/email-undo'

// Main tracks one count and expects one reply per renderer (2027-01-01,
// #1841). Home and Email can overlap, e.g. a dismissal is still being
// written when the user switches to Email and archives a thread.
type Queue = Pick<PendingThreadActions, 'busy' | 'flushAll'>
const queues = new Map<Queue, () => void>()
let offFlush: (() => void) | undefined

function reportHeld() {
  let count = 0
  for (const queue of queues.keys()) count += queue.busy
  void window.ipc.invoke('email:heldCount', { count }).catch(() => {})
}

export function usePendingActions<A extends HeldAction>(commit: (action: A, unloading: boolean) => Promise<void>) {
  const commitRef = useRef(commit)
  useLayoutEffect(() => { commitRef.current = commit }, [commit])
  const unloading = useRef(false)
  const [pending] = useState(() => createPendingThreadActions<A>(
    (action) => commitRef.current(action, unloading.current),
    undefined,
    { onBusyChange: () => { if (!unloading.current) reportHeld() } },
  ))

  useEffect(() => {
    const remove = () => {
      // A hidden section can become visible again before its write finishes.
      if (queues.get(pending) !== onPageHide) return
      queues.delete(pending)
      if (!queues.size) {
        offFlush?.()
        offFlush = undefined
      }
    }
    const onPageHide = () => {
      // Reload or window close cannot wait for a reply. Send now and leave
      // the in-flight calls to main. A beforeunload can still be cancelled.
      if (!pending.busy) return
      unloading.current = true
      void pending.flushAll()
      remove()
      reportHeld()
    }
    queues.set(pending, onPageHide)
    offFlush ??= window.ipc.on('email:flushPending', ({ requestId }) => {
      void Promise.all([...queues.keys()].map((q) => q.flushAll())).then(() => {
        void window.ipc.invoke('email:pendingFlushed', { requestId }).catch(() => {})
      })
    })
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      if (pending.busy) void pending.flushAll().then(remove)
      else remove()
    }
  }, [pending])
  return pending
}
