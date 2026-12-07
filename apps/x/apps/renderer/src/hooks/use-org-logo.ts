import { useEffect, useSyncExternalStore } from 'react'
import { useProfileImage } from '@/hooks/use-profile-image'

// The org's logo (2026-12-07, Harbor getOrgLogo): read once per org per
// session and shared by every place that draws the org (switcher, rail, tab
// icon). Harbor sends no live event when an admin changes it, so another
// member's open app sees a new logo on its next load; the admin's own app
// updates at once through setOrgLogoUrl.

const logos = new Map<string, string | null>()
const requested = new Set<string>()
const listeners = new Set<() => void>()

function emit(): void {
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/** After this app set or cleared the logo: every view of the org redraws. */
export function setOrgLogoUrl(orgId: string, logoUrl: string | null): void {
    requested.add(orgId)
    logos.set(orgId, logoUrl)
    emit()
}

function load(orgId: string): void {
    if (requested.has(orgId)) return
    requested.add(orgId)
    window.ipc.invoke('spaces:getOrgLogo', { orgId }).then(
        ({ logoUrl }) => setOrgLogoUrl(orgId, logoUrl ?? null),
        // An org on an older Harbor has no route: keep the monogram, and try again next session.
        () => { logos.set(orgId, null); emit() },
    )
}

/** The org's logo URL on Harbor (null: none; undefined: not known yet). */
export function useOrgLogoUrl(orgId?: string): string | null | undefined {
    const url = useSyncExternalStore(subscribe, () => (orgId ? logos.get(orgId) : undefined))
    useEffect(() => { if (orgId) load(orgId) }, [orgId])
    return url
}

/** The logo as an image source, loaded through the org's authenticated client, or undefined. */
export function useOrgLogo(orgId?: string): string | undefined {
    return useProfileImage(orgId, useOrgLogoUrl(orgId) ?? undefined)
}

/** Tests only. */
export function resetOrgLogosForTest(): void {
    logos.clear()
    requested.clear()
}
