import { APEX_HOST, DEV_HARBOR } from './config'

// The public page's address (2026-12-25, "public showcase" in rowboat; harbor
// spec §5 Public spaces): /public/<org address>/<space>[/t/<message>]. Harbor's
// /p/<space> on the org's own address redirects here. `public` is reserved as
// an org's slug (harbor apex.ts), so /<org> never means this.

export interface PublicTarget {
    address: string
    spaceId: string
    /** A thread, by any message in it. */
    threadId?: string
}

export function parsePublicPath(pathname: string): PublicTarget | null {
    let parts: string[]
    try {
        parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
    } catch {
        return null
    }
    const [root, address, spaceId, kind, threadId] = parts
    if (root !== 'public' || !address || !spaceId) return null
    return { address, spaceId, ...(kind === 't' && threadId ? { threadId } : {}) }
}

export function publicPath(target: PublicTarget): string {
    const space = `/public/${encodeURIComponent(target.address)}/${encodeURIComponent(target.spaceId)}`
    return target.threadId ? `${space}/t/${encodeURIComponent(target.threadId)}` : space
}

/**
 * The org's Harbor, or null for an address that isn't an org on this
 * deployment. The page is ours and the address is whatever the link says, so
 * nothing else may be shown in it (or sent this browser's session).
 */
export function publicOrgUrl(address: string): string | null {
    if (DEV_HARBOR) return DEV_HARBOR
    const slug = address.endsWith(`.${APEX_HOST}`) ? address.slice(0, -(APEX_HOST.length + 1)) : ''
    return /^[a-z0-9-]+$/.test(slug) ? `https://${address}` : null
}
