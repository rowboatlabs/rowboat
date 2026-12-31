import { Fragment, useEffect, useState, type ComponentType, type DragEvent, type ReactNode, type SVGProps } from 'react'
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy, Download, Eye, FolderOpen, LayoutGrid, Link as LinkIcon, List as ListIcon, MoreHorizontal, Pencil, Pin, PinOff, Plus, Trash2, Upload } from 'lucide-react'
import { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { Reveal } from '@/components/kit/reveal'
import { EmptyState } from '@/components/kit/page'
import { List, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { Segmented } from '@/components/kit/segmented'
import { Button, IconButton, Pressable, TextButton } from '@/components/kit/button'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/kit/context-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { MemberAvatar } from '@/components/spaces/atoms'
import { FileGlyph, FolderGlyph } from '@/components/spaces/file-glyph'
import { prefetchSpaceAsset, readSpaceAsset } from '@/lib/space-asset-cache'
import { attributionLabel, blobAppUrl, formatBytes, formatFeedTime } from '@/lib/spaces-presentation'
import { changedAgo } from '@/lib/spaces-files-search'
import type { FilesLayout } from '@/lib/spaces-files-browse'
import { spaceFileKind, spaceFileTitle, type SpaceFileKind } from '@/lib/spaces-file-kind'
import { ASSET_DRAG_MIME, copySpaceFile, downloadSpaceFile, spaceFileCopyLabel } from '@/lib/space-file-actions'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { splitFrontmatter } from '@/lib/frontmatter'
import { cn } from '@/lib/utils'
import { t, useI18n } from '@/i18n'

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
    /** Shown under its name: where the file lives, when a search or a filter lists the whole space. */
    folder?: string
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

/** An item's icon: the folder, or the file's sheet with its kind's mark. */
export function ItemGlyph({ item, size = 20 }: { item: Pick<FolderItem, 'kind' | 'path'>; size?: number }) {
    return item.kind === 'folder' ? <FolderGlyph size={size} /> : <FileGlyph kind={item.kind} path={item.path} size={size} />
}

export function FilesLayoutSwitch({ value, onChange }: { value: FilesLayout; onChange: (layout: FilesLayout) => void }) {
    const { t: tr } = useI18n()
    return (
        <Segmented label={tr('files.showAs')} size="sm" value={value} onChange={onChange} options={[
            { value: 'list', label: tr('files.list'), icon: ListIcon },
            { value: 'gallery', label: tr('files.gallery'), icon: LayoutGrid },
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
    /** A folder with files: every file under it goes to Trash, after a confirm (2026-12-23). */
    onDeleteFolder: (folder: string) => void
    /** Pin to the top of Files, or unpin: one list the whole space shares (2026-12-21). */
    onPin: (entry: spaces.SpacesAssetEntry, pinned: boolean) => void
}

// The pointer on a row, or focus from the keys, starts the file's read, so the open that
// usually follows has it (2026-12-23).
function prefetchOn(entry: spaces.SpacesAssetEntry | undefined, a: Pick<FilesActions, 'orgId' | 'spaceId'>) {
    if (!entry) return {}
    const go = () => prefetchSpaceAsset(a.orgId, a.spaceId, entry)
    return { onPointerEnter: go, onFocus: go }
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
            { label: t('files.open'), icon: FolderOpen, onSelect: () => a.onOpenFolder(item.path) },
            { label: t('files.newFileHere'), icon: Plus, onSelect: () => a.onNewFileIn(item.path), disabled: !a.writable },
            item.fileCount === 0
                ? { label: t('files.removeFolder'), icon: Trash2, onSelect: () => a.onRemoveFolder(item.path), disabled: !a.writable, apart: true }
                : { label: t('files.deleteFolderEllipsis'), icon: Trash2, onSelect: () => a.onDeleteFolder(item.path), disabled: !a.writable, apart: true },
        ]
    }
    const entry = item.entry
    const ref = { orgId: a.orgId, spaceId: a.spaceId, assetId: entry.id }
    const copyLabel = spaceFileCopyLabel(entry)
    return [
        { label: t('files.open'), icon: Eye, onSelect: () => a.onOpenFile(entry.id) },
        { label: t('files.download'), icon: Download, onSelect: () => void downloadSpaceFile(ref) },
        ...(copyLabel ? [{ label: copyLabel, icon: Copy, onSelect: () => void copySpaceFile(ref) }] : []),
        { label: t('common.copyLink'), icon: LinkIcon, onSelect: () => void copySpacesLink(spaces.assetUrl(a.orgAddress, a.spaceId, entry.id)) },
        entry.pinned
            ? { label: t('files.unpin'), icon: PinOff, onSelect: () => a.onPin(entry, false), disabled: !a.writable }
            : { label: t('files.pinToTop'), icon: Pin, onSelect: () => a.onPin(entry, true), disabled: !a.writable },
        { label: t('files.renameMove'), icon: Pencil, onSelect: () => a.onRename(entry), disabled: !a.writable },
        { label: t('files.deleteEllipsis'), icon: Trash2, onSelect: () => a.onDelete(entry), disabled: !a.writable, apart: true },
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

function ItemMenuButton({ item, actions, overlay = false }: { item: FolderItem; actions: FilesActions; overlay?: boolean }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <IconButton label={item.entry ? t('files.fileActions') : t('files.folderActions')} size="sm" {...(overlay ? { variant: 'overlay' as const } : {})}>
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
    const chevron = <ChevronRight aria-hidden className="size-3.5 shrink-0 text-ink-faint" />
    return (
        // -ml-1.5: the first pill's padding would push "Files" off the bar's edge.
        <nav aria-label={t('files.folderAria')} className={cn('-ml-1.5 flex min-w-0 items-center gap-0.5 text-sm text-muted-foreground', trailing && 'shrink')}>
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

// The list is a tree in a table (2026-12-21, the Files redesign in rowboat: the prototype Gagan
// picked, "where is the dropdown to see the files?"): every folder opens in place under its
// chevron, with a guide down its side; Name, Last edited by, Modified and Size are columns, and
// Name and Modified sort. Grouped by Recent, or under a search or a filter, the files lie flat
// by when they changed, each with its folder.
const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_minmax(0,12rem)_7rem_5rem_4.5rem] items-center gap-x-4'
const INDENT = 22

/** The space's pinned files, the most recently pinned first, each with its folder. */
function pinnedItems(entries: spaces.SpacesAssetEntry[]): FolderItem[] {
    return entries
        .filter((e) => !e.state && e.pinned)
        .sort((a, b) => b.pinned!.at.localeCompare(a.pinned!.at))
        .map((e) => ({ kind: spaceFileKind(e), path: e.path, title: spaceFileTitle(e.path), updatedAt: e.updatedAt, entry: e, folder: e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '' }))
}

/** A pinned file's pin, by its name; who pinned it is in its title. */
function PinMark({ pinned, memberNames }: { pinned: NonNullable<spaces.SpacesAssetEntry['pinned']>; memberNames: Map<string, string> }) {
    const who = attributionLabel(pinned.by, memberNames)
    return <Pin role="img" aria-label={t('files.pinnedBy', { who })} className="size-3.5 shrink-0 text-muted-foreground"><title>{t('files.pinnedBy', { who })}</title></Pin>
}

const countLabel = (n: number | undefined) => (n === 1 ? t('files.oneFile') : t('files.countFiles', { count: n ?? 0 }))

/** "README" and ".md": the name, and the extension shown quietly after it. Boards and lists have none to show. */
function nameParts(item: FolderItem): [string, string] {
    if (item.kind === 'folder' || item.kind === 'board' || item.kind === 'todo') return [item.title, '']
    const base = item.path.slice(item.path.lastIndexOf('/') + 1)
    const dot = base.lastIndexOf('.')
    return dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, '']
}

export type FilesGroup = 'folder' | 'recent'

export function FilesGroupSwitch({ value, onChange }: { value: FilesGroup; onChange: (group: FilesGroup) => void }) {
    const { t: tr } = useI18n()
    return (
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
            {tr('files.groupBy')}
            <Segmented label={tr('files.groupFilesBy')} size="sm" value={value} onChange={onChange} options={[
                { value: 'folder', label: tr('files.folderAria') },
                { value: 'recent', label: tr('files.recent') },
            ]} />
        </span>
    )
}

function SortHeader({ label, active, dir, onClick }: { label: string; active: boolean; dir: FilesSort['dir']; onClick: () => void }) {
    return (
        // The sorted column is in ink; the button itself inherits the header's small type.
        <span className={cn('justify-self-start', active && 'text-foreground')}>
            <TextButton type="button" variant={active ? 'inherit' : 'muted'} className="flex items-center gap-1" onClick={onClick}>
                {label}
                {active && (dir === 'desc' ? <ArrowDown aria-hidden className="size-3" /> : <ArrowUp aria-hidden className="size-3" />)}
            </TextButton>
        </span>
    )
}

export function FilesList({ folder, sections, entries, draftFolders, sort, onSort, expanded, onToggle, memberNames, unreadAssetIds, actions, now, onUpload }: {
    /** The folder the tree starts at ('' for the whole space). */
    folder: string
    /** Grouped by Recent, or a search or a filter: flat, in groups by when they changed. */
    sections?: { label: string; items: FolderItem[] }[]
    entries: spaces.SpacesAssetEntry[]
    draftFolders: readonly string[]
    sort: FilesSort
    onSort: (sort: FilesSort) => void
    /** The folders open in the tree, by path. */
    expanded: ReadonlySet<string>
    onToggle: (folder: string) => void
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FilesActions
    now: number
    onUpload: () => void
}) {
    const { t: tr } = useI18n()
    const drop = useFolderDrop(entries, actions)
    const unreadUnder = (path: string) => entries.some((e) => !e.state && e.path.startsWith(`${path}/`) && unreadAssetIds.has(e.id))
    const guides = (depth: number) => Array.from({ length: depth }, (_, i) => (
        <span key={i} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: 22 + i * INDENT }} />
    ))
    const row = (item: FolderItem, depth: number, flat: boolean) => {
        const isFolder = !item.entry
        const open = isFolder && expanded.has(item.path)
        const unread = item.entry ? unreadAssetIds.has(item.entry.id) : !open && unreadUnder(item.path)
        const [base, ext] = nameParts(item)
        const editor = item.entry ? item.entry.lastEditedBy : item.lastEditedBy
        return (
            <ItemContextMenu key={item.path} item={item} actions={actions}>
                <ListRow size="sm" className={cn(COLUMNS, 'relative h-11')} selected={isFolder && drop.over === item.path}
                    {...dragFile(item.entry, actions.writable)}
                    {...(isFolder ? drop.props(item.path) : {})}>
                    {guides(depth)}
                    <ListRowTarget className="flex min-w-0 items-center gap-2.5" style={{ paddingLeft: depth * INDENT + (isFolder || flat ? 0 : INDENT) }}
                        aria-expanded={isFolder ? open : undefined} data-files-nav={isFolder ? item.path : ''}
                        onClick={() => (item.entry ? actions.onOpenFile(item.entry.id) : onToggle(item.path))}
                        {...prefetchOn(item.entry, actions)}>
                        {isFolder && <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />}
                        {isFolder ? <FolderGlyph size={20} open={open} /> : <ItemGlyph item={item} />}
                        <span className={cn('truncate text-sm text-foreground', isFolder && 'font-medium')}>{base}</span>
                        {ext && <span className="-ml-2 shrink-0 text-sm text-muted-foreground">{ext}</span>}
                        {item.entry?.pinned && <PinMark pinned={item.entry.pinned} memberNames={memberNames} />}
                        {/* A folder's size sits by its name (Arjun, 2026-12-17). */}
                        {isFolder && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{countLabel(item.fileCount)}</span>}
                        {unread && <span className="size-2 shrink-0 rounded-full bg-link ring-4 ring-link/15" aria-label={tr('files.updatedSinceRead')} />}
                        {flat && item.folder && <span className="min-w-0 truncate"><Badge variant="neutral" size="sm">{item.folder}</Badge></span>}
                    </ListRowTarget>
                    <span className="min-w-0 text-sm text-ink-secondary"><Editor attribution={editor} memberNames={memberNames} /></span>
                    <span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">{item.updatedAt ? changedAgo(item.updatedAt, now) : ''}</span>
                    <span className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">{item.entry?.blob ? formatBytes(item.entry.blob.size) : '—'}</span>
                    <ListRowActions reveal className="justify-self-end">
                        {item.entry ? (
                            <IconButton label={tr('common.copyLink')} tooltip={tr('common.copyLink')} size="sm"
                                onClick={() => void copySpacesLink(spaces.assetUrl(actions.orgAddress, actions.spaceId, item.entry!.id))}>
                                <LinkIcon />
                            </IconButton>
                        ) : actions.writable && (
                            <IconButton label={tr('files.newFileHere')} tooltip={tr('files.newFileHere')} size="sm" onClick={() => actions.onNewFileIn(item.path)}>
                                <Plus />
                            </IconButton>
                        )}
                        <ItemMenuButton item={item} actions={actions} />
                    </ListRowActions>
                </ListRow>
            </ItemContextMenu>
        )
    }
    const walk = (at: string, depth: number): ReactNode[] => sortFolderItems(folderItems(entries, draftFolders, at), sort).flatMap((item) => [
        row(item, depth, false),
        ...(!item.entry && expanded.has(item.path) ? walk(item.path, depth + 1) : []),
    ])
    const pinned = folder ? [] : pinnedItems(entries)
    const groupLabel = (label: string, count?: number) => (
        <li key={`group:${label}`} aria-hidden="true" className="flex items-baseline gap-2 px-3 pb-1.5 pt-4 text-xs font-semibold text-muted-foreground first:pt-1.5">
            {label}{count !== undefined && <span className="font-medium tabular-nums text-ink-faint">{count}</span>}
        </li>
    )
    const pick = (key: FilesSort['key']) => onSort(sort.key === key ? { key, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' })
    return (
        <div className="flex flex-col">
            <div className={cn(COLUMNS, 'border-b border-border px-3 pb-2.5 text-xs font-medium text-muted-foreground')}>
                <SortHeader label={tr('newSpace.nameLabel')} active={sort.key === 'name'} dir={sort.dir} onClick={() => pick('name')} />
                <span>{tr('files.lastEditedBy')}</span>
                <SortHeader label={tr('files.modified')} active={sort.key === 'modified'} dir={sort.dir} onClick={() => pick('modified')} />
                <span>{tr('files.size')}</span>
                <span />
            </div>
            <List variant="plain" aria-label={tr('tabs.files')} className="pt-1.5">
                {sections ? sections.map((s) => (
                    <Fragment key={s.label}>
                        {groupLabel(s.label, s.items.length)}
                        {s.items.map((item) => row(item, 0, true))}
                    </Fragment>
                )) : pinned.length > 0 ? <>
                    {/* At the top of the space, its pinned files first, then every file (2026-12-21). */}
                    {groupLabel(tr('files.pinnedGroup'), pinned.length)}
                    {pinned.map((item) => row(item, 0, true))}
                    {groupLabel(tr('files.allFilesGroup'))}
                    {walk(folder, 0)}
                </> : walk(folder, 0)}
            </List>
            {actions.writable && (
                // Exception: a dashed well that is also the upload button, as the prototype draws it; no kit control looks like this.
                <Pressable onClick={onUpload}
                    className="mt-4 flex h-14 items-center justify-center gap-2 rounded-lg border border-dashed border-border text-sm text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground">
                    <Upload aria-hidden className="size-4" /> {t('files.dropToUpload')}
                </Pressable>
            )}
        </div>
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
        readSpaceAsset(orgId, spaceId, entry.id).then(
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

/** A page's excerpt without its first line when that line is the file's name again ("Press brief" for press-brief.md). */
function withoutTitle(excerpt: string, title: string): string {
    const plain = (t: string) => t.toLowerCase().replace(/[-_\s]+/g, ' ').trim()
    const [first, ...rest] = excerpt.split('\n')
    return first !== undefined && plain(first) === plain(title) ? rest.join('\n') : excerpt
}

/** A todo list's first items, ticked or not, for its card. */
function todoLines(markdown: string): { done: boolean; text: string }[] {
    return splitFrontmatter(markdown).body.split('\n')
        .map((line) => /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))
        .filter((m): m is RegExpExecArray => !!m)
        .slice(0, 5)
        .map((m) => ({ done: m[1] !== ' ', text: m[2]!.replace(/[*_`~]/g, '') }))
}

// A card is a picture of the file (2026-12-21, the Files redesign's Gallery, which Gagan picked):
// a page or a list is a sheet of paper rising out of the card with its own first lines on it, an
// image is itself, a board is its dotted canvas, a folder is a folder. The sheet lifts on hover.
function GalleryCard({ orgId, spaceId, item, memberNames, unread, onOpen }: {
    orgId: string
    spaceId: string
    item: FolderItem
    memberNames: Map<string, string>
    unread: boolean
    onOpen: () => void
}) {
    const textual = item.kind === 'page' || item.kind === 'todo'
    const excerpt = usePageExcerpt(orgId, spaceId, item.entry, textual)
    const raw = useRawFor(item.kind === 'todo' ? item.entry : undefined, orgId, spaceId)
    const blob = item.entry?.blob
    const editor = item.entry ? item.entry.lastEditedBy : item.lastEditedBy
    const editorName = editor ? (memberNames.get(editor.memberId) ?? editor.memberId) : null
    const ticks = raw ? todoLines(raw) : []
    return (
        <Card asChild size="none" interactive className="group flex w-full flex-col overflow-hidden text-left">
            {/* Exception: the whole card opens the file, so the card is the button; the kit's Card draws it. */}
            <Pressable onClick={onOpen} aria-label={t('files.openItemAria', { title: item.title })} data-files-nav="" {...prefetchOn(item.entry, { orgId, spaceId })}>
                <span className={cn('relative block aspect-[4/3] w-full overflow-hidden border-b border-border bg-muted',
                    item.kind === 'board' && 'bg-background bg-[radial-gradient(color-mix(in_srgb,var(--foreground)_14%,transparent)_1px,transparent_1px)] bg-[length:14px_14px]')}>
                    {item.kind === 'image' && blob ? (
                        <img src={blobAppUrl({ orgId, spaceId }, blob.hash, { thumb: 480 })} alt="" loading="lazy" draggable={false}
                            className="size-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04]" />
                    ) : textual ? (
                        <span className="absolute inset-x-[13%] -bottom-1 top-[14%] overflow-hidden rounded-t-md bg-background px-3.5 pt-3 shadow-sm ring-1 ring-border transition-transform duration-300 ease-out group-hover:-translate-y-1.5">
                            <span className="mb-1.5 block truncate text-xs font-semibold text-foreground">{item.title}</span>
                            {item.kind === 'todo' && ticks.length > 0 ? ticks.map((t, i) => (
                                <span key={i} className={cn('mb-1 flex items-center gap-1.5 text-2xs text-ink-secondary', t.done && 'text-muted-foreground line-through')}>
                                    <span className={cn('flex size-2.5 shrink-0 items-center justify-center rounded-xs ring-1 ring-border', t.done && 'bg-success ring-0')}>
                                        {t.done && <Check className="size-2 text-on-color" strokeWidth={4} />}
                                    </span>
                                    <span className="truncate">{t.text}</span>
                                </span>
                            )) : excerpt ? (
                                <span className="block whitespace-pre-line text-2xs leading-relaxed text-ink-secondary">{withoutTitle(excerpt, item.title)}</span>
                            ) : (
                                <span className="block space-y-1.5 pt-1">
                                    <span className="block h-1.5 w-11/12 rounded-full bg-muted" />
                                    <span className="block h-1.5 w-4/5 rounded-full bg-muted" />
                                    <span className="block h-1.5 w-3/5 rounded-full bg-muted" />
                                </span>
                            )}
                        </span>
                    ) : (
                        <span className="flex size-full items-center justify-center transition-transform duration-300 ease-out group-hover:-translate-y-1">
                            <ItemGlyph item={item} size={item.kind === 'folder' ? 64 : 52} />
                        </span>
                    )}
                    {unread && <Badge variant="solid" size="md" pill className="absolute left-2.5 top-2.5">New</Badge>}
                </span>
                <span className="flex flex-col gap-1 px-3 py-2.5">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
                        <ItemGlyph item={item} size={16} />
                        <span className="truncate">{item.title}</span>
                        {item.entry?.pinned && <PinMark pinned={item.entry.pinned} memberNames={memberNames} />}
                        {!item.entry && <span className="shrink-0 font-normal text-muted-foreground">{countLabel(item.fileCount)}</span>}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 pl-6 text-xs text-muted-foreground">
                        <Editor attribution={editor} memberNames={memberNames} compact />
                        <span className="truncate">
                            {[item.folder || (editorName ? editorName.split(' ')[0] : null), item.updatedAt ? formatFeedTime(item.updatedAt) : null].filter(Boolean).join(' · ')}
                        </span>
                    </span>
                </span>
            </Pressable>
        </Card>
    )
}

// A todo list's raw text, for its ticks: read once per version, like a page's excerpt. The
// cache is read during render, so the effect only fetches what is missing.
const raws = new Map<string, string>()
function useRawFor(entry: spaces.SpacesAssetEntry | undefined, orgId: string, spaceId: string): string | null {
    const key = entry ? `${entry.id}:${entry.version}` : ''
    const [, setLoaded] = useState(0)
    useEffect(() => {
        if (!entry || raws.has(key)) return
        let live = true
        readSpaceAsset(orgId, spaceId, entry.id).then(
            (res) => {
                raws.set(key, res.content ?? '')
                if (live) setLoaded((n) => n + 1)
            },
            // Without its text the card shows the list's lines as placeholders: nothing to report.
            () => {},
        )
        return () => { live = false }
    }, [orgId, spaceId, entry, key])
    return raws.get(key) ?? null
}

function GalleryGrid({ items, drop, memberNames, unreadAssetIds, actions }: {
    items: FolderItem[]
    drop: ReturnType<typeof useFolderDrop>
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FilesActions
}) {
    return (
        <ul aria-label={t('tabs.files')} className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
            {items.map((item) => (
                <ItemContextMenu key={item.path} item={item} actions={actions}>
                    <li data-reveal-host className={cn('relative flex rounded-lg', !item.entry && drop.over === item.path && 'ring-2 ring-ring')}
                        {...dragFile(item.entry, actions.writable)}
                        {...(!item.entry ? drop.props(item.path) : {})}>
                        <GalleryCard orgId={actions.orgId} spaceId={actions.spaceId} item={item} memberNames={memberNames}
                            unread={!!item.entry && unreadAssetIds.has(item.entry.id)}
                            onOpen={() => (item.entry ? actions.onOpenFile(item.entry.id) : actions.onOpenFolder(item.path))} />
                        {/* The card's ⋯ floats over its picture on hover, beside the card's button rather than in it. */}
                        <Reveal asChild>
                            <span className="absolute right-2 top-2">
                                <ItemMenuButton item={item} actions={actions} overlay />
                            </span>
                        </Reveal>
                    </li>
                </ItemContextMenu>
            ))}
        </ul>
    )
}

/** A gallery section's heading: its name and count, a rule to the edge, and what to do there. */
function SectionHeading({ icon, label, count, action }: { icon?: ReactNode; label: string; count: number; action?: ReactNode }) {
    return (
        <div className="flex items-center gap-2.5 pb-3">
            {icon}
            <span className="text-base font-semibold text-foreground">{label}</span>
            <span className="text-sm tabular-nums text-muted-foreground">{count}</span>
            <span aria-hidden className="h-px flex-1 bg-border" />
            {action}
        </div>
    )
}

// The gallery, browsing (2026-12-21, the prototype's Gallery): the folder's own files, then a
// section per subfolder holding every file inside it, newest first, with a way into the folder.
// Under a search or a filter, the sections are by when instead.
export function FilesGallery({ folder, sections, entries, draftFolders, memberNames, unreadAssetIds, actions }: {
    folder: string
    sections?: { label: string; items: FolderItem[] }[]
    entries: spaces.SpacesAssetEntry[]
    draftFolders: readonly string[]
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    actions: FilesActions
}) {
    const { t: tr } = useI18n()
    const drop = useFolderDrop(entries, actions)
    const grid = (items: FolderItem[]) => <GalleryGrid items={items} drop={drop} memberNames={memberNames} unreadAssetIds={unreadAssetIds} actions={actions} />
    if (sections) {
        return (
            <div className="flex flex-col gap-8">
                {sections.map((s) => <section key={s.label} aria-label={s.label}><SectionHeading label={s.label} count={s.items.length} />{grid(s.items)}</section>)}
            </div>
        )
    }
    const newest = (items: FolderItem[]) => sortFolderItems(items, { key: 'modified', dir: 'desc' })
    const here = folderItems(entries, draftFolders, folder)
    const pinned = folder ? [] : pinnedItems(entries)
    // At the top of the space the pinned files lead, and the files beside them leave them out (2026-12-21).
    const own = newest(here.filter((i) => i.entry && !(pinned.length > 0 && i.entry.pinned)))
    const fileItem = (e: spaces.SpacesAssetEntry): FolderItem => ({ kind: spaceFileKind(e), path: e.path, title: spaceFileTitle(e.path), updatedAt: e.updatedAt, entry: e })
    const subfolders = here.filter((i) => !i.entry).map((f) => ({
        folder: f,
        items: newest(entries.filter((e) => !e.state && e.path.startsWith(`${f.path}/`)).map(fileItem)),
    })).sort((a, b) => (b.folder.updatedAt).localeCompare(a.folder.updatedAt))
    return (
        <div className="flex flex-col gap-8">
            {pinned.length > 0 && (
                <section aria-label={tr('files.pinned')}>
                    <SectionHeading icon={<Pin aria-hidden className="size-4 text-muted-foreground" />} label={tr('files.pinned')} count={pinned.length} />
                    {grid(pinned)}
                </section>
            )}
            {own.length > 0 && <section aria-label={folder ? folder.split('/').pop()! : pinned.length > 0 ? tr('files.otherFiles') : tr('tabs.files')}><SectionHeading label={folder ? folder.split('/').pop()! : pinned.length > 0 ? tr('files.otherFiles') : tr('tabs.files')} count={own.length} />{grid(own)}</section>}
            {subfolders.map(({ folder: f, items }) => (
                <section key={f.path} aria-label={f.title} {...drop.props(f.path)}
                    className={cn('rounded-lg', drop.over === f.path && 'ring-2 ring-ring ring-offset-4 ring-offset-background')}>
                    <SectionHeading icon={<FolderGlyph size={20} />} label={f.title} count={items.length}
                        action={<Button variant="ghost" size="xs" onClick={() => actions.onOpenFolder(f.path)}>{tr('files.openFolder')} <ChevronRight /></Button>} />
                    {items.length > 0 ? grid(items) : <p className="text-sm text-muted-foreground">Nothing in it yet.</p>}
                </section>
            ))}
        </div>
    )
}

export function EmptyFolder({ folder, filtered = false }: { folder: string; filtered?: boolean }) {
    const { t: tr } = useI18n()
    if (filtered) return <EmptyState title={tr('files.noFilesMatch')}>{tr('files.noFilesMatchHint')}</EmptyState>
    return folder
        ? <EmptyState title={tr('files.emptyFolder')}>{tr('files.emptyHint')}</EmptyState>
        : <EmptyState title={tr('files.noFilesYet')}>{tr('files.emptyHint')}</EmptyState>
}

/** The crumbs' drop targets, for the page: a file dropped on a crumb moves up into that folder. */
export { useFolderDrop }
