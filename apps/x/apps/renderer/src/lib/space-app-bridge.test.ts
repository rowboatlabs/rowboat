import { describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { answerAppRequest, appBuildStamp, appDataChanges, type AppBridgeHost } from './space-app-bridge'

const entry = (id: string, path: string, version = 1, extra: Partial<spaces.SpacesAssetEntry> = {}) =>
    ({ id, path, version, updatedAt: '2026-12-15T10:00:00.000Z', ...extra }) as spaces.SpacesAssetEntry

const listing = [
    entry('m', 'apps/activity/rowboat-app.json'),
    entry('p', 'apps/activity/dist/index.html', 2),
    entry('d1', 'apps/activity/data/activity.json', 4),
    entry('d2', 'apps/activity/data/weeks/50.json'),
    entry('img', 'apps/activity/data/chart.png', 1, { blob: { hash: 'h', size: 1, mime: 'image/png' } }),
    entry('gone', 'apps/activity/data/old.json', 1, { state: 'deleted' }),
    entry('other', 'apps/board/data/activity.json'),
    entry('secret', 'notes/secret.md'),
]

const host = (over: Partial<AppBridgeHost> = {}): AppBridgeHost => ({
    folder: 'activity',
    manifest: { schemaVersion: 1, name: 'activity', description: 'Merged PRs', entry: 'index.html' },
    theme: 'dark',
    space: { id: 's', name: 'rowboat' },
    me: { id: 'arjun', name: 'Arjun' },
    entries: () => listing,
    readText: vi.fn(async () => ({ content: '{"merged":3}', version: 4 })),
    ...over,
})

describe("a space app's bridge", () => {
    it('says what the app is, with the name standing in for a missing title', async () => {
        expect(await answerAppRequest({ rowboat: 1, id: 1, method: 'app' }, host())).toEqual({
            rowboat: 1, id: 1, ok: true,
            result: { name: 'activity', title: 'activity', description: 'Merged PRs', theme: 'dark', space: { id: 's', name: 'rowboat' } },
        })
    })

    it('says who is looking', async () => {
        expect(await answerAppRequest({ rowboat: 1, id: 2, method: 'me' }, host())).toMatchObject({ ok: true, result: { id: 'arjun', name: 'Arjun' } })
    })

    it("lists the app's own live data files and nothing else in the space", async () => {
        const answer = await answerAppRequest({ rowboat: 1, id: 3, method: 'data.list' }, host())
        expect(answer).toMatchObject({ ok: true })
        expect((answer as { result: { files: { path: string }[] } }).result.files.map((f) => f.path)).toEqual(['activity.json', 'chart.png', 'weeks/50.json'])
    })

    it('reads a data file by its path inside data/', async () => {
        const h = host()
        expect(await answerAppRequest({ rowboat: 1, id: 4, method: 'data.read', params: { path: 'activity.json' } }, h)).toEqual({
            rowboat: 1, id: 4, ok: true,
            result: { path: 'activity.json', content: '{"merged":3}', version: 4, updatedAt: '2026-12-15T10:00:00.000Z' },
        })
        expect(h.readText).toHaveBeenCalledWith('d1')
    })

    it('reads nothing outside data/: no climbing out, no other app, no deleted or binary file', async () => {
        const h = host()
        for (const path of ['../dist/index.html', '../../board/data/activity.json', '../../../notes/secret.md', '/notes/secret.md', 'old.json', 'chart.png', 'missing.json']) {
            const answer = await answerAppRequest({ rowboat: 1, id: 5, method: 'data.read', params: { path } }, h)
            expect(answer, path).toMatchObject({ rowboat: 1, id: 5, ok: false })
        }
        expect(h.readText).not.toHaveBeenCalled()
    })

    it('answers a request it does not know, and ignores what is not a request', async () => {
        expect(await answerAppRequest({ rowboat: 1, id: 6, method: 'data.write', params: {} }, host())).toMatchObject({ id: 6, ok: false })
        expect(await answerAppRequest({ hello: 'world' }, host())).toBeNull()
        expect(await answerAppRequest('reply', host())).toBeNull()
        expect(await answerAppRequest(null, host())).toBeNull()
    })

    it('passes on a failed read as the answer', async () => {
        const h = host({ readText: async () => { throw new Error('offline') } })
        expect(await answerAppRequest({ rowboat: 1, id: 7, method: 'data.read', params: { path: 'activity.json' } }, h)).toEqual({ rowboat: 1, id: 7, ok: false, error: 'offline' })
    })
})

describe("what the frame is told of its data", () => {
    it('names each file that was written, added or removed, and no file of another app', () => {
        const after = [
            ...listing.filter((e) => e.id !== 'd1' && e.id !== 'd2' && e.id !== 'other'),
            entry('d1', 'apps/activity/data/activity.json', 5),
            entry('new', 'apps/activity/data/weeks/51.json'),
            entry('other', 'apps/board/data/activity.json', 9),
        ]
        expect(appDataChanges(listing, after, 'activity')).toEqual([
            { rowboat: 1, event: 'data.changed', path: 'activity.json' },
            { rowboat: 1, event: 'data.changed', path: 'weeks/51.json' },
            { rowboat: 1, event: 'data.changed', path: 'weeks/50.json', deleted: true },
        ])
        expect(appDataChanges(listing, listing, 'activity')).toEqual([])
    })
})

describe("an app's build stamp", () => {
    it('moves when its manifest or a page changes, and not when its data does', () => {
        const stamp = appBuildStamp(listing, 'activity')
        const withData = listing.map((e) => e.id === 'd1' ? { ...e, version: 9 } : e)
        const withPage = listing.map((e) => e.id === 'p' ? { ...e, version: 3 } : e)
        const withManifest = listing.map((e) => e.id === 'm' ? { ...e, version: 2 } : e)
        expect(appBuildStamp(withData, 'activity')).toBe(stamp)
        expect(appBuildStamp(withPage, 'activity')).not.toBe(stamp)
        expect(appBuildStamp(withManifest, 'activity')).not.toBe(stamp)
    })
})
