import { createElement, useEffect, useRef, useState, type DragEvent } from 'react'
import { ArrowDown, ArrowUp, LayoutGrid, List as ListIcon, MoreHorizontal } from 'lucide-react'
import { spaces } from '@x/shared'
import { Card } from '@/components/kit/card'
import { EmptyState } from '@/components/kit/page'
import { List, ListHeader, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/kit/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Input } from '@/components/kit/input'
import { FileMenuItems, FolderMenuItems } from '@/components/spaces/file-row-actions'
import { ASSET_DRAG_MIME, dragHasAsset } from '@/lib/spaces-file-moves'
import { Segmented } from '@/components/kit/segmented'
import { IconButton, Pressable, TextButton } from '@/components/kit/button'
import { MemberAvatar } from '@/components/spaces/atoms'
import { invokeSpace } from '@/lib/spaces-invoke'
import { attributionLabel, blobAppUrl, formatFeedTime } from '@/lib/spaces-presentation'
import type { FilesLayout } from '@/lib/spaces-files-browse'
import { spaceFileIcon, spaceFileKind, spaceFileTitle, type SpaceFileKind } from '@/lib/spaces-file-kind'
import { splitFrontmatter } from '@/lib/frontmatter'
import { cn } from '@/lib/utils'

// The Files page's two layouts (2026-12-17, spaces-ux "improve files view",
// cut down after Ramnique's review): List and Gallery of one folder. Icons are
// the fixed set by kind, and who edited a file is their MemberAvatar, as in
// the member list. Since the page's Browse mode (2026-12-17,
// plans/files-view-two-modes.md) there is no tree beside them: a folder row
// opens the folder here, and the rows carry the actions the tree used to.

/** One thing in the folder: a subfolder or a file. */
export interface FolderItem {
    kind: SpaceFileKind
    path: string
    title: string
    /** A folder's: the newest change inside it. */
    updatedAt: string
    entry?: spaces.SpacesAssetEntry
    /** A folder's: how many files are inside it, at any depth. */
    fileCount?: number
    /** A folder's: who made the current version of the most recently changed file inside it. */
    editor?: spaces.SpacesAssetEntry['lastEditedBy']
}

/** The folder's direct children: subfolders first, then files. */
export function folderItems(entries: spaces.SpacesAssetEntry[], draftFolders: readonly string[], folder: string): FolderItem[] {
    const prefix = folder ? `${folder}/` : ''
    const subfolders = new Map<string, FolderItem>()
    const files: FolderItem[] = []
    const touchFolder = (name: string, updatedAt: string, counts: boolean, editor?: spaces.SpacesAssetEntry['lastEditedBy']) => {
        const path = `${prefix}${name}`
        const known = subfolders.get(path)
        if (!known) subfolders.set(path, { kind: 'folder', path, title: name, updatedAt, fileCount: counts ? 1 : 0, ...(editor ? { editor } : {}) })
        else {
            if (updatedAt > known.updatedAt) {
                known.updatedAt = updatedAt
                if (editor) known.editor = editor
                else delete known.editor
            }
            if (counts) known.fileCount = (known.fileCount ?? 0) + 1
        }
    }
    for (const entry of entries) {
        if (entry.state || !entry.path.startsWith(prefix)) continue
        const rest = entry.path.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash < 0) files.push({ kind: spaceFileKind(entry), path: entry.path, title: spaceFileTitle(entry.path), updatedAt: entry.updatedAt, entry })
        else touchFolder(rest.slice(0, slash), entry.updatedAt, true, entry.lastEditedBy)
    }
    for (const draft of draftFolders) {
        if (!draft.startsWith(prefix) || draft === folder) continue
        const rest = draft.slice(prefix.length)
        touchFolder(rest.split('/')[0]!, '', false)
    }
    return [...subfolders.values(), ...files]
}

export type FilesSort = { key: 'name' | 'modified'; dir: 'asc' | 'desc' }

/** Folders stay above files whichever way the column sorts, as a file manager has them. */
export function sortFolderItems(items: FolderItem[], sort: FilesSort): FolderItem[] {
    const sign = sort.dir === 'asc' ? 1 : -1
    return [...items].sort((a, b) => {
        if ((a.kind === 'folder') !== (b.kind === 'folder')) return a.kind === 'folder' ? -1 : 1
        const by = sort.key === 'name'
            ? a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
            : a.updatedAt.localeCompare(b.updatedAt)
        return (by || a.title.localeCompare(b.title)) * sign
    })
}

export function FilesLayoutSwitch({ value, onChange }: { value: FilesLayout; onChange: (layout: FilesLayout) => void }) {
    return (
        <Segmented label="Show files as" value={value} onChange={onChange} options={[
            { value: 'list', label: 'List', icon: ListIcon },
            { value: 'gallery', label: 'Gallery', icon: LayoutGrid },
        ]} />
    )
}

/**
 * Files / plans / design: each part opens that folder (Browse mode,
 * 2026-12-17). `trailing` is the crumb over an open file: every part is a
 * link, and a slash leads to the file's title after it. With `onDropFile`, a
 * file dragged onto a folder moves into it.
 */
export function FolderCrumbs({ folder, onOpenFolder, trailing = false, onDropFile }: {
    folder: string
    onOpenFolder: (folder: string) => void
    trailing?: boolean
    onDropFile?: (e: DragEvent, folder: string) => void
}) {
    const parts = folder ? folder.split('/') : []
    const [over, setOver] = useState<string | null>(null)
    const drop = (path: string) => onDropFile ? {
        onDragOver: (e: DragEvent) => { if (dragHasAsset(e)) { e.preventDefault(); e.stopPropagation(); setOver(path) } },
        onDragLeave: () => setOver((o) => (o === path ? null : o)),
        onDrop: (e: DragEvent) => { if (dragHasAsset(e)) { e.preventDefault(); e.stopPropagation(); setOver(null); onDropFile(e, path) } },
    } : {}
    const lit = (path: string) => (over === path ? 'rounded-xs bg-accent text-foreground' : undefined)
    if (trailing) {
        return (
            <nav aria-label="Folder" className="flex min-w-0 shrink items-center gap-1.5 text-muted-foreground">
                <TextButton type="button" variant="inherit" onClick={() => onOpenFolder('')}>Files</TextButton>
                {parts.map((part, i) => (
                    <span key={i} className="flex min-w-0 items-center gap-1.5">
                        <span aria-hidden>/</span>
                        <TextButton type="button" variant="inherit" className="truncate" onClick={() => onOpenFolder(parts.slice(0, i + 1).join('/'))}>{part}</TextButton>
                    </span>
                ))}
                <span aria-hidden>/</span>
            </nav>
        )
    }
    return (
        <nav aria-label="Folder" className="flex min-w-0 items-center gap-1.5 text-base text-muted-foreground">
            {parts.length === 0 ? <span className="text-foreground">Files</span> : (
                <TextButton type="button" variant="inherit" className={lit('')} onClick={() => onOpenFolder('')} {...drop('')}>Files</TextButton>
            )}
            {parts.map((part, i) => {
                const path = parts.slice(0, i + 1).join('/')
                const last = i === parts.length - 1
                return (
                    <span key={path} className="flex min-w-0 items-center gap-1.5">
                        <span aria-hidden>/</span>
                        {last ? <span aria-current="page" className="truncate text-foreground">{part}</span> : (
                            <TextButton type="button" variant="inherit" className={lit(path)} onClick={() => onOpenFolder(path)} {...drop(path)}>{part}</TextButton>
                        )}
                    </span>
                )
            })}
        </nav>
    )
}

/** Who made a file's current version: their avatar and name, as the member list draws them. */
function Editor({ attribution, memberNames, compact = false }: {
    attribution: spaces.SpacesAssetEntry['lastEditedBy']
    memberNames: Map<string, string>
    compact?: boolean
}) {
    if (!attribution) return null
    const name = memberNames.get(attribution.memberId) ?? attribution.memberId
    const label = attributionLabel(attribution, memberNames)
    return (
        <span className="flex min-w-0 items-center gap-2" title={label}>
            <MemberAvatar id={attribution.memberId} name={name} size="sm" />
            {!compact && <span className="truncate">{label}</span>}
        </span>
    )
}

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_auto_2rem] gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_8rem_2rem]'

function SortHeader({ label, column, sort, onSort, className }: {
    label: string
    column: FilesSort['key']
    sort: FilesSort
    onSort: (sort: FilesSort) => void
    className?: string
}) {
    const on = sort.key === column
    const Arrow = sort.dir === 'asc' ? ArrowUp : ArrowDown
    return (
        <TextButton type="button" variant="inherit" className={cn('flex items-center gap-1', className)}
            aria-label={`Sort by ${label.toLowerCase()}`}
            onClick={() => onSort(on ? { key: column, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key: column, dir: column === 'name' ? 'asc' : 'desc' })}>
            {label}{on && <Arrow className="size-3.5" />}
        </TextButton>
    )
}

/** What a row can do, owned by the page (it keeps the rename box, the delete dialog and the moves). */
export interface FileRowActions {
    orgId: string
    orgAddress: string
    spaceId: string
    writable: boolean
    /** The file being renamed and the path typed so far. */
    renaming: { assetId: string; value: string } | null
    onRenameChange: (value: string | null) => void
    onRename: (entry: spaces.SpacesAssetEntry) => void
    onCommitRename: (entry: spaces.SpacesAssetEntry, toPath: string) => void
    onDelete: (entry: spaces.SpacesAssetEntry) => void
    onNewFileIn: (folder: string) => void
    /** An empty folder only this viewer made can go. */
    canRemoveFolder: (folder: string) => boolean
    onRemoveFolder: (folder: string) => void
    /** A file dropped on a folder row or a breadcrumb folder moves into it. */
    onDropFile: (e: DragEvent, folder: string) => void
}

/**
 * A file's path, edited in its row: Enter moves it, Esc or leaving cancels.
 * It takes focus a frame after it opens, once the menu that opened it has
 * closed and handed focus back; a blur before then is that hand-back, not the
 * reader leaving (2026-12-17).
 */
function RenameBox({ label, value, onChange, onSubmit, onCancel }: {
    label: string
    value: string
    onChange: (value: string) => void
    onSubmit: () => void
    onCancel: () => void
}) {
    const ref = useRef<HTMLInputElement>(null)
    const ready = useRef(false)
    useEffect(() => {
        const frame = requestAnimationFrame(() => { ref.current?.focus(); ready.current = true })
        return () => cancelAnimationFrame(frame)
    }, [])
    return (
        <Input ref={ref} variant="inline" size="xs" value={value} placeholder="path/to/file.md" className="font-mono" aria-label={label}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onSubmit()
                if (e.key === 'Escape') onCancel()
            }}
            onBlur={() => { if (ready.current) onCancel() }} />
    )
}

const fileCountLabel = (n: number | undefined) => (n === 1 ? '1 file' : `${n ?? 0} files`)

/** A row's ⋯ and right-click menus: the tree's own actions (file-row-actions.tsx). */
/** After Rename, the closing menu leaves focus alone, so it doesn't pull it back off the path box (RenameBox). */
function useRenameFocus(actions: FileRowActions): [(entry: spaces.SpacesAssetEntry) => void, (e: Event) => void] {
    const renamed = useRef(false)
    return [
        (entry) => { renamed.current = true; actions.onRename(entry) },
        (e) => { if (renamed.current) { renamed.current = false; e.preventDefault() } },
    ]
}

function RowMenus({ item, actions, onOpen, children }: { item: FolderItem; actions: FileRowActions; onOpen: () => void; children: React.ReactNode }) {
    const { orgId, orgAddress, spaceId, writable } = actions
    const entry = item.entry
    const [rename, keepFocus] = useRenameFocus(actions)
    const items = (menu: 'context') => entry
        ? <FileMenuItems menu={menu} entry={entry} orgId={orgId} orgAddress={orgAddress} spaceId={spaceId} writable={writable}
            onOpen={onOpen} onRename={() => rename(entry)} onDelete={() => actions.onDelete(entry)} />
        : <FolderMenuItems menu={menu} writable={writable} onNewFile={() => actions.onNewFileIn(item.path)}
            {...(actions.canRemoveFolder(item.path) ? { onRemove: () => actions.onRemoveFolder(item.path) } : {})} />
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
            <ContextMenuContent onCloseAutoFocus={keepFocus}>{items('context')}</ContextMenuContent>
        </ContextMenu>
    )
}

function RowMoreMenu({ item, actions }: { item: FolderItem; actions: FileRowActions }) {
    const { orgId, orgAddress, spaceId, writable } = actions
    const entry = item.entry
    const [rename, keepFocus] = useRenameFocus(actions)
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <IconButton type="button" size="sm" label={entry ? `Actions for ${item.title}` : `Actions for folder ${item.title}`}>
                    <MoreHorizontal />
                </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" onCloseAutoFocus={keepFocus}>
                {entry
                    ? <FileMenuItems menu="dropdown" entry={entry} orgId={orgId} orgAddress={orgAddress} spaceId={spaceId} writable={writable}
                        onRename={() => rename(entry)} onDelete={() => actions.onDelete(entry)} />
                    : <FolderMenuItems menu="dropdown" writable={writable} onNewFile={() => actions.onNewFileIn(item.path)}
                        {...(actions.canRemoveFolder(item.path) ? { onRemove: () => actions.onRemoveFolder(item.path) } : {})} />}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** Drag props: a file row carries its id, a folder row takes a dropped file. */
function useRowDrag(item: FolderItem, actions: FileRowActions): [boolean, Record<string, unknown>] {
    const [over, setOver] = useState(false)
    if (!actions.writable) return [false, {}]
    if (item.entry) {
        const id = item.entry.id
        return [false, {
            draggable: true,
            onDragStart: (e: DragEvent) => { e.dataTransfer.setData(ASSET_DRAG_MIME, id); e.dataTransfer.effectAllowed = 'move' },
        }]
    }
    return [over, {
        onDragOver: (e: DragEvent) => { if (dragHasAsset(e)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setOver(true) } },
        onDragLeave: () => setOver(false),
        onDrop: (e: DragEvent) => { if (dragHasAsset(e)) { e.preventDefault(); e.stopPropagation(); setOver(false); actions.onDropFile(e, item.path) } },
    }]
}

function FilesListRow({ item, memberNames, unread, actions, onOpenFile, onOpenFolder }: {
    item: FolderItem
    memberNames: Map<string, string>
    unread: boolean
    actions: FileRowActions
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
}) {
    const open = () => (item.entry ? onOpenFile(item.entry.id) : onOpenFolder(item.path))
    const [dropping, dragProps] = useRowDrag(item, actions)
    const renaming = item.entry && actions.renaming?.assetId === item.entry.id ? actions.renaming : null
    return (
        <RowMenus item={item} actions={actions} onOpen={open}>
            <ListRow className={COLUMNS} selected={dropping} {...dragProps}>
                {renaming && item.entry ? (
                    <RenameBox label={`New path for ${item.title}`} value={renaming.value}
                        onChange={(value) => actions.onRenameChange(value)}
                        onSubmit={() => actions.onCommitRename(item.entry!, renaming.value.trim())}
                        onCancel={() => actions.onRenameChange(null)} />
                ) : (
                    <ListRowTarget className="flex min-w-0 items-center gap-3" onClick={open}>
                        {createElement(spaceFileIcon(item.kind), { 'aria-hidden': true, className: 'size-4 shrink-0 text-muted-foreground' })}
                        <span className="truncate">{item.title}</span>
                        {/* Browse mode (2026-12-17): a folder's count sits by its name, not in the editor column. */}
                        {!item.entry && <span className="shrink-0 text-sm text-muted-foreground">{fileCountLabel(item.fileCount)}</span>}
                        {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label="updated since you last read" />}
                    </ListRowTarget>
                )}
                <span className="hidden min-w-0 text-sm text-ink-secondary md:block">
                    <Editor attribution={item.entry ? item.entry.lastEditedBy : item.editor} memberNames={memberNames} />
                </span>
                <span className="justify-self-end whitespace-nowrap text-sm text-muted-foreground">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                <ListRowActions reveal className="justify-self-end">
                    <RowMoreMenu item={item} actions={actions} />
                </ListRowActions>
            </ListRow>
        </RowMenus>
    )
}

export function FilesList({ items, sort, onSort, memberNames, unreadAssetIds, actions, onOpenFile, onOpenFolder }: {
    items: FolderItem[]
    sort: FilesSort
    onSort: (sort: FilesSort) => void
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FileRowActions
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
}) {
    const anyEditor = items.some((item) => item.entry?.lastEditedBy || item.editor)
    return (
        <List aria-label="Files">
            <ListHeader sortable className={COLUMNS}>
                <SortHeader label="Name" column="name" sort={sort} onSort={onSort} />
                <span className="hidden md:block">{anyEditor ? 'Last edited by' : ''}</span>
                <SortHeader label="Modified" column="modified" sort={sort} onSort={onSort} className="justify-self-end" />
                <span />
            </ListHeader>
            {items.map((item) => (
                <FilesListRow key={item.path} item={item} memberNames={memberNames}
                    unread={!!item.entry && unreadAssetIds.has(item.entry.id)} actions={actions}
                    onOpenFile={onOpenFile} onOpenFolder={onOpenFolder} />
            ))}
        </List>
    )
}

// A page's first lines for its card, read once per version and kept for the session.
const excerpts = new Map<string, string>()

function excerptOf(markdown: string): string {
    return splitFrontmatter(markdown).body
        .split('\n')
        .map((line) => line.replace(/^\s*(#{1,6}\s+|[-*+]\s+(\[[ xX]\]\s+)?|\d+\.\s+|>\s?)/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim())
        .filter(Boolean)
        .slice(0, 6)
        .join('\n')
}

function usePageExcerpt(orgId: string, spaceId: string, entry: spaces.SpacesAssetEntry | undefined, wanted: boolean): string | null {
    const key = entry ? `${entry.id}:${entry.version}` : ''
    const [text, setText] = useState<string | null>(() => excerpts.get(key) ?? null)
    useEffect(() => {
        if (!wanted || !entry) return
        const known = excerpts.get(key)
        if (known !== undefined) { setText(known); return }
        let live = true
        invokeSpace('spaces:readAsset', { orgId, spaceId, assetId: entry.id }).then(
            (res) => {
                const excerpt = excerptOf(res.content ?? '')
                excerpts.set(key, excerpt)
                if (live) setText(excerpt)
            },
            // A card without its excerpt still shows its icon: nothing to report.
            () => {},
        )
        return () => { live = false }
    }, [orgId, spaceId, entry, key, wanted])
    return text
}

function GalleryCard({ orgId, spaceId, item, memberNames, unread, actions, onOpen }: {
    orgId: string
    spaceId: string
    item: FolderItem
    memberNames: Map<string, string>
    unread: boolean
    actions: FileRowActions
    onOpen: () => void
}) {
    const [dropping, dragProps] = useRowDrag(item, actions)
    const Icon = spaceFileIcon(item.kind)
    const textual = item.kind === 'page' || item.kind === 'todo'
    const excerpt = usePageExcerpt(orgId, spaceId, item.entry, textual)
    const blob = item.entry?.blob
    return (
        <RowMenus item={item} actions={actions} onOpen={onOpen}>
        <Card asChild size="none" interactive className={cn('flex w-full flex-col overflow-hidden text-left', dropping && 'bg-selected')}>
            {/* Exception: the whole card opens the file, so the card is the button; the kit's Card draws it. */}
            <Pressable onClick={onOpen} aria-label={`Open ${item.title}`} {...dragProps}>
                <span className="flex h-28 w-full items-center justify-center overflow-hidden border-b border-border bg-muted">
                    {item.kind === 'image' && blob ? (
                        <img src={blobAppUrl({ orgId, spaceId }, blob.hash, { thumb: 320 })} alt="" loading="lazy" className="size-full object-cover" />
                    ) : textual && excerpt ? (
                        <span className="size-full whitespace-pre-line px-3 py-2.5 text-xs leading-relaxed text-ink-secondary">{excerpt}</span>
                    ) : (
                        <Icon aria-hidden className="size-8 text-muted-foreground" />
                    )}
                </span>
                <span className="flex flex-col gap-1.5 px-3 py-2.5">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
                        <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate">{item.title}</span>
                        {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label="updated since you last read" />}
                    </span>
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        {!item.entry && <span>{fileCountLabel(item.fileCount)}</span>}
                        <Editor attribution={item.entry ? item.entry.lastEditedBy : item.editor} memberNames={memberNames} compact />
                        <span className="truncate">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                    </span>
                </span>
            </Pressable>
        </Card>
        </RowMenus>
    )
}

export function FilesGallery({ orgId, spaceId, items, memberNames, unreadAssetIds, actions, onOpenFile, onOpenFolder }: {
    orgId: string
    spaceId: string
    items: FolderItem[]
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FileRowActions
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
}) {
    return (
        <ul aria-label="Files" className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
            {items.map((item) => (
                <li key={item.path} className="flex">
                    <GalleryCard orgId={orgId} spaceId={spaceId} item={item} memberNames={memberNames}
                        unread={!!item.entry && unreadAssetIds.has(item.entry.id)} actions={actions}
                        onOpen={() => (item.entry ? onOpenFile(item.entry.id) : onOpenFolder(item.path))} />
                </li>
            ))}
        </ul>
    )
}

export function EmptyFolder({ folder }: { folder: string }) {
    return folder
        ? <EmptyState title="Nothing in this folder yet">Use New, or drop files here.</EmptyState>
        : <EmptyState title="No files yet">Use New, or drop files here.</EmptyState>
}
