import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { folderItems, sortFolderItems } from './files-browser'
import { matchingFiles, recencySections } from '@/lib/spaces-files-search'
import { spaceFileKind, spaceFileTitle } from '@/lib/spaces-file-kind'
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

// Search and the filters list the whole space, newest first, by when (2026-12-21, the Files redesign).
describe('finding a file', () => {
    const context = { unread: new Set(['plans/launch.md']), isAgent: (id: string) => id === 'scout', now: Date.parse('2026-12-18T12:00:00Z') }
    const paths = (text: string, filter: Parameters<typeof matchingFiles>[1]['filter'] = 'all') =>
        matchingFiles(entries, { text, filter }, context).map((i) => i.path)

    it('matches every word against the path, newest first, and leaves deleted files out', () => {
        expect(paths('plans')).toEqual(['plans/qa/report.md', 'plans/onboarding.md', 'plans/launch.md', 'plans/qa/older.md'])
        expect(paths('qa rep')).toEqual(['plans/qa/report.md'])
        expect(paths('old')).toEqual(['plans/qa/older.md'])
        expect(matchingFiles(entries, { text: 'report', filter: 'all' }, context)[0]).toMatchObject({ title: 'report', folder: 'plans/qa' })
    })

    it('filters by kind, by what is unread, by the week and by agents', () => {
        expect(paths('', 'lists')).toEqual(['todos/ship.md'])
        expect(paths('', 'boards')).toEqual(['whiteboards/rail.excalidraw'])
        expect(paths('', 'media')).toEqual(['hero.png'])
        expect(paths('', 'unread')).toEqual(['plans/launch.md'])
        expect(paths('', 'recent')).toEqual(['plans/qa/report.md', 'plans/onboarding.md'])
        const withAgents = [
            entry('a.md', '2026-12-01T00:00:00Z', { lastEditedBy: { memberId: 'scout', actingMode: 'direct' } }),
            entry('b.md', '2026-12-01T00:00:00Z', { lastEditedBy: { memberId: 'gagan', actingMode: 'agent' } }),
            entry('c.md', '2026-12-01T00:00:00Z', { lastEditedBy: { memberId: 'gagan', actingMode: 'direct' } }),
        ]
        expect(matchingFiles(withAgents as never, { text: '', filter: 'agents' }, context).map((i) => i.path)).toEqual(['a.md', 'b.md'])
    })

    it('groups by Today, Yesterday, the week and Earlier, leaving out empty groups', () => {
        const now = new Date(2026, 11, 18, 15).getTime()
        const at = (d: number, h = 10) => new Date(2026, 11, d, h).toISOString()
        const items = [at(18), at(17), at(13), at(1)].map((updatedAt, i) => ({ kind: 'page' as const, path: `${i}.md`, title: `${i}`, updatedAt }))
        expect(recencySections(items, now).map((s) => [s.label, s.items.length])).toEqual([['Today', 1], ['Yesterday', 1], ['Previous 7 days', 1], ['Earlier', 1]])
        expect(recencySections(items.slice(3), now).map((s) => s.label)).toEqual(['Earlier'])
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

    it('finds a file with ⌘F, leaving ⌘K to the search over everything, and opens the first match on Enter', () => {
        const props = view()
        const field = screen.getByPlaceholderText('Search files and folders')
        fireEvent.keyDown(window, { key: 'k', metaKey: true, ctrlKey: true })
        expect(field).not.toHaveFocus()
        fireEvent.keyDown(window, { key: 'f', metaKey: true, ctrlKey: true })
        expect(field).toHaveFocus()
        fireEvent.change(field, { target: { value: 'report' } })
        expect(screen.getByText('report')).toBeInTheDocument()
        fireEvent.keyDown(field, { key: 'Enter' })
        expect(props.onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'file', assetId: 'plans/qa/report.md' }))
    })

    it('shows one folder, full width, with a breadcrumb that climbs back up', () => {
        const props = view('plans/qa')
        const crumbs = screen.getByRole('navigation', { name: 'Folder' })
        expect(crumbs.textContent).toBe('Filesplansqa')
        expect(screen.queryByRole('button', { name: 'README' })).toBeNull()
        fireEvent.click(within(crumbs).getByRole('button', { name: 'plans' }))
        expect(props.onSelect).toHaveBeenCalledWith({ kind: 'files', folder: 'plans' })
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Files' }))
        expect(props.onSelect).toHaveBeenCalledWith({ kind: 'files' })
    })

    it('opens a folder in place under its chevron, its file count by its name (2026-12-21)', () => {
        const props = view('plans')
        const qa = screen.getByRole('button', { name: /^qa/ })
        expect(qa.textContent).toContain('2 files')
        expect(qa).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByRole('button', { name: /^report/ })).toBeNull()
        fireEvent.click(qa)
        expect(qa).toHaveAttribute('aria-expanded', 'true')
        expect(screen.getByRole('button', { name: /^report/ })).toBeTruthy()
        expect(props.onSelect).not.toHaveBeenCalled()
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


// Pins and the keys (2026-12-21, the Files redesign): one shared list of pinned files that leads
// the space, a menu item to pin, and the arrows, Enter and V from the footer.
describe('pinned files and the keys', () => {
    const pinnedBy = { by: { memberId: 'gagan', actingMode: 'direct' as const }, at: '2026-12-20T00:00:00Z' }
    const withPins = entries.map((e) => (e.path === 'plans/qa/report.md' ? { ...e, pinned: pinnedBy } : e))
    const view = (overrides: Partial<Parameters<typeof SpaceFilesView>[0]> = {}) => {
        const props = {
            orgId: 'org', orgAddress: 'org.test', spaceId: 'S', entries: withPins, draftFolders: [], unreadAssetIds: new Set<string>(),
            memberNames: new Map([['gagan', 'Gagan']]), selection: { kind: 'files' as const },
            onSelect: vi.fn(), onCreateFile: vi.fn(), onCreateBoard: vi.fn(), onCreateTodoList: vi.fn(), onUploadFiles: vi.fn(),
            onOpenTrash: vi.fn(), onAddFolder: vi.fn(), onRemoveFolder: vi.fn(), ...overrides,
        }
        render(<SpaceFilesView {...props} />)
        return props
    }

    it('filters to the pinned files', () => {
        const context = { unread: new Set<string>(), isAgent: () => false, now: Date.parse('2026-12-18T12:00:00Z') }
        expect(matchingFiles(withPins, { text: '', filter: 'pinned' }, context).map((i) => i.path)).toEqual(['plans/qa/report.md'])
    })

    it('lists the pinned files first at the top of the space, marked with who pinned them', () => {
        localStorage.setItem('spaces:filesLayout:S', 'list')
        view()
        const rows = screen.getAllByRole('button', { name: /report/ })
        expect(rows.length).toBeGreaterThan(0)
        expect(screen.getByRole('img', { name: 'Pinned by Gagan' })).toBeInTheDocument()
    })

    it('pins from a file’s menu', async () => {
        localStorage.setItem('spaces:filesLayout:S', 'list')
        const invoke = vi.fn(async () => ({ assetId: 'README.md', pinned: true }))
        Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
        view()
        const readme = screen.getByRole('button', { name: /^README/ }).closest('li')!
        fireEvent.contextMenu(readme)
        fireEvent.click(await screen.findByRole('menuitem', { name: /Pin to top/ }))
        expect(invoke).toHaveBeenCalledWith('spaces:pinAsset', { orgId: 'org', spaceId: 'S', assetId: 'README.md', pinned: true })
    })

    it('switches the view with V, moves with the arrows, and folds a folder with → and ←', () => {
        localStorage.setItem('spaces:filesLayout:S', 'list')
        view()
        fireEvent.keyDown(document.body, { key: 'ArrowDown' })
        const first = document.activeElement as HTMLElement
        expect(first).toHaveAttribute('data-files-nav')
        fireEvent.keyDown(first, { key: 'ArrowDown' })
        expect(document.activeElement).not.toBe(first)
        const plans = screen.getByRole('button', { name: /^plans/ })
        plans.focus()
        fireEvent.keyDown(plans, { key: 'ArrowRight' })
        expect(plans).toHaveAttribute('aria-expanded', 'true')
        fireEvent.keyDown(plans, { key: 'ArrowLeft' })
        expect(plans).toHaveAttribute('aria-expanded', 'false')
        expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')
        fireEvent.keyDown(document.body, { key: 'v' })
        expect(screen.getByRole('button', { name: 'Gallery' })).toHaveAttribute('aria-pressed', 'true')
    })
})
