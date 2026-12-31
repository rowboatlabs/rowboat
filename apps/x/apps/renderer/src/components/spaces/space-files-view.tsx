import { useSpaceAccess } from '@/lib/spaces-access'
import { Page } from '@/components/kit/page'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Clock, FileText, FolderPlus, LayoutGrid, List as ListIcon, ListTodo, MoreHorizontal, PenTool, Pin, Plus, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { FileListContextMenu } from '@/components/file-list-context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Badge } from '@/components/kit/badge'
import { SearchField } from '@/components/kit/search-field'
import { KeyHints, Keys } from '@/components/keys'
import { toast } from '@/components/kit/toast'
import { invokeSpace } from '@/lib/spaces-invoke'
import { useShortcut } from '@/hooks/use-shortcut'
import { SHORTCUTS } from '@/lib/shortcuts'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { DeleteAssetDialog, DeleteFolderDialog } from '@/components/spaces/files-tab'
import { EmptyFolder, FilesGallery, FilesGroupSwitch, FilesList, FolderCrumbs, folderItems, useFolderDrop, type FilesActions, type FilesGroup, type FilesSort } from '@/components/spaces/files-browser'
import { getKindFilters, getSmartFilters, matchingFiles, recencySections, type FilesFilter } from '@/lib/spaces-files-search'
import { Segmented } from '@/components/kit/segmented'
import { useSpaceProfiles } from '@/components/spaces/member-text'
import type { RailSelection } from '@/lib/spaces-selection'
import { todoListPathForName } from '@/lib/todo-list'
import { useFilesLayout } from '@/lib/spaces-files-browse'
import { moveSpaceFile } from '@/lib/space-file-actions'
import { useI18n } from '@/i18n'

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
    const { t } = useI18n()
    const { writable } = useSpaceAccess()
    /** The one create row above the table: what it makes, and in which folder. */
    const [creating, setCreating] = useState<{ kind: 'file' | 'folder' | 'board' | 'todo'; folder: string } | null>(null)
    const [renaming, setRenaming] = useState<{ entry: spaces.SpacesAssetEntry; value: string } | null>(null)
    const [deleting, setDeleting] = useState<spaces.SpacesAssetEntry | null>(null)
    const [deletingFolder, setDeletingFolder] = useState<string | null>(null)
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
    const items = useMemo(() => folderItems(entries, draftFolders, folder), [entries, draftFolders, folder])
    // The folders open in the list's tree, for as long as the page is (2026-12-21, the Files redesign).
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
    const toggleFolder = (path: string) => setExpanded((open) => {
        const next = new Set(open)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
    })
    const [group, setGroup] = useState<FilesGroup>('folder')

    // A query or a filter lists the whole space, newest first, in groups by when (2026-12-21, the
    // Files redesign). Clearing both goes back to the folder you were browsing.
    const [query, setQuery] = useState('')
    const [filter, setFilter] = useState<FilesFilter>('all')
    const searchRef = useRef<HTMLInputElement | null>(null)
    const { byId: profiles } = useSpaceProfiles()
    const searching = query.trim() !== '' || filter !== 'all'
    /** Flat by when: a search, a filter, or the list grouped by Recent. */
    const flat = searching || (layout === 'list' && group === 'recent')
    // "Today" and "the last week" are counted from when the page opened: a page left open overnight
    // keeps its groups until it is opened again, rather than re-sorting under the reader.
    const [now] = useState(() => Date.now())
    const unreadCount = useMemo(() => entries.filter((e) => !e.state && unreadAssetIds.has(e.id)).length, [entries, unreadAssetIds])
    const matches = useMemo(() => flat
        ? matchingFiles(entries.filter((e) => !folder || e.path.startsWith(`${folder}/`)), { text: query, filter }, { unread: unreadAssetIds, isAgent: (id) => profiles.get(id)?.kind === 'agent', now })
        : [], [flat, entries, folder, query, filter, unreadAssetIds, profiles, now])
    const sections = useMemo(() => (flat ? recencySections(matches, now) : undefined), [flat, matches, now])
    // ⌘F finds a file in this space; ⌘K stays the search over everything (2026-12-21).
    useShortcut('findInPage', () => {
        searchRef.current?.focus()
        searchRef.current?.select()
    })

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
        onDeleteFolder: setDeletingFolder,
        onPin: (entry, pinned) => {
            invokeSpace('spaces:pinAsset', { orgId, spaceId, assetId: entry.id, pinned }).catch((err) => {
                toast.error(err instanceof Error ? err.message : pinned ? t('files.couldNotPin') : t('files.couldNotUnpin'))
            })
        },
    }
    const drop = useFolderDrop(entries, actions)

    // The keys (2026-12-21, the Files redesign's footer): the arrows move between files, through the
    // list's rows or the gallery's grid, opening and closing a folder in the list; Enter opens what
    // has focus (it is a button); V switches between the list and the gallery.
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const pageRef = useRef<HTMLElement | null>(null)
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return
            const target = e.target as HTMLElement | null
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
            if (target?.closest('[role="dialog"], [role="menu"]')) return
            const body = bodyRef.current
            const page = pageRef.current
            // Focus anywhere on the page counts, the header's toggle too; elsewhere (the sidebar, a chat) it does not.
            if (!body || !page || (target && target !== document.body && !page.contains(target))) return
            if (e.key === 'v' || e.key === 'V') {
                e.preventDefault()
                setLayout(layout === 'list' ? 'gallery' : 'list')
                return
            }
            if (!e.key.startsWith('Arrow')) return
            const items = Array.from(body.querySelectorAll<HTMLElement>('[data-files-nav]'))
            if (items.length === 0) return
            const at = items.indexOf(document.activeElement as HTMLElement)
            const go = (el: HTMLElement | undefined) => {
                e.preventDefault()
                if (!el) return
                el.focus()
                el.scrollIntoView({ block: 'nearest' })
            }
            if (at < 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') go(items[0])
                return
            }
            const here = items[at]!
            if (layout === 'list') {
                const folderPath = here.dataset.filesNav
                if (e.key === 'ArrowDown') go(items[at + 1])
                else if (e.key === 'ArrowUp') go(items[at - 1])
                else if (folderPath && (e.key === 'ArrowRight') !== expanded.has(folderPath)) {
                    e.preventDefault()
                    toggleFolder(folderPath)
                }
                return
            }
            if (e.key === 'ArrowRight') return go(items[at + 1])
            if (e.key === 'ArrowLeft') return go(items[at - 1])
            // Up and down: the card in the row above or below whose middle is nearest this one's.
            const box = here.getBoundingClientRect()
            const middle = box.left + box.width / 2
            const down = e.key === 'ArrowDown'
            const rows = items.map((el) => ({ el, box: el.getBoundingClientRect() }))
                .filter(({ box: b }) => (down ? b.top >= box.bottom - 1 : b.bottom <= box.top + 1))
            if (rows.length === 0) return go(undefined)
            const edge = down ? Math.min(...rows.map((r) => r.box.top)) : Math.max(...rows.map((r) => r.box.top))
            const row = rows.filter((r) => Math.abs(r.box.top - edge) < 2)
            go(row.reduce((best, r) => (Math.abs(r.box.left + r.box.width / 2 - middle) < Math.abs(best.box.left + best.box.width / 2 - middle) ? r : best)).el)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    })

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
    const createPlaceholder = creating?.kind === 'folder' ? t('files.folderNamePlaceholder')
        : creating?.kind === 'board' ? t('files.boardNamePlaceholder')
        : creating?.kind === 'todo' ? t('files.todoNamePlaceholder')
        : t('files.fileNamePlaceholder')
    const where = creating && (creating.kind === 'file' || creating.kind === 'folder') && creating.folder ? t('files.inFolder', { folder: creating.folder }) : null

    return <>
        <input ref={uploadInputRef} type="file" multiple className="hidden" onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            if (files.length > 0) onUploadFiles(files, folder)
            e.target.value = ''
        }} />
        {deleting && <DeleteAssetDialog orgId={orgId} spaceId={spaceId} entry={deleting} onClose={() => setDeleting(null)} />}
        {deletingFolder !== null && (
            <DeleteFolderDialog orgId={orgId} spaceId={spaceId} folder={deletingFolder}
                entries={entries.filter((e) => !e.state && e.path.startsWith(`${deletingFolder}/`))}
                onClose={() => setDeletingFolder(null)}
                onDeleted={() => {
                    onRemoveFolder(deletingFolder)
                    // Inside the folder that just went: climb to where it was.
                    if (folder === deletingFolder || folder.startsWith(`${deletingFolder}/`)) {
                        openFolder(deletingFolder.includes('/') ? deletingFolder.slice(0, deletingFolder.lastIndexOf('/')) : '')
                    }
                }} />
        )}
        {renaming && (
            <Dialog open onOpenChange={(open) => !open && setRenaming(null)}>
                <DialogContent size="sm">
                    <DialogHeader>
                        <DialogTitle className="text-base">{t('files.renameOrMove')}</DialogTitle>
                    </DialogHeader>
                    <form className="space-y-3" onSubmit={(e) => {
                        e.preventDefault()
                        const { entry, value } = renaming
                        setRenaming(null)
                        void moveSpaceFile({ orgId, spaceId }, entry, value.trim())
                    }}>
                        <p className="text-sm text-muted-foreground">{t('files.renameMoveHint')}</p>
                        <Input autoFocus value={renaming.value} placeholder="folder/name.md" className="font-mono"
                            onChange={(e) => setRenaming({ ...renaming, value: e.target.value })} />
                        <div className="flex justify-end gap-2">
                            <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(null)}>{t('common.cancel')}</Button>
                            <Button type="submit" size="sm" disabled={!renaming.value.trim() || renaming.value.trim() === renaming.entry.path}>{t('common.save')}</Button>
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
            {/* The prototype Gagan picked (2026-12-21): the title with the search, the view and what you
                can add in one row; the filters under it as chips, the smart ones, a rule, then the kinds. */}
            <Page ref={pageRef} label={t('tabs.files')} title={t('tabs.files')} count={liveFiles}
                actions={<>
                    <SearchField ref={searchRef} value={query} placeholder={t('files.searchPlaceholder')} className="w-72"
                        onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')}
                        trailing={!query && <Keys keys={SHORTCUTS.findInPage} />}
                        onKeyDown={(e) => {
                            if (e.key !== 'Enter' || !matches[0]?.entry) return
                            e.preventDefault()
                            openEntry(matches[0].entry.id)
                        }} />
                    <Segmented label={t('files.showAs')} iconOnly value={layout} onChange={setLayout} options={[
                        { value: 'gallery', label: t('files.gallery'), icon: LayoutGrid },
                        { value: 'list', label: t('files.list'), icon: ListIcon },
                    ]} />
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={!writable}>
                            <IconButton size="lg" label={t('files.options')}>
                                <MoreHorizontal />
                            </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={onOpenTrash}>
                                <Trash2 className="size-3.5 mr-2" /> {t('files.trash')}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <Button variant="outline" size="sm" disabled={!writable} onClick={() => uploadInputRef.current?.click()}>
                        <Upload /> {t('files.upload')}
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild disabled={!writable}>
                            <Button size="sm" aria-label={t('files.addToFiles')} tooltip={t('files.newTooltip')}>
                                <Plus /> {t('files.new')}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            <DropdownMenuItem onClick={() => startCreate('file')}>
                                <FileText className="size-3.5 mr-2" /> {t('files.newFile')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('folder')}>
                                <FolderPlus className="size-3.5 mr-2" /> {t('files.newFolder')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('board')}>
                                <PenTool className="size-3.5 mr-2" /> {t('files.newBoard')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => startCreate('todo')}>
                                <ListTodo className="size-3.5 mr-2" /> {t('files.newTodoList')}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </>}
                toolbar={<>
                    {/* One filter at a time; a second click on it goes back to All. */}
                    <div role="group" aria-label={t('files.filterFiles')} className="flex flex-wrap items-center gap-2">
                        {getSmartFilters().map((f) => {
                            const Icon = f.value === 'recent' ? Clock : f.value === 'agents' ? Sparkles : f.value === 'pinned' ? Pin : null
                            return (
                                <Button key={f.value} pill size="sm" variant={filter === f.value ? 'default' : 'outline'} aria-pressed={filter === f.value}
                                    onClick={() => setFilter(filter === f.value || f.value === 'all' ? 'all' : f.value)}>
                                    {Icon && <Icon />}
                                    {f.label}
                                    {f.value === 'unread' && unreadCount > 0 && <Badge variant="info" size="sm" pill>{unreadCount}</Badge>}
                                </Button>
                            )
                        })}
                        <span aria-hidden className="mx-1 h-5 w-px bg-border" />
                        {getKindFilters().map((f) => (
                            <Button key={f.value} pill size="sm" variant={filter === f.value ? 'default' : 'secondary'} aria-pressed={filter === f.value}
                                onClick={() => setFilter(filter === f.value ? 'all' : f.value)}>
                                {f.label}
                            </Button>
                        ))}
                    </div>
                    {layout === 'list' && !searching && (
                        <div className="ml-auto shrink-0"><FilesGroupSwitch value={group} onChange={setGroup} /></div>
                    )}
                </>}
                footer={<>
                    <KeyHints hints={[
                        { keys: layout === 'gallery' ? ['Left', 'Right', 'Up', 'Down'] : ['Up', 'Down'], label: t('files.hintNavigate') },
                        ...(layout === 'list' ? [{ keys: ['Left', 'Right'], label: t('files.hintFold') }] : []),
                        { keys: ['Enter'], label: t('files.open') },
                        { keys: SHORTCUTS.findInPage, label: t('common.search') },
                        { keys: ['V'], label: layout === 'gallery' ? t('files.hintListView') : t('files.hintGalleryView') },
                    ]} />
                    <span className="ml-auto shrink-0 tabular-nums">{flat && searching ? t('files.matchesOfCount', { matches: matches.length, total: liveFiles }) : liveFiles === 1 ? t('files.oneFile') : t('files.filesCount', { count: liveFiles })}</span>
                </>}>
                <FileListContextMenu actions={writable ? [
                    { label: t('files.newFile'), onSelect: () => startCreate('file') },
                    { label: t('files.newFolder'), onSelect: () => startCreate('folder') },
                    { label: t('files.newBoard'), onSelect: () => startCreate('board') },
                    { label: t('files.newTodoList'), onSelect: () => startCreate('todo') },
                    { label: t('files.uploadFilesEllipsis'), onSelect: () => uploadInputRef.current?.click() },
                ] : []}>
                    <div ref={bodyRef} className="flex min-w-0 flex-1 flex-col">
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
                                <IconButton label={t('common.cancel')} size="sm" onMouseDown={(e) => e.preventDefault()} onClick={() => setCreating(null)}>
                                    <X />
                                </IconButton>
                            </div>
                        )}
                        {/* At the root the title already says Files: the crumb shows only inside a folder (2026-12-20). */}
                        {folder && (
                            <div className="flex shrink-0 items-center pb-3">
                                <FolderCrumbs folder={folder} onOpenFolder={openFolder} dropProps={drop.props} dropOver={drop.over} />
                            </div>
                        )}
                        {(flat ? matches.length === 0 : items.length === 0) ? <EmptyFolder folder={folder} filtered={searching} />
                            : layout === 'gallery' ? (
                                <FilesGallery folder={folder} sections={sections} entries={entries} draftFolders={draftFolders} memberNames={memberNames}
                                    unreadAssetIds={unreadAssetIds} actions={actions} />
                            ) : (
                                <FilesList folder={folder} sections={sections} entries={entries} draftFolders={draftFolders}
                                    sort={sort} onSort={setSort} expanded={expanded} onToggle={toggleFolder}
                                    memberNames={memberNames} unreadAssetIds={unreadAssetIds} actions={actions} now={now}
                                    onUpload={() => uploadInputRef.current?.click()} />
                            )}
                    </div>
                </FileListContextMenu>
            </Page>
        </div>
    </>
}
