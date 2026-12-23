import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SpaceFilesView } from './space-files-view'

vi.mock('@/components/markdown-editor', () => ({ MarkdownEditor: () => null }))
vi.mock('@/components/rich-markdown-viewer', () => ({ RichMarkdownViewer: () => null }))
vi.mock('./document-viewer', () => ({ SpaceDocumentViewer: () => null }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

// Deleting a folder with files in it (2026-12-23, Gagan in rowboat): every file under it goes to Trash.

const invoke = vi.fn()
beforeEach(() => {
    vi.clearAllMocks()
    window.ipc = { ...window.ipc, invoke } as typeof window.ipc
    localStorage.setItem('spaces:filesLayout:S', 'list')
})
afterEach(cleanup)

const entry = (path: string, version = 1, extra: object = {}) => ({ id: `id:${path}`, path, version, updatedAt: '2026-12-01T00:00:00Z', ...extra })
const entries = [
    entry('README.md'),
    entry('qa/run.md', 3),
    entry('qa/shots/one.png', 1, { blob: { hash: 'h', size: 1, mime: 'image/png' } }),
    entry('qa/old.md', 1, { state: 'deleted' as const }),
    entry('notes/qa.md'),
]

function view(overrides: Partial<Parameters<typeof SpaceFilesView>[0]> = {}) {
    const props = {
        orgId: 'org', orgAddress: 'org.test', spaceId: 'S', entries, draftFolders: [], unreadAssetIds: new Set<string>(),
        memberNames: new Map(), selection: { kind: 'files' as const },
        onSelect: vi.fn(), onCreateFile: vi.fn(), onCreateBoard: vi.fn(), onCreateTodoList: vi.fn(), onUploadFiles: vi.fn(),
        onOpenTrash: vi.fn(), onAddFolder: vi.fn(), onRemoveFolder: vi.fn(), ...overrides,
    }
    render(<SpaceFilesView {...props} />)
    return props
}

const openFolderMenu = (name: string) =>
    fireEvent.contextMenu(screen.getByRole('button', { name: new RegExp(`^${name}`) }), { button: 2 })

describe('deleting a folder', () => {
    it('moves every live file under it to Trash, at its version, and leaves the rest', async () => {
        invoke.mockResolvedValue({ outcome: 'applied' })
        const props = view()
        openFolderMenu('qa')
        fireEvent.click(await screen.findByRole('menuitem', { name: /Delete folder/ }))
        const dialog = await screen.findByRole('dialog')
        expect(dialog.textContent).toContain('“qa” and its 2 files')
        fireEvent.click(within(dialog).getByRole('button', { name: /Move to Trash/ }))
        await waitFor(() => expect(props.onRemoveFolder).toHaveBeenCalledWith('qa'))
        const deletes = invoke.mock.calls.filter(([channel]) => channel === 'spaces:deleteAsset').map(([, args]) => [args.assetId, args.baseVersion])
        expect(deletes).toEqual([['id:qa/run.md', 3], ['id:qa/shots/one.png', 1]])
    })

    it('keeps the folder when a file changed meanwhile', async () => {
        invoke.mockImplementation(async (_channel: string, args: { assetId: string }) =>
            args.assetId === 'id:qa/run.md' ? { outcome: 'conflict' } : { outcome: 'applied' })
        const props = view()
        openFolderMenu('qa')
        fireEvent.click(await screen.findByRole('menuitem', { name: /Delete folder/ }))
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Move to Trash/ }))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(props.onRemoveFolder).not.toHaveBeenCalled()
    })

    it('still offers Remove folder, and nothing else, for an empty one', async () => {
        const props = view({ draftFolders: ['drafts'] })
        openFolderMenu('drafts')
        expect(screen.queryByRole('menuitem', { name: /Delete folder/ })).toBeNull()
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove folder' }))
        expect(props.onRemoveFolder).toHaveBeenCalledWith('drafts')
        expect(invoke).not.toHaveBeenCalledWith('spaces:deleteAsset', expect.anything())
    })
})
