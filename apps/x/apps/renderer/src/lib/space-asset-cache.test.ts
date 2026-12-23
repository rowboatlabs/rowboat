import { beforeEach, describe, expect, it, vi } from 'vitest'
import { peekSpaceAsset, prefetchSpaceAsset, readSpaceAsset } from './space-asset-cache'

// Opening a file paints from the session's last read of that version (2026-12-23).

const invoke = vi.fn()
beforeEach(() => {
    vi.clearAllMocks()
    window.ipc = { ...window.ipc, invoke } as typeof window.ipc
})

const asset = (id: string, version: number) => ({ id, path: `${id}.md`, content: `v${version}`, version, recentHistory: [] })

describe('the session file cache', () => {
    it('shares a prefetch with the open that follows it', async () => {
        let resolve!: (v: unknown) => void
        invoke.mockReturnValueOnce(new Promise((r) => { resolve = r }))
        prefetchSpaceAsset('o', 's', { id: 'a', version: 2 })
        const opened = readSpaceAsset('o', 's', 'a')
        resolve(asset('a', 2))
        expect(await opened).toMatchObject({ content: 'v2' })
        expect(invoke).toHaveBeenCalledTimes(1)
        expect(peekSpaceAsset('o', 's', 'a', 2)).toMatchObject({ content: 'v2' })
    })

    it('offers a read only as the version it was, and prefetches again when the listing moves on', async () => {
        invoke.mockResolvedValueOnce(asset('b', 1))
        await readSpaceAsset('o', 's', 'b')
        expect(peekSpaceAsset('o', 's', 'b', 2)).toBeNull()
        prefetchSpaceAsset('o', 's', { id: 'b', version: 1 })
        expect(invoke).toHaveBeenCalledTimes(1)
        invoke.mockResolvedValueOnce(asset('b', 2))
        prefetchSpaceAsset('o', 's', { id: 'b', version: 2 })
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('reads afresh when asked to, and never prefetches a blob or a trashed file', async () => {
        invoke.mockReturnValue(new Promise(() => {}))
        void readSpaceAsset('o', 's', 'c')
        void readSpaceAsset('o', 's', 'c', { share: false })
        expect(invoke).toHaveBeenCalledTimes(2)
        prefetchSpaceAsset('o', 's', { id: 'd', version: 1, blob: { hash: 'h', size: 1, mime: 'image/png' } })
        prefetchSpaceAsset('o', 's', { id: 'e', version: 1, state: 'deleted' })
        expect(invoke).toHaveBeenCalledTimes(2)
    })
})
