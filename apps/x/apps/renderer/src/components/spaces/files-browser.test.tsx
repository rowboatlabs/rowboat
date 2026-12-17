import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderItems, sortFolderItems } from './files-browser'
import { spaceFileKind, spaceFileTitle } from '@/lib/spaces-file-kind'
import { FileTree } from './files-tab'
import { SpaceFilesView, newFilePath } from './space-files-view'

vi.mock('@/components/markdown-editor', () => ({ MarkdownEditor: () => null }))
vi.mock('@/components/rich-markdown-viewer', () => ({ RichMarkdownViewer: () => null }))
vi.mock('./document-viewer', () => ({ SpaceDocumentViewer: () => null }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

afterEach(cleanup)

// The Files page's list (2026-12-17): one folder's children, folders above
// files, titles without `.md`, one icon kind per file.

const entry = (path: string, updatedAt: string, extra: object = {}) => ({ id: path, path, version: 1, updatedAt, ...extra })
const entries = [
    entry('README.md', '2026-12-01T00:00:00Z'),
    entry('plans/launch.md', '2026-12-10T00:00:00Z'),
    entry('plans/onboarding.md', '2026-12-16T00:00:00Z'),
    entry('plans/qa/report.md', '2026-12-17T00:00:00Z', { lastEditedBy: { memberId: 'gagan', actingMode: 'direct' } }),
    entry('plans/qa/older.md', '2026-12-01T00:00:00Z', { lastEditedBy: { memberId: 'harsh', actingMode: 'direct' } }),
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
        // A folder's editor is whoever made its newest change (Arjun, 2026-12-17).
        expect(items[0]).toMatchObject({ updatedAt: '2026-12-17T00:00:00Z', fileCount: 2, lastEditedBy: { memberId: 'gagan' } })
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

describe('browse mode', () => {
    const view = (folder?: string, overrides: Partial<Parameters<typeof SpaceFilesView>[0]> = {}) => {
        const props = {
            orgId: 'org', orgAddress: 'org.test', spaceId: 'S', entries, draftFolders: [], unreadAssetIds: new Set<string>(),
            memberNames: new Map([['gagan', 'Gagan']]), selection: folder ? { kind: 'files' as const, folder } : { kind: 'files' as const },
            onSelect: vi.fn(), onCreateFile: vi.fn(), onCreateBoard: vi.fn(), onCreateTodoList: vi.fn(), onUploadFiles: vi.fn(),
            onOpenTrash: vi.fn(), onAddFolder: vi.fn(), onRemoveFolder: vi.fn(), ...overrides,
        }
        render(<SpaceFilesView {...props} />)
        return props
    }

    it('shows one folder, full width, with a breadcrumb that climbs back up', () => {
        const props = view('plans/qa')
        const crumbs = screen.getByRole('navigation', { name: 'Folder' })
        expect(crumbs.textContent).toBe('Files/plans/qa')
        expect(screen.queryByRole('button', { name: 'README' })).toBeNull()
        fireEvent.click(within(crumbs).getByRole('button', { name: 'plans' }))
        expect(props.onSelect).toHaveBeenCalledWith({ kind: 'files', folder: 'plans' })
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Files' }))
        expect(props.onSelect).toHaveBeenCalledWith({ kind: 'files' })
    })

    it('opens a folder in the same table, its file count by its name', () => {
        const props = view('plans')
        const qa = screen.getByRole('button', { name: /^qa/ })
        expect(qa.textContent).toContain('2 files')
        fireEvent.click(qa)
        expect(props.onSelect).toHaveBeenCalledWith({ kind: 'files', folder: 'plans/qa' })
    })

    it('uploads a dropped file into the folder being browsed', () => {
        const props = view('plans')
        const file = new File(['x'], 'a.txt')
        fireEvent.drop(screen.getByRole('list', { name: 'Files' }), { dataTransfer: { types: ['Files'], files: [file] } })
        expect(props.onUploadFiles).toHaveBeenCalledWith([file], 'plans')
    })

    it('names a new file as a page in the folder you are in', () => {
        expect(newFilePath('plans', 'notes')).toBe('plans/notes.md')
        expect(newFilePath('', 'data.csv')).toBe('data.csv')
        expect(newFilePath('plans', '  ')).toBeNull()
    })
})

describe('the tree beside an open file', () => {
    it('unfolds only the way to the open file', () => {
        render(<FileTree orgId="org" orgAddress="org.test" spaceId="S" entries={entries} selectedAssetId="plans/qa/report.md"
            unreadAssetIds={new Set()} onOpenFile={vi.fn()} creating={null} onCreateFile={vi.fn()} onCancelCreate={vi.fn()}
            revealPath="plans/qa/report.md" />)
        expect(screen.getByRole('button', { name: /report/ })).toBeTruthy()
        // Its neighbours on the way show; folders off the way stay folded.
        expect(screen.getByRole('button', { name: /launch/ })).toBeTruthy()
        expect(screen.queryByRole('button', { name: /ship/ })).toBeNull()
        expect(screen.getByRole('button', { name: /^todos/ })).toBeTruthy()
    })
})
