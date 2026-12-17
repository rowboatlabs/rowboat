import { useSpaceAccess } from '@/lib/spaces-access'
import { Page } from '@/components/kit/page'
import { useMemo, useRef, useState } from 'react'
import { FileText, FolderPlus, ListTodo, MoreHorizontal, PenTool, Plus, Trash2, Upload } from 'lucide-react'
import { spaces } from '@x/shared'
import { FileListContextMenu } from '@/components/file-list-context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { FileTree } from '@/components/spaces/files-tab'
import type { RailSelection } from '@/lib/spaces-selection'
import { todoListPathForName } from '@/lib/todo-list'
import { EmptyFolder, FilesGallery, FilesLayoutSwitch, FilesList, FolderCrumbs, folderItems, sortFolderItems, type FilesSort } from '@/components/spaces/files-browser'
import { useFilesFolder, useFilesLayout } from '@/lib/spaces-files-browse'

/**
 * Full-space file browser. The tree on the left keeps its creation, move,
 * rename and trash actions and picks the folder; the folder shows as a List or
 * a Gallery beside it (2026-12-17, spaces-ux "improve files view").
 */
export function SpaceFilesView({ orgId, orgAddress, spaceId, entries, draftFolders, unreadAssetIds, memberNames, selection, onSelect,
    onCreateFile, onCreateBoard, onCreateTodoList, onUploadFiles, onOpenTrash, onAddFolder, onRemoveFolder,
}: {
    orgId: string
    orgAddress: string
    spaceId: string
    entries: spaces.SpacesAssetEntry[]
    draftFolders: readonly string[]
    unreadAssetIds: ReadonlySet<string>
    memberNames: Map<string, string>
    selection: RailSelection
    onSelect: (selection: RailSelection) => void
    onCreateFile: (path: string) => void
    onCreateBoard: (path: string) => void
    onCreateTodoList: (path: string) => void
    onUploadFiles: (files: File[]) => void
    onOpenTrash: () => void
    onAddFolder: (path: string) => void
    onRemoveFolder: (path: string) => void
}) {
    const { writable } = useSpaceAccess()
    const [creatingFile, setCreatingFile] = useState<{ prefix: string } | null>(null)
    const [creatingFolder, setCreatingFolder] = useState(false)
    /** The name row for a new board or todo list. */
    const [naming, setNaming] = useState<'board' | 'todo' | null>(null)
    const uploadInputRef = useRef<HTMLInputElement | null>(null)
    const selectedAssetId = selection.kind === 'file' || selection.kind === 'whiteboard' ? selection.assetId : null
    const openEntry = (assetId: string) => {
        const entry = entries.find((e) => e.id === assetId)
        onSelect(entry && spaces.isWhiteboardPath(entry.path) ? { kind: 'whiteboard', assetId } : { kind: 'file', assetId })
    }
    const createNamed = (name: string) => {
        const kind = naming
        setNaming(null)
        if (kind === 'board') {
            const path = spaces.whiteboardPathForName(name)
            if (path) onCreateBoard(path)
        } else if (kind === 'todo') {
            const path = todoListPathForName(name)
            if (path) onCreateTodoList(path)
        }
    }
    const [folder, setFolder] = useFilesFolder(spaceId)
    const [layout, setLayout] = useFilesLayout(spaceId)
    // Newest first: "what changed?" is what a shared space's files are asked most.
    const [sort, setSort] = useState<FilesSort>({ key: 'modified', dir: 'desc' })
    // A folder that emptied out (its last file moved away) falls back to the nearest one still there.
    const liveFolder = useMemo(() => {
        let f = folder
        const exists = (p: string) => !p || entries.some((e) => !e.state && e.path.startsWith(`${p}/`)) || draftFolders.some((d) => d === p || d.startsWith(`${p}/`))
        while (f && !exists(f)) f = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
        return f
    }, [folder, entries, draftFolders])
    const items = useMemo(() => sortFolderItems(folderItems(entries, draftFolders, liveFolder), sort), [entries, draftFolders, liveFolder, sort])
    const liveFiles = entries.filter((e) => !e.state).length
    return <>
        <input ref={uploadInputRef} type="file" multiple className="hidden" onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            if (files.length > 0) onUploadFiles(files)
            e.target.value = ''
        }} />
            <div
                className="spaces-files-view flex min-h-0 min-w-0 flex-1 flex-col"
                onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault() }}
                onDrop={(e) => {
                    if (!writable || !Array.from(e.dataTransfer.types).includes('Files')) return
                    e.preventDefault()
                    const files = Array.from(e.dataTransfer.files)
                    if (files.length > 0) onUploadFiles(files)
                }}
            >
            <Page label="All files" title="Files" count={liveFiles}
                description="Docs, boards and uploads everyone in this space can open. Drop files anywhere here to upload."
                actions={<>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={!writable}>
                            <IconButton size="lg" label="Files options">
                                <MoreHorizontal />
                            </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={onOpenTrash}>
                                <Trash2 className="size-3.5 mr-2" /> Trash
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={!writable}>
                            <Button size="sm" aria-label="Add to files" tooltip="New file, folder, board, todo list, or upload">
                                <Plus className="size-4" /> New
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => uploadInputRef.current?.click()}>
                                <Upload className="size-3.5 mr-2" /> Upload files…
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => { setNaming(null); setCreatingFile({ prefix: liveFolder ? `${liveFolder}/` : '' }) }}>
                                <FileText className="size-3.5 mr-2" /> New file
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => { setNaming(null); setCreatingFolder(true) }}>
                                <FolderPlus className="size-3.5 mr-2" /> New folder
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => { setCreatingFile(null); setCreatingFolder(false); setNaming('board') }}>
                                <PenTool className="size-3.5 mr-2" /> New board
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => { setCreatingFile(null); setCreatingFolder(false); setNaming('todo') }}>
                                <ListTodo className="size-3.5 mr-2" /> New todo list
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </>}>
                    <FileListContextMenu actions={writable ? [
                        { label: 'New file', onSelect: () => { setNaming(null); setCreatingFile({ prefix: liveFolder ? `${liveFolder}/` : '' }) } },
                        { label: 'New folder', onSelect: () => { setNaming(null); setCreatingFolder(true) } },
                        { label: 'New board', onSelect: () => { setCreatingFile(null); setCreatingFolder(false); setNaming('board') } },
                        { label: 'New todo list', onSelect: () => { setCreatingFile(null); setCreatingFolder(false); setNaming('todo') } },
                        { label: 'Upload files…', onSelect: () => uploadInputRef.current?.click() },
                    ] : []}>
                    <div className="flex min-h-0 flex-1 gap-6">
                    <div className="-mx-1 w-60 shrink-0 max-md:hidden">
                        <FileTree
                            orgId={orgId}
                            orgAddress={orgAddress}
                            spaceId={spaceId}
                            entries={entries}
                            draftFolders={draftFolders}
                            selectedAssetId={selectedAssetId}
                            unreadAssetIds={unreadAssetIds}
                            onOpenFile={openEntry}
                            creating={creatingFile}
                            onCreateFile={(path) => {
                                setCreatingFile(null)
                                onCreateFile(path)
                            }}
                            onCancelCreate={() => setCreatingFile(null)}
                            onStartCreate={writable ? (prefix) => setCreatingFile({ prefix }) : undefined}
                            creatingFolder={creatingFolder}
                            onCreateFolder={(path) => {
                                setCreatingFolder(false)
                                onAddFolder(path)
                            }}
                            onCancelCreateFolder={() => setCreatingFolder(false)}
                            onRemoveFolder={writable ? onRemoveFolder : undefined}
                            selectedFolder={liveFolder}
                            onSelectFolder={setFolder}
                        />
                        {naming && (
                            <div className="flex items-center gap-1.5 px-1 pt-1">
                                {naming === 'board'
                                    ? <PenTool className="size-4 shrink-0 text-muted-foreground" />
                                    : <ListTodo className="size-4 shrink-0 text-muted-foreground" />}
                                <Input
                                    autoFocus
                                    key={naming}
                                    placeholder={naming === 'board' ? 'Board name…' : 'Todo list name…'}
                                    size="lg"
                                    className="min-w-0 flex-1"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') createNamed(e.currentTarget.value)
                                        else if (e.key === 'Escape') setNaming(null)
                                    }}
                                    onBlur={(e) => (e.currentTarget.value.trim() ? createNamed(e.currentTarget.value) : setNaming(null))}
                                />
                            </div>
                        )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <FolderCrumbs folder={liveFolder} onOpenFolder={setFolder} />
                            <FilesLayoutSwitch value={layout} onChange={setLayout} />
                        </div>
                        {items.length === 0 ? <EmptyFolder folder={liveFolder} />
                            : layout === 'gallery' ? (
                                <FilesGallery orgId={orgId} spaceId={spaceId} items={items} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} onOpenFile={openEntry} onOpenFolder={setFolder} />
                            ) : (
                                <FilesList items={items} sort={sort} onSort={setSort} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} onOpenFile={openEntry} onOpenFolder={setFolder} />
                            )}
                    </div>
                    </div>
                    </FileListContextMenu>
            </Page>
            </div>
    </>
}
