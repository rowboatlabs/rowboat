import { useEffect, useState } from 'react'

// Whether an org runs a person's own agent on its server (2026-12-24, harbor
// spec §8 Your Rowboat on the server): `me` says so, and the composer offers
// `@rowboat` only where posting it starts a turn. Asked once per org for the
// life of the window: it is a fact about the deployment, not about a space.
const asked = new Map<string, Promise<boolean>>()

export function serverRowboatOf(orgId: string): Promise<boolean> {
    let request = asked.get(orgId)
    if (!request) {
        request = window.ipc.invoke('spaces:getProfile', { orgId }).then((r) => r.serverRowboat === true)
        // A failed read is asked again next time, not remembered as "no".
        request.catch(() => asked.delete(orgId))
        asked.set(orgId, request)
    }
    return request
}

export function useServerRowboat(orgId: string | undefined): boolean {
    // The answer is kept with the org it is for, so another org's never shows while this one's is read.
    const [answer, setAnswer] = useState<{ orgId: string; available: boolean } | null>(null)
    useEffect(() => {
        if (!orgId) return
        let live = true
        serverRowboatOf(orgId).then((available) => { if (live) setAnswer({ orgId, available }) }, () => {})
        return () => { live = false }
    }, [orgId])
    return answer !== null && answer.orgId === orgId && answer.available
}

/** For tests: forget what was asked. */
export function resetServerRowboat(): void {
    asked.clear()
}
