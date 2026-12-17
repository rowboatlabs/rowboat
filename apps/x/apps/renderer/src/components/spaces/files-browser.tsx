import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, LayoutGrid, List as ListIcon } from 'lucide-react'
import { spaces } from '@x/shared'
import { Card } from '@/components/kit/card'
import { EmptyState } from '@/components/kit/page'
import { List, ListHeader, ListRow, ListRowTarget } from '@/components/kit/list'
import { Segmented } from '@/components/kit/segmented'
import { Pressable, TextButton } from '@/components/kit/button'
import { MemberAvatar } from '@/components/spaces/atoms'
import { invokeSpace } from '@/lib/spaces-invoke'
import { attributionLabel, blobAppUrl, formatFeedTime } from '@/lib/spaces-presentation'
import type { FilesLayout } from '@/lib/spaces-files-browse'
import { spaceFileIcon, spaceFileKind, spaceFileTitle, type SpaceFileKind } from '@/lib/spaces-file-kind'
import { splitFrontmatter } from '@/lib/frontmatter'
import { cn } from '@/lib/utils'

// The Files page's two layouts (2026-12-17, spaces-ux "improve files view",
// cut down after Ramnique's review): List and Gallery of one folder, the
// folder picked in the tree beside them. Icons are the fixed set by kind, and
// who edited a file is their MemberAvatar, as in the member list.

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
}

/** The folder's direct children: subfolders first, then files. */
export function folderItems(entries: spaces.SpacesAssetEntry[], draftFolders: readonly string[], folder: string): FolderItem[] {
    const prefix = folder ? `${folder}/` : ''
    const subfolders = new Map<string, FolderItem>()
    const files: FolderItem[] = []
    const touchFolder = (name: string, updatedAt: string, counts: boolean) => {
        const path = `${prefix}${name}`
        const known = subfolders.get(path)
        if (!known) subfolders.set(path, { kind: 'folder', path, title: name, updatedAt, fileCount: counts ? 1 : 0 })
        else {
            if (updatedAt > known.updatedAt) known.updatedAt = updatedAt
            if (counts) known.fileCount = (known.fileCount ?? 0) + 1
        }
    }
    for (const entry of entries) {
        if (entry.state || !entry.path.startsWith(prefix)) continue
        const rest = entry.path.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash < 0) files.push({ kind: spaceFileKind(entry), path: entry.path, title: spaceFileTitle(entry.path), updatedAt: entry.updatedAt, entry })
        else touchFolder(rest.slice(0, slash), entry.updatedAt, true)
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
 * All files / plans / design: each part opens that folder. `trailing` is the
 * crumb over an open file: every part is a link, and a slash leads to the
 * file's title after it.
 */
export function FolderCrumbs({ folder, onOpenFolder, trailing = false }: { folder: string; onOpenFolder: (folder: string) => void; trailing?: boolean }) {
    const parts = folder ? folder.split('/') : []
    if (trailing) {
        return (
            <nav aria-label="Folder" className="flex min-w-0 shrink items-center gap-1.5 text-muted-foreground">
                <TextButton type="button" variant="inherit" onClick={() => onOpenFolder('')}>All files</TextButton>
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
            {parts.length === 0 ? <span className="text-foreground">All files</span> : (
                <TextButton type="button" variant="inherit" onClick={() => onOpenFolder('')}>All files</TextButton>
            )}
            {parts.map((part, i) => {
                const path = parts.slice(0, i + 1).join('/')
                const last = i === parts.length - 1
                return (
                    <span key={path} className="flex min-w-0 items-center gap-1.5">
                        <span aria-hidden>/</span>
                        {last ? <span className="truncate text-foreground">{part}</span> : (
                            <TextButton type="button" variant="inherit" onClick={() => onOpenFolder(path)}>{part}</TextButton>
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

const COLUMNS = 'grid grid-cols-[minmax(0,1fr)_auto] gap-x-6 md:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_8rem]'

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

export function FilesList({ items, sort, onSort, memberNames, unreadAssetIds, onOpenFile, onOpenFolder }: {
    items: FolderItem[]
    sort: FilesSort
    onSort: (sort: FilesSort) => void
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
}) {
    const anyEditor = items.some((item) => item.entry?.lastEditedBy)
    return (
        <List aria-label="Files">
            <ListHeader sortable className={COLUMNS}>
                <SortHeader label="Name" column="name" sort={sort} onSort={onSort} />
                <span className="hidden md:block">{anyEditor ? 'Last edited by' : ''}</span>
                <SortHeader label="Modified" column="modified" sort={sort} onSort={onSort} className="justify-self-end" />
            </ListHeader>
            {items.map((item) => {
                const Icon = spaceFileIcon(item.kind)
                const unread = !!item.entry && unreadAssetIds.has(item.entry.id)
                return (
                    <ListRow key={item.path} className={COLUMNS}>
                        <ListRowTarget className="flex min-w-0 items-center gap-3"
                            onClick={() => (item.entry ? onOpenFile(item.entry.id) : onOpenFolder(item.path))}>
                            <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                            <span className="truncate">{item.title}</span>
                            {unread && <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-label="updated since you last read" />}
                        </ListRowTarget>
                        <span className="hidden min-w-0 text-sm text-ink-secondary md:block">
                            {item.entry ? <Editor attribution={item.entry.lastEditedBy} memberNames={memberNames} />
                                : <span className="text-muted-foreground">{item.fileCount === 1 ? '1 file' : `${item.fileCount ?? 0} files`}</span>}
                        </span>
                        <span className="justify-self-end whitespace-nowrap text-sm text-muted-foreground">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                    </ListRow>
                )
            })}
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
    return (
        <Card asChild size="none" interactive className="flex w-full flex-col overflow-hidden text-left">
            {/* Exception: the whole card opens the file, so the card is the button; the kit's Card draws it. */}
            <Pressable onClick={onOpen} aria-label={`Open ${item.title}`}>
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
                        {item.entry ? <Editor attribution={item.entry.lastEditedBy} memberNames={memberNames} compact />
                            : <span>{item.fileCount === 1 ? '1 file' : `${item.fileCount ?? 0} files`}</span>}
                        <span className="truncate">{item.updatedAt ? formatFeedTime(item.updatedAt) : ''}</span>
                    </span>
                </span>
            </Pressable>
        </Card>
    )
}

export function FilesGallery({ orgId, spaceId, items, memberNames, unreadAssetIds, onOpenFile, onOpenFolder }: {
    orgId: string
    spaceId: string
    items: FolderItem[]
    memberNames: Map<string, string>
    unreadAssetIds: ReadonlySet<string>
    onOpenFile: (assetId: string) => void
    onOpenFolder: (folder: string) => void
}) {
    return (
        <ul aria-label="Files" className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
            {items.map((item) => (
                <li key={item.path} className="flex">
                    <GalleryCard orgId={orgId} spaceId={spaceId} item={item} memberNames={memberNames}
                        unread={!!item.entry && unreadAssetIds.has(item.entry.id)}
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
