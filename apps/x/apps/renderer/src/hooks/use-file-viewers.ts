import { useEffect, useRef, useState } from 'react'
import { useSpaceLive } from '@/hooks/use-spaces'
import { canActInSpace } from '@/lib/spaces-access'

// Who else has this file open (2026-12-21, the Files redesign's "viewing" in a file's bar). The
// space's presence frame scoped to the file: `viewing` while it is open, renewed every 20s, `idle`
// on leaving it. A lease not renewed in 45s has gone, as a stream's does.

const RENEW_MS = 20_000
const TTL_MS = 45_000

/** `assetId` null: no file is open, so nothing is said or heard. */
export function useFileViewers(orgId: string, spaceId: string, assetId: string | null, selfMemberId: string): string[] {
    // Keyed by the file, so stepping to the next one starts with nobody without an effect to clear it.
    const leases = useRef<{ assetId: string | null; at: Map<string, number> }>({ assetId, at: new Map() })
    const [seen, setSeen] = useState<{ assetId: string | null; ids: string[] }>({ assetId, ids: [] })
    const current = () => {
        if (leases.current.assetId !== assetId) leases.current = { assetId, at: new Map() }
        return leases.current.at
    }

    useSpaceLive(assetId ? orgId : null, assetId ? spaceId : null, (frame) => {
        if (frame.kind !== 'presence' || !assetId || frame.assetId !== assetId || frame.memberId === selfMemberId) return
        const at = current()
        if (frame.state === 'viewing' || frame.state === 'typing') at.set(frame.memberId, Date.now())
        else at.delete(frame.memberId)
        setSeen({ assetId, ids: [...at.keys()] })
    })

    useEffect(() => {
        const timer = setInterval(() => {
            const now = Date.now()
            let changed = false
            const { assetId: of, at } = leases.current
            for (const [memberId, when] of at) {
                if (now - when > TTL_MS) {
                    at.delete(memberId)
                    changed = true
                }
            }
            if (changed) setSeen({ assetId: of, ids: [...at.keys()] })
        }, 5_000)
        return () => clearInterval(timer)
    }, [])

    useEffect(() => {
        if (!assetId || !canActInSpace(orgId, spaceId)) return
        const send = (state: 'viewing' | 'idle') => void window.ipc.invoke('spaces:presence', { orgId, spaceId, state, assetId }).catch(() => {})
        send('viewing')
        const timer = setInterval(() => send('viewing'), RENEW_MS)
        return () => {
            clearInterval(timer)
            send('idle')
        }
    }, [orgId, spaceId, assetId])

    return seen.assetId === assetId ? seen.ids : []
}
