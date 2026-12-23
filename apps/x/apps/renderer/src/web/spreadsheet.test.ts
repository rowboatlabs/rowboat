import { beforeEach, describe, expect, it, vi } from 'vitest'

// A sheet opens in the browser (2026-12-23): the space file's bytes, parsed in the page.

const readAsset = vi.fn()
vi.mock('./orgs', () => ({ getClient: () => ({ readAsset }) }))

const { findInSheet, loadSheet } = await import('./spreadsheet')

const csv = 'name,owner\nPR 1,gagan\nPR 2,arjun\nPR 3,gagan\n'
const ref = (version: number) => ({ path: 'todos/prs.csv', space: { orgId: 'o', spaceId: 's', assetId: 'a', version } })

beforeEach(() => readAsset.mockReset())

describe('spreadsheets on the web', () => {
    it('windows a text CSV at the version asked for, with its first row for the header', async () => {
        readAsset.mockResolvedValue({ id: 'a', path: 'todos/prs.csv', content: csv, version: 2, recentHistory: [] })
        const res = await loadSheet({ ...ref(2), offset: 2, limit: 10 })
        expect(readAsset).toHaveBeenCalledWith('s', 'a', 2)
        expect(res).toMatchObject({ format: 'csv', totalRows: 4, totalColumns: 2, offset: 2, firstRow: ['name', 'owner'] })
        expect(res.rows).toEqual([['PR 2', 'arjun'], ['PR 3', 'gagan']])
    })

    it('finds cells in the same parse', async () => {
        readAsset.mockResolvedValue({ id: 'a', path: 'todos/prs.csv', content: csv, version: 3, recentHistory: [] })
        await loadSheet({ ...ref(3), offset: 0, limit: 10 })
        expect(await findInSheet({ ...ref(3), query: 'gagan' })).toMatchObject({ total: 2, matches: [{ row: 1, col: 1 }, { row: 3, col: 1 }] })
    })

    it('refuses a local path, which the browser cannot read', async () => {
        await expect(loadSheet({ path: '/tmp/x.csv', offset: 0, limit: 10 })).rejects.toThrow(/space files/)
    })
})
