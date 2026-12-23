import { findCells, sheetWindow, spreadsheetFormatOf, type SpreadsheetFormat } from '@x/shared/dist/spreadsheet-window.js'
import { blobAppUrl, fetchBlob } from '@/lib/spaces-presentation'
import * as orgs from './orgs'

// The spreadsheet viewer's two channels, answered in the tab (2026-12-23, Gagan in rowboat: a
// CSV in Files said "spreadsheet:load isn't available in the browser"). The desktop parses in
// its core; here SheetJS runs in the page, loaded only when a sheet opens, over the same
// window and search code (`@x/shared`'s spreadsheet-window).

type SheetRef = {
    path: string
    space?: { orgId: string; spaceId: string; assetId: string; version: number }
    attachment?: { orgId: string; spaceId: string; hash: string }
}

const MAX_PARSE_BYTES = 50 * 1024 * 1024

// One parsed workbook, so paging and searching don't parse it again. A file's version or a
// blob's hash names its bytes, so the key can't go stale.
let parsed: { key: string; format: SpreadsheetFormat; workbook: unknown } | null = null

async function bytesOf(ref: SheetRef): Promise<{ key: string; bytes: Uint8Array }> {
    const blobBytes = async (orgId: string, spaceId: string, hash: string) => {
        const res = await fetchBlob(blobAppUrl({ orgId, spaceId }, hash))
        if (!res.ok) throw new Error(`Could not load the file (${res.status})`)
        return new Uint8Array(await res.arrayBuffer())
    }
    if (ref.attachment) {
        const { orgId, spaceId, hash } = ref.attachment
        return { key: `blob:${hash}`, bytes: await blobBytes(orgId, spaceId, hash) }
    }
    if (ref.space) {
        const { orgId, spaceId, assetId, version } = ref.space
        const asset = await orgs.getClient(orgId).readAsset(spaceId, assetId, version)
        return {
            key: `asset:${orgId}:${spaceId}:${assetId}:${version}`,
            bytes: asset.blob ? await blobBytes(orgId, spaceId, asset.blob.hash) : new TextEncoder().encode(asset.content),
        }
    }
    throw new Error('Only space files and attachments open in the browser')
}

async function workbookFor(ref: SheetRef) {
    const format = spreadsheetFormatOf(ref.path)
    const XLSX = await import('xlsx')
    const { key, bytes } = await bytesOf(ref)
    if (parsed?.key !== key) {
        if (bytes.byteLength > MAX_PARSE_BYTES) {
            throw new Error(`File is too large to open (${Math.round(bytes.byteLength / (1024 * 1024))} MB; limit is 50 MB)`)
        }
        // codepage 65001 = UTF-8, as core reads it: BOM-less CSV would otherwise decode as cp1252.
        parsed = { key, format, workbook: XLSX.read(bytes, { type: 'array', codepage: 65001 }) }
    }
    return { XLSX, workbook: parsed.workbook, format: parsed.format, etag: key }
}

export async function loadSheet(args: SheetRef & { sheet?: string; offset: number; limit: number }) {
    const { XLSX, workbook, format, etag } = await workbookFor(args)
    return { format, etag, ...sheetWindow(XLSX, workbook, format, args.sheet, args.offset, args.limit) }
}

export async function findInSheet(args: SheetRef & { sheet?: string; query: string; maxMatches?: number }) {
    const { XLSX, workbook, format } = await workbookFor(args)
    return findCells(XLSX, workbook, format, args.sheet, args.query, args.maxMatches)
}
