import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { SpaceFilesView } from './space-files-view'
import { setFilesFolder } from '@/lib/spaces-files-browse'

// Browse mode (2026-12-17, spaces-ux plans/files-view-two-modes.md): the
// folder full width with a breadcrumb, no tree, and the rows carrying the
// actions the tree used to.

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/components/markdown-editor', () => ({ MarkdownEditor: () => null }))
vi.mock('@/components/rich-markdown-viewer', () => ({ RichMarkdownViewer: () => null }))
vi.mock('./document-viewer', () => ({ SpaceDocumentViewer: () => null }))
vi.mock('@/components/spaces/atoms', async (orig) => ({ ...(await orig<typeof import('@/components/spaces/atoms')>()), MemberAvatar: () => <span /> }))

const by = (memberId: string) => ({ memberId, actingMode: 'direct' as const })
const entries: spaces.SpacesAssetEntry[] = [
    { id: 'r', path: 'README.md', version: 1, updatedAt: '2026-12-01T00:00:00Z', lastEditedBy: by('arjun') },
    { id: 'a', path: 'qa/code-block-copy/report.md', version: 1, updatedAt: '2026-12-15T00:00:00Z', lastEditedBy: by('claude') },
    { id: 'b', path: 'qa/scroll/report.md', version: 1, updatedAt: '2026-12-14T00:00:00Z', lastEditedBy: by('gagan') },
] as spaces.SpacesAssetEntry[]
const names = new Map([['arjun', 'Arjun'], ['claude', 'Claude Code'], ['gagan', 'Gagan']])

function mount(onSelect = vi.fn()) {
    render(<SpaceFilesView orgId="org" orgAddress="spaces.example.com" spaceId="space" entries={entries} draftFolders={[]}
        unreadAssetIds={new Set()} memberNames={names} onSelect={onSelect}
        onCreateFile={vi.fn()} onCreateBoard={vi.fn()} onCreateTodoList={vi.fn()} onUploadFiles={vi.fn()} onOpenTrash={vi.fn()}
        onAddFolder={vi.fn()} onRemoveFolder={vi.fn()} />)
    return onSelect
}

beforeEach(() => { setFilesFolder('space', ''); window.localStorage.clear() })
afterEach(cleanup)

describe('Files, Browse mode', () => {
    it('shows the folder full width with no tree, and a Files breadcrumb', () => {
        mount()
        expect(screen.queryByRole('button', { name: 'Folder actions' })).toBeNull()
        expect(within(screen.getByRole('navigation', { name: 'Folder' })).getByText('Files')).toBeInTheDocument()
        expect(screen.queryByText('All files')).toBeNull()
    })

    it('opens a folder in the table, with the breadcrumb leading back up', () => {
        mount()
        const row = screen.getByRole('button', { name: /^qa/ })
        expect(row).toHaveTextContent('qa2 files')
        fireEvent.click(row)
        const crumbs = screen.getByRole('navigation', { name: 'Folder' })
        expect(crumbs).toHaveTextContent('Files/qa')
        fireEvent.click(screen.getByRole('button', { name: /^code-block-copy/ }))
        expect(crumbs).toHaveTextContent('Files/qa/code-block-copy')
        fireEvent.click(within(crumbs).getByRole('button', { name: 'qa' }))
        expect(crumbs).toHaveTextContent('Files/qa')
        fireEvent.click(within(crumbs).getByRole('button', { name: 'Files' }))
        expect(screen.getByRole('button', { name: /^README/ })).toBeInTheDocument()
    })

    it('opens a file from its row', () => {
        const onSelect = mount()
        fireEvent.click(screen.getByRole('button', { name: /^README/ }))
        expect(onSelect).toHaveBeenCalledWith({ kind: 'file', assetId: 'r' })
    })

    it('gives each row the tree\'s actions: a file\'s, and a folder\'s', async () => {
        mount()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Actions for README' }), { key: 'Enter' })
        for (const item of ['Download', 'Copy link', 'Rename / move', 'Delete…']) expect(await screen.findByRole('menuitem', { name: item })).toBeInTheDocument()
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        fireEvent.contextMenu(screen.getByRole('button', { name: /^qa/ }), { button: 2 })
        expect(await screen.findByRole('menuitem', { name: 'New file' })).toBeInTheDocument()
    })

    it('renames a file from its row in place', async () => {
        mount()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Actions for README' }), { key: 'Enter' })
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename / move' }))
        const box = await screen.findByRole('textbox', { name: 'New path for README' })
        expect(box).toHaveValue('README.md')
        // The menu closing must neither cancel the box nor take its focus (RenameBox, useRenameFocus).
        await new Promise((resolve) => setTimeout(resolve, 100))
        expect(screen.getByRole('textbox', { name: 'New path for README' })).toBe(box)
        expect(box).toHaveFocus()
    })
})
