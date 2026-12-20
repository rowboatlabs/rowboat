import { useSpaceAccess } from '@/lib/spaces-access'
import { Page } from '@/components/kit/page'
import { useMemo, useRef, useState } from 'react'
import { FileText, FolderPlus, ListTodo, MoreHorizontal, PenTool, Plus, Trash2, Upload, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { FileListContextMenu } from '@/components/file-list-context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { DeleteAssetDialog } from '@/components/spaces/files-tab'
import { EmptyFolder, FilesDisplayMenu, FilesGallery, FilesLayoutSwitch, FilesList, FolderCrumbs, folderItems, sortFolderItems, useFolderDrop, type FilesActions, type FilesSort } from '@/components/spaces/files-browser'
import type { RailSelection } from '@/lib/spaces-selection'
import { todoListPathForName } from '@/lib/todo-list'
import { useFilesLayout } from '@/lib/spaces-files-browse'
import { moveSpaceFile } from '@/lib/space-file-actions'

/** "notes" → "notes.md": a new file with no extension is a page. Folders are path prefixes. */
export function newFilePath(folder: string, name: string): string | null {
    const cleaned = name.trim().replace(/^\/+|\/+$/g, '')
    if (!cleaned) return null
    const base = cleaned.split('/').pop()!
    const withExt = base.includes('.') ? cleaned : `${cleaned}.md`
    return folder ? `${folder}/${withExt}` : withExt
}

/**
 * The Files tab's browse mode (2026-12-17, Arjun's spec in spaces-ux): one
 * folder at a time, full width, as a List or a Gallery, with a breadcrumb to
 * climb back up. The folder is part of the address (…/files/<folder>), so a
 * reload stays in it and Back goes up the way you came down. The tree shows
 * only beside an open file. New files, folders, boards and uploads land in
 * the folder you are in.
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
    /** Upload into `folder` (the one being browsed; the dialog can still change it). */
    onUploadFiles: (files: File[], folder: string) => void
    onOpenTrash: () => void
    onAddFolder: (path: string) => void
    onRemoveFolder: (path: string) => void
}) {
    const { writable } = useSpaceAccess()
    /** The one create row above the table: what it makes, and in which folder. */
    const [creating, setCreating] = useState<{ kind: 'file' | 'folder' | 'board' | 'todo'; folder: string } | null>(null)
    const [renaming, setRenaming] = useState<{ entry: spaces.SpacesAssetEntry; value: string } | null>(null)
    const [deleting, setDeleting] = useState<spaces.SpacesAssetEntry | null>(null)
    const uploadInputRef = useRef<HTMLInputElement | null>(null)
    const [layout, setLayout] = useFilesLayout(spaceId)
    // Newest first: "what changed?" is what a shared space's files are asked most.
    const [sort, setSort] = useState<FilesSort>({ key: 'modified', dir: 'desc' })
    const asked = selection.kind === 'files' ? selection.folder ?? '' : ''
    // A folder that emptied out (its last file moved away), or an address to one
    // that never was, falls back to the nearest folder still there.
    const folder = useMemo(() => {
        let f = asked
        const exists = (p: string) => !p || entries.some((e) => !e.state && e.path.startsWith(`${p}/`)) || draftFolders.some((d) => d === p || d.startsWith(`${p}/`))
        while (f && !exists(f)) f = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
        return f
    }, [asked, entries, draftFolders])
    const liveFiles = entries.filter((e) => !e.state).length
    const items = useMemo(() => sortFolderItems(folderItems(entries, draftFolders, folder), sort), [entries, draftFolders, folder, sort])

    const openFolder = (next: string) => onSelect(next ? { kind: 'files', folder: next } : { kind: 'files' })
    const openEntry = (assetId: string) => {
        const entry = entries.find((e) => e.id === assetId)
        onSelect(entry && spaces.isWhiteboardPath(entry.path) ? { kind: 'whiteboard', assetId } : { kind: 'file', assetId })
    }
    const actions: FilesActions = {
        orgId, orgAddress, spaceId, writable,
        onOpenFile: openEntry,
        onOpenFolder: openFolder,
        onRename: (entry) => setRenaming({ entry, value: entry.path }),
        onDelete: setDeleting,
        onMoveInto: (entry, into) => {
            const name = entry.path.split('/').pop()!
            void moveSpaceFile({ orgId, spaceId }, entry, into ? `${into}/${name}` : name)
        },
        onNewFileIn: (into) => setCreating({ kind: 'file', folder: into }),
        onRemoveFolder,
    }
    const drop = useFolderDrop(entries, actions)

    const commitCreate = (value: string) => {
        const what = creating
        setCreating(null)
        if (!what) return
        const name = value.trim()
        if (!name) return
        if (what.kind === 'file') {
            const path = newFilePath(what.folder, name)
            if (path) onCreateFile(path)
        } else if (what.kind === 'folder') {
            const cleaned = name.replace(/^\/+|\/+$/g, '')
            if (cleaned) onAddFolder(what.folder ? `${what.folder}/${cleaned}` : cleaned)
        } else if (what.kind === 'board') {
            // Boards and todo lists keep their own homes (whiteboards/, todos/), as before.
            const path = spaces.whiteboardPathForName(name)
            if (path) onCreateBoard(path)
        } else {
            const path = todoListPathForName(name)
            if (path) onCreateTodoList(path)
        }
    }
    const startCreate = (kind: 'file' | 'folder' | 'board' | 'todo') => setCreating({ kind, folder })
    const CreateIcon = creating?.kind === 'folder' ? FolderPlus : creating?.kind === 'board' ? PenTool : creating?.kind === 'todo' ? ListTodo : FileText
    const createPlaceholder = creating?.kind === 'folder' ? 'Folder name…'
        : creating?.kind === 'board' ? 'Board name…'
        : creating?.kind === 'todo' ? 'Todo list name…'
        : 'File name… (a page unless you give it an extension)'
    const where = creating && (creating.kind === 'file' || creating.kind === 'folder') && creating.folder ? `in ${creating.folder}` : null

    return <>
        <input ref={uploadInputRef} type="file" multiple className="hidden" onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            if (files.length > 0) onUploadFiles(files, folder)
            e.target.value = ''
        }} />
        {deleting && <DeleteAssetDialog orgId={orgId} spaceId={spaceId} entry={deleting} onClose={() => setDeleting(null)} />}
        {renaming && (
            <Dialog open onOpenChange={(open) => !open && setRenaming(null)}>
                <DialogContent size="sm">
                    <DialogHeader>
                        <DialogTitle className="text-base">Rename or move</DialogTitle>
                    </DialogHeader>
                    <form className="space-y-3" onSubmit={(e) => {
                        e.preventDefault()
                        const { entry, value } = renaming
                        setRenaming(null)
                        void moveSpaceFile({ orgId, spaceId }, entry, value.trim())
                    }}>
                        <p className="text-sm text-muted-foreground">The full path: change the folder part to move it. Links to it keep working.</p>
                        <Input autoFocus value={renaming.value} placeholder="folder/name.md" className="font-mono"
                            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })} />
                        <div className="flex justify-end gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(null)}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={!renaming.value.trim() || renaming.value.trim() === renaming.entry.path}>Save</Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        )}
        <div
            className="spaces-files-view flex min-h-0 min-w-0 flex-1 flex-col bg-background"
            onDragOver={(e) => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault() }}
            onDrop={(e) => {
                if (!writable || !Array.from(e.dataTransfer.types).includes('Files')) return
                e.preventDefault()
                const files = Array.from(e.dataTransfer.files)
                if (files.length > 0) onUploadFiles(files, folder)
            }}
        >
            {/* The page's header stays as it was; under it the files redesign (2026-12-20, Gagan in
                rowboat, "Linear inspired"): the crumb with the view's controls in one row, then a
                list grouped into folders and files, in place of the tree beside a card table. */}
            <Page label="Files" title="Files" count={liveFiles}
                description="Docs, boards and uploads everyone in this space can open. Drop files anywhere here to upload."
                toolbar={<>
                    {/* At the root the title already says Files: the crumb shows only inside a folder (2026-12-20). */}
                    {folder && <FolderCrumbs folder={folder} onOpenFolder={openFolder} dropProps={drop.props} dropOver={drop.over} />}
                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        <FilesLayoutSwitch value={layout} onChange={setLayout} />
                        {/* Kept in gallery too, so the row doesn't shift when the layout switches. */}
                        <FilesDisplayMenu sort={sort} onSort={setSort} />
                    </div>
                </>}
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
                            <DropdownMenuItem onClick={() => startCreate('file')}>
                                <FileText className="size-3.5 mr-2" /> New file
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('folder')}>
                                <FolderPlus className="size-3.5 mr-2" /> New folder
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('board')}>
                                <PenTool className="size-3.5 mr-2" /> New board
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('todo')}>
                                <ListTodo className="size-3.5 mr-2" /> New todo list
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </>}>
                <FileListContextMenu actions={writable ? [
                    { label: 'New file', onSelect: () => startCreate('file') },
                    { label: 'New folder', onSelect: () => startCreate('folder') },
                    { label: 'New board', onSelect: () => startCreate('board') },
                    { label: 'New todo list', onSelect: () => startCreate('todo') },
                    { label: 'Upload files…', onSelect: () => uploadInputRef.current?.click() },
                ] : []}>
                    <div className="flex min-w-0 flex-1 flex-col">
                        {creating && (
                            <div className="flex shrink-0 items-center gap-2.5 border-b border-border py-1.5">
                                <CreateIcon className="size-4 shrink-0 text-muted-foreground" />
                                <Input
                                    autoFocus
                                    variant="inline"
                                    key={`${creating.kind}:${creating.folder}`}
                                    placeholder={createPlaceholder}
                                    className="min-w-0 flex-1"
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') commitCreate(e.currentTarget.value)
                                        else if (e.key === 'Escape') setCreating(null)
                                    }}
                                    onBlur={(e) => (e.currentTarget.value.trim() ? commitCreate(e.currentTarget.value) : setCreating(null))}
                                />
                                {where && <span className="shrink-0 text-xs text-muted-foreground">{where}</span>}
                                <IconButton label="Cancel" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={() => setCreating(null)}>
                                    <X />
                                </IconButton>
                            </div>
                        )}
                        {items.length === 0 ? <EmptyFolder folder={folder} />
                            : layout === 'gallery' ? (
                                <FilesGallery items={items} entries={entries} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} actions={actions} />
                            ) : (
                                <FilesList items={items} entries={entries} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} actions={actions} />
                            )}
                    </div>
                </FileListContextMenu>
            </Page>
        </div>
    </>
}
