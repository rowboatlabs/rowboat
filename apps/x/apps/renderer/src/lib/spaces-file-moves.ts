import type { DragEvent } from 'react'
import type { spaces } from '@x/shared'
import { toast } from '@/components/kit/toast'
import { invokeSpace } from '@/lib/spaces-invoke'

// Moving a file between folders, from wherever it is listed (2026-12-17,
// spaces-ux plans/files-view-two-modes.md): the tree beside an open file, and
// the Files page's rows and breadcrumb, which took over the tree's drag-to-move
// in Browse mode.

/** What a dragged file row carries: its asset id. A folder row or a breadcrumb folder takes it. */
export const ASSET_DRAG_MIME = 'application/x-rowboat-asset-id'

export function dragHasAsset(e: DragEvent): boolean {
    return Array.from(e.dataTransfer.types).includes(ASSET_DRAG_MIME)
}

/**
 * Move a file to a new path. Folders are path prefixes, so a rename and a move
 * are one change; the file keeps its id, so whatever has it open stays open.
 */
export async function moveSpaceAsset(orgId: string, spaceId: string, entry: spaces.SpacesAssetEntry, toPath: string): Promise<void> {
    if (!toPath || toPath === entry.path) return
    try {
        const res = await invokeSpace('spaces:moveAsset', { orgId, spaceId, assetId: entry.id, toPath, baseVersion: entry.version })
        if (res.outcome === 'conflict') toast.error(`${entry.path} changed meanwhile — try again`)
        else toast.success(`Moved to ${toPath}`)
    } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Could not move')
    }
}

/** Drop the file in `e` into `folder` ('' is the top), keeping its name. */
export function dropAssetInto(e: DragEvent, folder: string, orgId: string, spaceId: string, entryById: ReadonlyMap<string, spaces.SpacesAssetEntry>): void {
    const assetId = e.dataTransfer.getData(ASSET_DRAG_MIME)
    const entry = assetId ? entryById.get(assetId) : undefined
    if (!entry) return
    const name = entry.path.split('/').pop()!
    void moveSpaceAsset(orgId, spaceId, entry, folder ? `${folder}/${name}` : name)
}
