import { Fragment, useEffect, useState, type ComponentType, type DragEvent, type ReactNode, type SVGProps } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, Download, Eye, FolderOpen, LayoutGrid, Link as LinkIcon, List as ListIcon, MoreHorizontal, Pencil, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { spaces } from '@x/shared'
import { Card } from '@/components/kit/card'
import { EmptyState } from '@/components/kit/page'
import { List, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { Segmented } from '@/components/kit/segmented'
import { Button, IconButton, Pressable, TextButton } from '@/components/kit/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/kit/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { MemberAvatar } from '@/components/spaces/atoms'
import { invokeSpace } from '@/lib/spaces-invoke'
import { attributionLabel, blobAppUrl, formatFeedTime } from '@/lib/spaces-presentation'
import type { FilesLayout } from '@/lib/spaces-files-browse'
import { spaceFileIcon, spaceFileKind, spaceFileTitle, type SpaceFileKind } from '@/lib/spaces-file-kind'
import { ASSET_DRAG_MIME, copySpaceFile, downloadSpaceFile, spaceFileCopyLabel } from '@/lib/space-file-actions'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { splitFrontmatter } from '@/lib/frontmatter'
import { cn } from '@/lib/utils'

// The Files tab's browse mode (2026-12-17, spaces-ux "improve files view";
// reworked the same day on Arjun's spec into two modes): one folder, full
// width, as a List or a Gallery, with a breadcrumb to climb back up. The tree
// only shows beside an open file. Everything the tree's rows could do (open,
// download, copy, rename or move, delete; a folder's New file) is on each row's
// ⋯ menu and right-click, and a file dragged onto a folder row or a crumb moves
// there. Icons are the fixed set by kind; who edited is their MemberAvatar.

type Attribution = NonNullable<spaces.SpacesAssetEntry['lastEditedBy']>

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
    /** A folder's: who made the newest change inside it (Arjun, 2026-12-17). */
    lastEditedBy?: Attribution
}

/** The folder's direct children: subfolders first, then files. */
export function folderItems(entries: spaces.SpacesAssetEntry[], draftFolders: readonly string[], folder: string): FolderItem[] {
    const prefix = folder ? `${folder}/` : ''
    const subfolders = new Map<string, FolderItem>()
    const files: FolderItem[] = []
    const touchFolder = (name: string, inside?: spaces.SpacesAssetEntry) => {
        const path = `${prefix}${name}`
        let known = subfolders.get(path)
        if (!known) {
            known = { kind: 'folder', path, title: name, updatedAt: '', fileCount: 0 }
            subfolders.set(path, known)
        }
        if (!inside) return
        known.fileCount = (known.fileCount ?? 0) + 1
        if (inside.updatedAt > known.updatedAt) {
            known.updatedAt = inside.updatedAt
            if (inside.lastEditedBy) known.lastEditedBy = inside.lastEditedBy
            else delete known.lastEditedBy
        }
    }
    for (const entry of entries) {
        if (entry.state || !entry.path.startsWith(prefix)) continue
        const rest = entry.path.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash < 0) files.push({ kind: spaceFileKind(entry), path: entry.path, title: spaceFileTitle(entry.path), updatedAt: entry.updatedAt, entry })
        else touchFolder(rest.slice(0, slash), entry)
    }
    for (const draft of draftFolders) {
        if (!draft.startsWith(prefix) || draft === folder) continue
        touchFolder(draft.slice(prefix.length).split('/')[0]!)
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
        <Segmented label="Show files as" size="sm" value={value} onChange={onChange} options={[
            { value: 'list', label: 'List', icon: ListIcon },
            { value: 'gallery', label: 'Gallery', icon: LayoutGrid },
        ]} />
    )
}

// ---------------------------------------------------------------------------
// What a row can do. The page owns the dialogs and the create inputs; the rows
// ask for them through these.
// ---------------------------------------------------------------------------

export interface FilesActions {
    orgId: string
    orgAddress: string
    spaceId: string
    writable: boolean
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
    /** Rename or move: the page asks for the new path. */
    onRename: (entry: spaces.SpacesAssetEntry) => void
    onDelete: (entry: spaces.SpacesAssetEntry) => void
    /** A file dropped on a folder (a row, a card or a crumb) moves into it. */
    onMoveInto: (entry: spaces.SpacesAssetEntry, folder: string) => void
    onNewFileIn: (folder: string) => void
    /** Only for a folder with nothing in it yet (it exists in this view alone). */
    onRemoveFolder: (folder: string) => void
}

interface MenuItem {
    label: string
    icon: ComponentType<SVGProps<SVGSVGElement>>
    onSelect: () => void
    disabled?: boolean
    /** A rule above it. */
    apart?: boolean
}

function menuFor(item: FolderItem, a: FilesActions): MenuItem[] {
    if (!item.entry) {
        return [
            { label: 'Open', icon: FolderOpen, onSelect: () => a.onOpenFolder(item.path) },
            { label: 'New file here', icon: Plus, onSelect: () => a.onNewFileIn(item.path), disabled: !a.writable },
            ...(item.fileCount === 0 && a.writable ? [{ label: 'Remove folder', icon: Trash2, onSelect: () => a.onRemoveFolder(item.path), apart: true }] : []),
        ]
    }
    const entry = item.entry
    const ref = { orgId: a.orgId, spaceId: a.spaceId, assetId: entry.id }
    const copyLabel = spaceFileCopyLabel(entry)
    return [
        { label: 'Open', icon: Eye, onSelect: () => a.onOpenFile(entry.id) },
        { label: 'Download', icon: Download, onSelect: () => void downloadSpaceFile(ref) },
        ...(copyLabel ? [{ label: copyLabel, icon: Copy, onSelect: () => void copySpaceFile(ref) }] : []),
        { label: 'Copy link', icon: LinkIcon, onSelect: () => void copySpacesLink(spaces.assetUrl(a.orgAddress, a.spaceId, entry.id)) },
        { label: 'Rename / move', icon: Pencil, onSelect: () => a.onRename(entry), disabled: !a.writable },
        { label: 'Delete…', icon: Trash2, onSelect: () => a.onDelete(entry), disabled: !a.writable, apart: true },
    ]
}

/** Right-click on a row or a card: the same items as its ⋯ menu. */
function ItemContextMenu({ item, actions, children }: { item: FolderItem; actions: FilesActions; children: ReactNode }) {
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
            <ContextMenuContent>
                {menuFor(item, actions).map((m) => (
                    <Fragment key={m.label}>
                        {m.apart && <ContextMenuSeparator />}
                        <ContextMenuItem disabled={m.disabled} onSelect={m.onSelect}>
                            <m.icon className="mr-2 size-3.5" /> {m.label}
                        </ContextMenuItem>
                    </Fragment>
                ))}
            </ContextMenuContent>
        </ContextMenu>
    )
}

function ItemMenuButton({ item, actions }: { item: FolderItem; actions: FilesActions }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <IconButton label={item.entry ? 'File actions' : 'Folder actions'} size="sm">
                    <MoreHorizontal />
                </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {menuFor(item, actions).map((m) => (
                    <Fragment key={m.label}>
                        {m.apart && <DropdownMenuSeparator />}
                        <DropdownMenuItem disabled={m.disabled} onClick={m.onSelect}>
                            <m.icon className="mr-2 size-3.5" /> {m.label}
                        </DropdownMenuItem>
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

// Drag a file onto a folder to move it there (the tree's gesture, 2026-12-17 on the table).
const draggingFile = (e: DragEvent) => Array.from(e.dataTransfer.types).includes(ASSET_DRAG_MIME)

function useFolderDrop(entries: spaces.SpacesAssetEntry[], actions: FilesActions) {
    const [over, setOver] = useState<string | null>(null)
    const props = (folder: string) => ({
        onDragOver: (e: DragEvent) => {
            if (!actions.writable || !draggingFile(e)) return
            e.preventDefault()
            e.stopPropagation()
            e.dataTransfer.dropEffect = 'move'
            setOver(folder)
        },
        onDragLeave: () => setOver((f) => (f === folder ? null : f)),
        onDrop: (e: DragEvent) => {
            if (!actions.writable || !draggingFile(e)) return
            e.preventDefault()
            e.stopPropagation()
            setOver(null)
            const entry = entries.find((x) => x.id === e.dataTransfer.getData(ASSET_DRAG_MIME))
            if (entry) actions.onMoveInto(entry, folder)
        },
    })
    return { over, props }
}

const dragFile = (entry: spaces.SpacesAssetEntry | undefined, writable: boolean) => entry && writable ? {
    draggable: true,
    onDragStart: (e: DragEvent) => {
        e.dataTransfer.setData(ASSET_DRAG_MIME, entry.id)
        e.dataTransfer.effectAllowed = 'move'
    },
} : {}

/**
 * Files › qa › code-block-copy: each part opens that folder in browse mode, and
 * takes a file dropped on it; the folder you are in is in ink (2026-12-20, Files
 * redesign in rowboat: chevrons and quiet pills, as Linear's crumbs).
 * `trailing` is the crumb over an open file: every part is a link, and a
 * chevron leads to the file's title after it.
 */
export function FolderCrumbs({ folder, onOpenFolder, trailing = false, dropProps, dropOver }: {
    folder: string
    onOpenFolder: (folder: string) => void
    trailing?: boolean
    dropProps?: (folder: string) => object
    dropOver?: string | null
}) {
    const parts = folder ? folder.split('/') : []
    const crumbs = [{ path: '', label: 'Files' }, ...parts.map((part, i) => ({ path: parts.slice(0, i + 1).join('/'), label: part }))]
    const chevron = <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
    return (
        // -ml-1.5: the first pill's padding would push "Files" off the bar's edge.
        <nav aria-label="Folder" className={cn('-ml-1.5 flex min-w-0 items-center gap-0.5 text-sm text-muted-foreground', trailing && 'shrink')}>
            {crumbs.map((c, i) => {
                const here = !trailing && i === crumbs.length - 1
                return (
                    <span key={c.path || '/'} className={cn('flex min-w-0 items-center gap-0.5', i === 0 && 'shrink-0')}>
                        {i > 0 && chevron}
                        {here ? <span aria-current="page" className="truncate px-1.5 font-medium text-foreground">{c.label}</span> : (
                            // The span takes a dropped file, lit while one is over it; the button stays the kit's.
                            <span {...(dropProps ? dropProps(c.path) : {})}
                                className={cn('min-w-0 rounded-md', dropOver === c.path && 'bg-selected text-foreground')}>
                                <TextButton type="button" variant="crumb" className="block max-w-full truncate" onClick={() => onOpenFolder(c.path)}>{c.label}</TextButton>
                            </span>
                        )}
                    </span>
                )
            })}
            {trailing && chevron}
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

// A Linear-style row (2026-12-20, Files redesign in rowboat): the name takes the
// width; who and when sit small at the right; the menu last. px-3 with the list's
// -mx-3 keeps the names on the page's edge while the hover reaches past it.
const COLUMNS = 'grid h-10 grid-cols-[minmax(0,1fr)_auto_4.5rem_1.75rem] gap-x-4 px-3 py-0 text-sm'

const countLabel = (n: number | undefined) => (n === 1 ? '1 file' : `${n ?? 0} files`)

/** How the list is ordered: the Display menu, as Linear's (2026-12-20); column titles are gone with the table. */
export function FilesDisplayMenu({ sort, onSort }: { sort: FilesSort; onSort: (sort: FilesSort) => void }) {
    const pick = (key: FilesSort['key']) => onSort(sort.key === key ? sort : { key, dir: key === 'name' ? 'asc' : 'desc' })
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="xs" aria-label="Display options">
                    <SlidersHorizontal /> Display
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>Order by</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => pick('modified')}>
                    <Check className={cn('mr-2 size-3.5', sort.key !== 'modified' && 'invisible')} /> Last modified
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => pick('name')}>
                    <Check className={cn('mr-2 size-3.5', sort.key !== 'name' && 'invisible')} /> Name
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => onSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}>
                    {sort.dir === 'asc' ? <ArrowUp className="mr-2 size-3.5" /> : <ArrowDown className="mr-2 size-3.5" />}
                    {sort.key === 'name' ? (sort.dir === 'asc' ? 'A to Z' : 'Z to A') : (sort.dir === 'desc' ? 'Newest first' : 'Oldest first')}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** A group's heading: its name in bold and how many, no band (2026-12-20, Gagan in rowboat). */
function GroupHeader({ label, count }: { label: string; count: number }) {
    return (
        <li aria-hidden="true" className="flex items-baseline gap-2 px-3 pb-2 pt-5 first:pt-1">
            <span className="text-base font-semibold text-foreground">{label}</span>
            <span className="text-sm tabular-nums text-muted-foreground">{count}</span>
        </li>
    )
}

export function FilesList({ items, entries, memberNames, unreadAssetIds, actions }: {
    items: FolderItem[]
    /** The whole listing: what a drop names by id. */
    entries: spaces.SpacesAssetEntry[]
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FilesActions
}) {
    const drop = useFolderDrop(entries, actions)
    const folders = items.filter((item) => !item.entry)
    const files = items.filter((item) => item.entry)
    const row = (item: FolderItem) => {
        const Icon = spaceFileIcon(item.kind)
        const unread = !!item.entry && unreadAssetIds.has(item.entry.id)
        const folder = !item.entry
        return (
            <ItemContextMenu key={item.path} item={item} actions={actions}>
                <ListRow className={COLUMNS} selected={folder && drop.over === item.path}
                    {...dragFile(item.entry, actions.writable)}
                    {...(folder ? drop.props(item.path) : {})}>
                    <ListRowTarget className="flex min-w-0 items-center gap-2.5"
                        onClick={() => (item.entry ? actions.onOpenFile(item.entry.id) : actions.onOpenFolder(item.path))}>
                        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <span className="truncate text-foreground">{item.title}</span>
                        {/* A folder's size sits by its name (Arjun, 2026-12-17). */}
                        {folder && <span className="shrink-0 text-xs text-muted-foreground">{countLabel(item.fileCount)}</span>}
                        {unread && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-label="updated since you last read" />}
                    </ListRowTarget>
                    <span className="flex min-w-0 justify-end">
                        <Editor attribution={item.entry ? item.entry.lastEditedBy : item.lastEditedBy} memberNames={memberNames} compact />
                    </span>
                    <span className="justify-self-end whitespace-nowrap text-xs tabular-nums text-muted-foreground">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                    <ListRowActions reveal className="justify-self-end">
                        <ItemMenuButton item={item} actions={actions} />
                    </ListRowActions>
                </ListRow>
            </ItemContextMenu>
        )
    }
    return (
        <List variant="flush" aria-label="Files" className="-mx-3">
            {/* Groups only when there are two: a folder of files alone needs no heading. */}
            {folders.length > 0 && files.length > 0 && <GroupHeader label="Folders" count={folders.length} />}
            {folders.map(row)}
            {folders.length > 0 && files.length > 0 && <GroupHeader label="Files" count={files.length} />}
            {files.map(row)}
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

function GalleryCard({ orgId, spaceId, item, memberNames, unread, onOpen }: {
    orgId: string
    spaceId: string
    item: FolderItem
    memberNames: Map<string, string>
    unread: boolean
    onOpen: () => void
}) {
    const Icon = spaceFileIcon(item.kind)
    const textual = item.kind === 'page' || item.kind === 'todo'
    const excerpt = usePageExcerpt(orgId, spaceId, item.entry, textual)
    const blob = item.entry?.blob
    const editor = item.entry ? item.entry.lastEditedBy : item.lastEditedBy
    return (
        <Card asChild size="none" interactive className="flex w-full flex-col overflow-hidden text-left">
            {/* Exception: the whole card opens the file, so the card is the button; the kit's Card draws it. */}
            <Pressable onClick={onOpen} aria-label={`Open ${item.title}`}>
                <span className="flex h-28 w-full items-center justify-center overflow-hidden border-b border-border bg-muted">
                    {item.kind === 'image' && blob ? (
                        <img src={blobAppUrl({ orgId, spaceId }, blob.hash, { thumb: 320 })} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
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
                        {!item.entry && <span className="shrink-0 font-normal text-muted-foreground">{countLabel(item.fileCount)}</span>}
                        {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label="updated since you last read" />}
                    </span>
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                        <Editor attribution={editor} memberNames={memberNames} compact />
                        <span className="truncate">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                    </span>
                </span>
            </Pressable>
        </Card>
    )
}

export function FilesGallery({ items, entries, memberNames, unreadAssetIds, actions }: {
    items: FolderItem[]
    entries: spaces.SpacesAssetEntry[]
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FilesActions
}) {
    const drop = useFolderDrop(entries, actions)
    return (
        <ul aria-label="Files" className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
            {items.map((item) => (
                <ItemContextMenu key={item.path} item={item} actions={actions}>
                    <li className={cn('flex rounded-lg', !item.entry && drop.over === item.path && 'ring-2 ring-ring')}
                        {...dragFile(item.entry, actions.writable)}
                        {...(!item.entry ? drop.props(item.path) : {})}>
                        <GalleryCard orgId={actions.orgId} spaceId={actions.spaceId} item={item} memberNames={memberNames}
                            unread={!!item.entry && unreadAssetIds.has(item.entry.id)}
                            onOpen={() => (item.entry ? actions.onOpenFile(item.entry.id) : actions.onOpenFolder(item.path))} />
                    </li>
                </ItemContextMenu>
            ))}
        </ul>
    )
}

export function EmptyFolder({ folder }: { folder: string }) {
    return folder
        ? <EmptyState title="Nothing in this folder yet">Use New, or drop files here.</EmptyState>
        : <EmptyState title="No files yet">Use New, or drop files here.</EmptyState>
}

/** The crumbs' drop targets, for the page: a file dropped on a crumb moves up into that folder. */
export { useFolderDrop }
