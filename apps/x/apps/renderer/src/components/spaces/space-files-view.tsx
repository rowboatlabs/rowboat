import { useSpaceAccess } from '@/lib/spaces-access'
import { Page } from '@/components/kit/page'
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { FileText, FolderPlus, ListTodo, MoreHorizontal, PenTool, Plus, Trash2, Upload } from 'lucide-react'
import { spaces } from '@x/shared'
import { FileListContextMenu } from '@/components/file-list-context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { DeleteAssetDialog } from '@/components/spaces/files-tab'
import { dropAssetInto, moveSpaceAsset } from '@/lib/spaces-file-moves'
import { X } from 'lucide-react'
import type { RailSelection } from '@/lib/spaces-selection'
import { todoListPathForName } from '@/lib/todo-list'
import { EmptyFolder, FilesGallery, FilesLayoutSwitch, FilesList, FolderCrumbs, folderItems, sortFolderItems, type FileRowActions, type FilesSort } from '@/components/spaces/files-browser'
import { useFilesFolder, useFilesLayout } from '@/lib/spaces-files-browse'

/**
 * Full-space file browser: Browse mode (2026-12-17, spaces-ux
 * plans/files-view-two-modes.md, Arjun's brief). The tree beside the List and
 * Gallery made the page cramped and said where you were twice, so the folder
 * shows full width with a breadcrumb above it, a folder row opens the folder
 * here, and the rows carry the actions the tree had: the ⋯ and right-click
 * menus, and dragging a file onto a folder row or a breadcrumb folder. The
 * tree now appears only beside an open file (File mode, spaces-view.tsx).
 */
export function SpaceFilesView({ orgId, orgAddress, spaceId, entries, draftFolders, unreadAssetIds, memberNames, onSelect,
    onCreateFile, onCreateBoard, onCreateTodoList, onUploadFiles, onOpenTrash, onAddFolder, onRemoveFolder,
}: {
    orgId: string
    orgAddress: string
    spaceId: string
    entries: spaces.SpacesAssetEntry[]
    draftFolders: readonly string[]
    unreadAssetIds: ReadonlySet<string>
    memberNames: Map<string, string>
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
    const entryById = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries])
    const [renaming, setRenaming] = useState<{ assetId: string; value: string } | null>(null)
    const [deleting, setDeleting] = useState<spaces.SpacesAssetEntry | null>(null)
    const [newFolderName, setNewFolderName] = useState('')
    const [newFilePath, setNewFilePath] = useState('')
    const here = liveFolder ? `${liveFolder}/` : ''
    const startNewFile = (folder: string) => {
        setNaming(null)
        setCreatingFolder(false)
        setCreatingFile({ prefix: folder ? `${folder}/` : '' })
        setNewFilePath(folder ? `${folder}/` : '')
    }
    const startNewFolder = () => {
        setNaming(null)
        setCreatingFile(null)
        setCreatingFolder(true)
        setNewFolderName(here)
    }
    const actions: FileRowActions = {
        orgId, orgAddress, spaceId, writable,
        renaming,
        onRenameChange: (value) => setRenaming((r) => (value === null || !r ? null : { ...r, value })),
        onRename: (entry) => setRenaming({ assetId: entry.id, value: entry.path }),
        onCommitRename: (entry, toPath) => { setRenaming(null); void moveSpaceAsset(orgId, spaceId, entry, toPath) },
        onDelete: setDeleting,
        onNewFileIn: startNewFile,
        canRemoveFolder: (path) => draftFolders.includes(path) && !entries.some((e) => !e.state && e.path.startsWith(`${path}/`)),
        onRemoveFolder,
        onDropFile: (e: DragEvent, folder: string) => dropAssetInto(e, folder, orgId, spaceId, entryById),
    }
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
            <Page label="Files" title="Files" count={liveFiles}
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
                        {/* New opens a name box: the closing menu must not take its focus back (2026-12-17). */}
                        <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
                            <DropdownMenuItem onClick={() => uploadInputRef.current?.click()}>
                                <Upload className="size-3.5 mr-2" /> Upload files…
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startNewFile(liveFolder)}>
                                <FileText className="size-3.5 mr-2" /> New file
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={startNewFolder}>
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
                        { label: 'New file', onSelect: () => startNewFile(liveFolder) },
                        { label: 'New folder', onSelect: startNewFolder },
                        { label: 'New board', onSelect: () => { setCreatingFile(null); setCreatingFolder(false); setNaming('board') } },
                        { label: 'New todo list', onSelect: () => { setCreatingFile(null); setCreatingFolder(false); setNaming('todo') } },
                        { label: 'Upload files…', onSelect: () => uploadInputRef.current?.click() },
                    ] : []}>
                    <div className="flex min-w-0 flex-1 flex-col gap-4">
                        {deleting && <DeleteAssetDialog orgId={orgId} spaceId={spaceId} entry={deleting} onClose={() => setDeleting(null)} />}
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <FolderCrumbs folder={liveFolder} onOpenFolder={setFolder} {...(writable ? { onDropFile: actions.onDropFile } : {})} />
                            <FilesLayoutSwitch value={layout} onChange={setLayout} />
                        </div>
                        {/* New's inputs sit above the folder they add to (they lived under the tree before Browse mode). */}
                        {creatingFile && (
                            <NewRow label="New file path" placeholder="path/to/file.md" value={newFilePath} onChange={setNewFilePath}
                                onCancel={() => setCreatingFile(null)}
                                onSubmit={(path) => { setCreatingFile(null); onCreateFile(path) }} />
                        )}
                        {creatingFolder && (
                            <NewRow label="New folder" placeholder="folder or folder/subfolder" value={newFolderName} onChange={setNewFolderName}
                                onCancel={() => setCreatingFolder(false)}
                                onSubmit={(path) => {
                                    const cleaned = path.replace(/^\/+|\/+$/g, '')
                                    setCreatingFolder(false)
                                    if (cleaned) { onAddFolder(cleaned); setFolder(cleaned) }
                                }} />
                        )}
                        {naming && (
                            <div className="flex items-center gap-1.5">
                                {naming === 'board'
                                    ? <PenTool className="size-4 shrink-0 text-muted-foreground" />
                                    : <ListTodo className="size-4 shrink-0 text-muted-foreground" />}
                                <Input
                                    autoFocus
                                    key={naming}
                                    aria-label={naming === 'board' ? 'Board name' : 'Todo list name'}
                                    placeholder={naming === 'board' ? 'Board name…' : 'Todo list name…'}
                                    size="md"
                                    className="min-w-0 max-w-md flex-1"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') createNamed(e.currentTarget.value)
                                        else if (e.key === 'Escape') setNaming(null)
                                    }}
                                    onBlur={(e) => (e.currentTarget.value.trim() ? createNamed(e.currentTarget.value) : setNaming(null))}
                                />
                            </div>
                        )}
                        {items.length === 0 ? <EmptyFolder folder={liveFolder} />
                            : layout === 'gallery' ? (
                                <FilesGallery orgId={orgId} spaceId={spaceId} items={items} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} actions={actions} onOpenFile={openEntry} onOpenFolder={setFolder} />
                            ) : (
                                <FilesList items={items} sort={sort} onSort={setSort} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} actions={actions} onOpenFile={openEntry} onOpenFolder={setFolder} />
                            )}
                    </div>
                    </FileListContextMenu>
            </Page>
            </div>
    </>
}

/** One of New's name inputs: Enter adds it, Esc or × drops it. */
function NewRow({ label, placeholder, value, onChange, onSubmit, onCancel }: {
    label: string
    placeholder: string
    value: string
    onChange: (value: string) => void
    onSubmit: (value: string) => void
    onCancel: () => void
}) {
    // Focus lands a frame after the menu that opened it has closed, with the caret
    // after the prefilled folder, so typing names the file inside it (2026-12-17).
    const ref = useRef<HTMLInputElement>(null)
    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            const el = ref.current
            if (!el) return
            el.focus()
            el.setSelectionRange(el.value.length, el.value.length)
        })
        return () => cancelAnimationFrame(frame)
    }, [])
    return (
        <div className="flex max-w-md items-center gap-1">
            <Input ref={ref} size="md" aria-label={label} value={value} placeholder={placeholder} className="min-w-0 flex-1"
                onChange={(e) => onChange(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' && value.trim()) onSubmit(value.trim())
                    if (e.key === 'Escape') onCancel()
                }} />
            <IconButton label="Cancel" onClick={onCancel}><X className="size-3.5" /></IconButton>
        </div>
    )
}
