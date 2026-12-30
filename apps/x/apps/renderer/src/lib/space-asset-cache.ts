import type { spaces } from '@x/shared'
import { invokeSpace } from './spaces-invoke'

/**
 * The files this session last read, so opening one paints at once (2026-12-23, Gagan in
 * rowboat: opening a file in Files waited on its read every time). A row prefetches its
 * file when the pointer reaches it, the open uses that read or the one in flight, and
 * a file read before shows at once while the open reads it again. A read is kept
 * only as the version it was, so the listing's version says whether it is current.
 */

const LIMIT = 40
const reads = new Map<string, spaces.ReadAssetResult>()
const inFlight = new Map<string, Promise<spaces.ReadAssetResult>>()

const keyOf = (orgId: string, spaceId: string, assetId: string) => `${orgId}:${spaceId}:${assetId}`

function remember(key: string, asset: spaces.ReadAssetResult) {
    reads.delete(key)
    reads.set(key, asset)
    while (reads.size > LIMIT) reads.delete(reads.keys().next().value!)
}

/** The last read of a file, if the session has one; `version` asks for that version only. */
export function peekSpaceAsset(orgId: string, spaceId: string, assetId: string, version?: number): spaces.ReadAssetResult | null {
    const asset = reads.get(keyOf(orgId, spaceId, assetId))
    return asset && (version === undefined || asset.version === version) ? asset : null
}

/**
 * Reads the file's head. `share` takes a read already on its way, as an open does; a
 * re-read after a change passes false, since that read may have started before it.
 */
export function readSpaceAsset(orgId: string, spaceId: string, assetId: string, { share = true }: { share?: boolean } = {}): Promise<spaces.ReadAssetResult> {
    const key = keyOf(orgId, spaceId, assetId)
    const pending = inFlight.get(key)
    if (share && pending) return pending
    const read = invokeSpace('spaces:readAsset', { orgId, spaceId, assetId })
        .then((asset) => {
            remember(key, asset)
            return asset
        })
        .finally(() => {
            if (inFlight.get(key) === read) inFlight.delete(key)
        })
    inFlight.set(key, read)
    return read
}

/** Starts reading a file about to be opened, unless the session already holds this version. */
export function prefetchSpaceAsset(orgId: string, spaceId: string, entry: Pick<spaces.SpacesAssetEntry, 'id' | 'version' | 'blob' | 'state'>): void {
    // A blob's bytes load on their own; its read is small and there is little to win.
    if (entry.blob || entry.state) return
    if (peekSpaceAsset(orgId, spaceId, entry.id, entry.version)) return
    readSpaceAsset(orgId, spaceId, entry.id).catch(() => {})
}
