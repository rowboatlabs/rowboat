import { describe, expect, it } from 'vitest'
import { folderItems, sortFolderItems } from './files-browser'
import { spaceFileKind, spaceFileTitle } from '@/lib/spaces-file-kind'

// The Files page's list (2026-12-17): one folder's children, folders above
// files, titles without `.md`, one icon kind per file.

const entry = (path: string, updatedAt: string, extra: object = {}) => ({ id: path, path, version: 1, updatedAt, ...extra })
const entries = [
    entry('README.md', '2026-12-01T00:00:00Z'),
    entry('plans/launch.md', '2026-12-10T00:00:00Z'),
    entry('plans/onboarding.md', '2026-12-16T00:00:00Z'),
    entry('plans/qa/report.md', '2026-12-17T00:00:00Z'),
    entry('todos/ship.md', '2026-12-05T00:00:00Z'),
    entry('whiteboards/rail.excalidraw', '2026-12-02T00:00:00Z'),
    entry('hero.png', '2026-12-03T00:00:00Z', { blob: { hash: 'h', size: 1, mime: 'image/png' } }),
    entry('old.md', '2026-12-04T00:00:00Z', { state: 'deleted' as const }),
]

describe('the Files list', () => {
    it('lists one folder: its subfolders, with their newest change and file count, then its files', () => {
        const items = folderItems(entries, ['plans/drafts'], 'plans')
        expect(items.map((i) => [i.kind, i.title])).toEqual([
            ['folder', 'qa'], ['folder', 'drafts'], ['page', 'launch'], ['page', 'onboarding'],
        ])
        expect(items[0]).toMatchObject({ updatedAt: '2026-12-17T00:00:00Z', fileCount: 1 })
        expect(items[1]).toMatchObject({ fileCount: 0 })
    })

    it('leaves the trash out of the root', () => {
        expect(folderItems(entries, [], '').map((i) => i.title)).not.toContain('old')
    })

    it('sorts by modified or by name, folders always first', () => {
        const items = folderItems(entries, [], 'plans')
        expect(sortFolderItems(items, { key: 'modified', dir: 'desc' }).map((i) => i.title)).toEqual(['qa', 'onboarding', 'launch'])
        expect(sortFolderItems(items, { key: 'name', dir: 'desc' }).map((i) => i.title)).toEqual(['qa', 'onboarding', 'launch'])
        expect(sortFolderItems(items, { key: 'name', dir: 'asc' }).map((i) => i.title)).toEqual(['qa', 'launch', 'onboarding'])
    })

    it('names and marks each kind of file one way', () => {
        expect(spaceFileTitle('plans/launch.md')).toBe('launch')
        expect(spaceFileTitle('whiteboards/rail.excalidraw')).toBe('rail')
        expect(spaceFileTitle('pricing.pdf')).toBe('pricing.pdf')
        expect(['README.md', 'todos/ship.md', 'whiteboards/rail.excalidraw', 'hero.png'].map((p) => spaceFileKind(entries.find((e) => e.path === p)!)))
            .toEqual(['page', 'todo', 'board', 'image'])
        expect(spaceFileKind({ path: 'pricing.pdf', blob: { hash: 'h', size: 1, mime: 'application/pdf' } })).toBe('file')
    })
})

// Browse mode (2026-12-17, spaces-ux plans/files-view-two-modes.md).
describe('Browse mode', () => {
    const by = (memberId: string) => ({ memberId, actingMode: 'direct' as const })
    it('names who edited the newest file inside a folder as the folder\'s editor', () => {
        const items = folderItems([
            entry('qa/a.md', '2026-12-10T00:00:00Z', { lastEditedBy: by('arjun') }),
            entry('qa/deep/b.md', '2026-12-16T00:00:00Z', { lastEditedBy: by('gagan') }),
            entry('qa/c.md', '2026-12-12T00:00:00Z', { lastEditedBy: by('harsh') }),
        ], [], '')
        expect(items[0]).toMatchObject({ kind: 'folder', title: 'qa', fileCount: 3, editor: by('gagan') })
    })

    it('leaves a folder with no known editor without one', () => {
        expect(folderItems([entry('qa/a.md', '2026-12-10T00:00:00Z')], [], '')[0]!.editor).toBeUndefined()
    })
})
